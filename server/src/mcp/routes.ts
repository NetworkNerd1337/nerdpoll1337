import { Router, type Request, type Response } from "express";
import type { AppContext } from "../context.js";
import { route } from "../http.js";
import { Throttle } from "../security/throttle.js";
import { acceptsJson, MCP_PROTOCOL_VERSIONS, negotiate, parseMessage, RPC, rpcError, rpcResult, type RpcId, type RpcResponse } from "./protocol.js";
import type { McpCaller } from "./sessions.js";
import { callTool, toolList } from "./tools.js";

/** Requests one caller (a token, or a signed-in session) may make a minute. */
export const MCP_REQUESTS_PER_MINUTE = 600;

const SESSION_HEADER = "mcp-session-id";

const INSTRUCTIONS =
  "NerdPoll1337 is a network inventory: devices polled over SNMP and SSH, cloud resources, their links, changes over time, and what crypto scans found. " +
  "Every tool reads; none changes anything. Start with list_networks or search_devices, then get_device, find_address, list_changes, get_topology, crypto_findings, list_scans, or nerdgram_diagrams. " +
  "nerdgram_diagrams gives each network's diagram paths, which NerdGram's own MCP tools open.";

function callerOf(req: Request): McpCaller {
  const auth = req.auth!;
  return auth.apiToken
    ? { key: `token:${auth.apiToken.id}`, userId: auth.user.id, username: auth.user.username, label: `token ${auth.apiToken.name} (${auth.apiToken.prefix})` }
    : { key: `session:${auth.sessionHash}`, userId: auth.user.id, username: auth.user.username, label: "a signed-in session" };
}

/** A client's own name and version, as it gave them: printable text, short. */
function clientName(params: Record<string, unknown> | undefined): string {
  const info = params?.clientInfo as { name?: unknown; version?: unknown } | undefined;
  const text = [info?.name, info?.version].filter((part): part is string => typeof part === "string").join(" ");
  return text.replace(/[^\x20-\x7e]/g, "").trim().slice(0, 80) || "unnamed client";
}

function send(res: Response, status: number, body: RpcResponse): void {
  res.status(status).json(body);
}

/**
 * The MCP server (#139) at /api/mcp: Streamable HTTP, JSON answers only.
 * POST carries one JSON-RPC message; DELETE ends a session; GET answers 405,
 * as there is no event stream. Off until an administrator turns it on.
 */
export function mcpRoutes(ctx: AppContext): Router {
  const router = Router();
  const throttle = new Throttle(MCP_REQUESTS_PER_MINUTE, 60 * 1000);

  /** Refuses when the server is off or the caller is over its rate; true when the request may go on. */
  function admitted(req: Request, res: Response): McpCaller | null {
    if (!ctx.settings.get().mcpEnabled) {
      res.status(403).json({ error: "The MCP server is off. An administrator turns it on in Settings & outputs.", code: "forbidden" });
      return null;
    }
    const caller = callerOf(req);
    const wait = throttle.hit(caller.key);
    if (wait > 0) {
      res.setHeader("Retry-After", String(wait));
      res.status(429).json({ error: `More than ${MCP_REQUESTS_PER_MINUTE} MCP requests in a minute. Wait and try again.`, code: "rate_limited" });
      return null;
    }
    return caller;
  }

  router.post(
    "/",
    route((req, res) => {
      const caller = admitted(req, res);
      if (!caller) return;
      if (!acceptsJson(req.headers.accept)) {
        send(res, 406, rpcError(null, RPC.invalidRequest, "This server answers with application/json: accept it."));
        return;
      }
      const version = req.headers["mcp-protocol-version"];
      if (typeof version === "string" && !(MCP_PROTOCOL_VERSIONS as readonly string[]).includes(version)) {
        send(res, 400, rpcError(null, RPC.invalidRequest, `This server speaks MCP ${MCP_PROTOCOL_VERSIONS.join(", ")}, not ${version.slice(0, 20)}.`));
        return;
      }
      const parsed = parseMessage(req.body);
      if (parsed.kind === "invalid") {
        send(res, 400, rpcError(parsed.id, RPC.invalidRequest, parsed.message));
        return;
      }
      const header = req.headers[SESSION_HEADER];
      const sessionId = typeof header === "string" ? header : undefined;

      if (parsed.kind === "request" && parsed.message.method === "initialize") {
        if (sessionId !== undefined) {
          send(res, 400, rpcError(parsed.message.id, RPC.invalidRequest, "initialize opens a session: send it without Mcp-Session-Id."));
          return;
        }
        const params = parsed.message.params;
        const protocolVersion = negotiate(params?.protocolVersion);
        const client = clientName(params);
        const session = ctx.mcp.open(caller, protocolVersion, client);
        if (!session) {
          send(res, 429, rpcError(parsed.message.id, RPC.serverBusy, "Too many MCP sessions are open. Close one, or wait for an idle one to end after 30 minutes."));
          return;
        }
        ctx.audit.record(req, "mcp.session", caller.label, `opened: MCP ${protocolVersion}, ${client}`);
        res.setHeader("Mcp-Session-Id", session.id);
        send(
          res,
          200,
          rpcResult(parsed.message.id, {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "nerdpoll1337", title: "NerdPoll1337", version: ctx.config.version },
            instructions: INSTRUCTIONS,
          }),
        );
        return;
      }

      const id: RpcId = parsed.kind === "request" ? parsed.message.id : null;
      if (sessionId === undefined) {
        send(res, 400, rpcError(id, RPC.invalidRequest, "Send the Mcp-Session-Id that initialize gave."));
        return;
      }
      const session = ctx.mcp.use(sessionId, caller);
      if (!session) {
        send(res, 404, rpcError(id, RPC.sessionNotFound, "The MCP session is unknown or has ended: initialize again."));
        return;
      }
      // A notification (such as notifications/initialized) or a response from the client: accepted, nothing to answer.
      if (parsed.kind !== "request") {
        res.status(202).end();
        return;
      }
      const { method, params } = parsed.message;
      if (method === "ping") {
        send(res, 200, rpcResult(id, {}));
        return;
      }
      if (method === "tools/list") {
        send(res, 200, rpcResult(id, { tools: toolList() }));
        return;
      }
      if (method === "tools/call") {
        const outcome = callTool(ctx, params?.name, params?.arguments, { admin: req.auth!.user.role === "admin" });
        if (outcome.kind === "unknown") {
          send(res, 200, rpcError(id, RPC.invalidParams, `There is no tool ${JSON.stringify(String(params?.name ?? "")).slice(0, 80)}: tools/list lists them.`));
          return;
        }
        if (outcome.kind === "invalid") {
          send(res, 200, rpcError(id, RPC.invalidParams, `The arguments of ${String(params?.name)} are not valid.`, { issues: outcome.issues }));
          return;
        }
        session.calls += 1;
        send(res, 200, rpcResult(id, outcome.result));
        return;
      }
      if (method === "initialize") {
        send(res, 200, rpcError(id, RPC.invalidRequest, "This session is already initialized."));
        return;
      }
      send(res, 200, rpcError(id, RPC.methodNotFound, `This server has no method ${method.slice(0, 80)}: it offers ping, tools/list, and tools/call.`));
    }),
  );

  router.delete(
    "/",
    route((req, res) => {
      const header = req.headers[SESSION_HEADER];
      if (typeof header !== "string") {
        res.status(400).json({ error: "Send the Mcp-Session-Id of the session to end.", code: "invalid" });
        return;
      }
      const session = ctx.mcp.close(header, callerOf(req));
      if (!session) {
        res.status(404).json({ error: "The MCP session is unknown or has ended.", code: "not_found" });
        return;
      }
      res.status(204).end();
    }),
  );

  router.get(
    "/",
    route((_req, res) => {
      res.setHeader("Allow", "POST, DELETE");
      res.status(405).json({ error: "This MCP server answers each POST with JSON and offers no event stream.", code: "method_not_allowed" });
    }),
  );

  return router;
}
