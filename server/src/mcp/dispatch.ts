import { IncomingMessage, ServerResponse, type RequestListener } from "node:http";
import type { Request } from "express";
import { actAs } from "../auth/middleware.js";
import { logger } from "../logger.js";

/** One call of a REST route: what a script would send, before it is encoded. */
export type RestCall = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Under /api, such as `/networks/3`. */
  path: string;
  query?: Record<string, string | number | boolean | readonly (string | number)[] | undefined>;
  body?: unknown;
};

/** What the route answered: its status, and its body as JSON. */
export type RestAnswer = { status: number; body: unknown };

export type Rest = (call: RestCall) => Promise<RestAnswer>;

/** The headers of the client's request that say where it came from: the audit log names that address. */
const FORWARDED = ["host", "user-agent", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"] as const;

function address({ path, query = {} }: RestCall): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined || (Array.isArray(value) && value.length === 0)) continue;
    search.set(name, Array.isArray(value) ? value.join(",") : String(value));
  }
  const text = search.toString();
  return `/api${path}${text ? `?${text}` : ""}`;
}

/**
 * Calls NerdPoll's own REST routes for the caller of an MCP request, inside this process and without a socket. A tool
 * that goes through here gets the route's own checks, permissions, cluster rules, audit entries, and answers: there is
 * no second copy of them for MCP to get wrong. The caller is the one already signed in on `parent`, never more.
 */
export function restFor(parent: Request): Rest {
  const auth = parent.auth!;
  return (call) =>
    new Promise<RestAnswer>((resolve, reject) => {
      const req = new IncomingMessage(parent.socket);
      req.method = call.method;
      req.url = address(call);
      req.headers = Object.fromEntries(FORWARDED.flatMap((name) => (parent.headers[name] === undefined ? [] : [[name, parent.headers[name]]])));
      // Already an object, so the body parser has nothing to read: the request says it has no body on the wire.
      (req as Request).body = call.body;
      req.push(null);
      actAs(req as Request, auth);

      const res = new ServerResponse(req);
      const chunks: Buffer[] = [];
      const keep = (chunk: unknown, encoding?: unknown) => {
        if (typeof chunk === "string") chunks.push(Buffer.from(chunk, typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8"));
        else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
      };
      res.write = ((chunk: unknown, encoding?: unknown) => {
        keep(chunk, encoding);
        return true;
      }) as typeof res.write;
      res.end = ((chunk?: unknown, encoding?: unknown) => {
        keep(chunk, encoding);
        const text = Buffer.concat(chunks).toString("utf8");
        try {
          resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null });
        } catch {
          // Only a tool's own mistake gets here: every route a tool names answers with JSON.
          logger.error("An MCP tool called a route that does not answer with JSON", { route: `${call.method} ${call.path}` });
          reject(new Error("The route did not answer with JSON."));
        }
        res.emit("finish");
        return res;
      }) as typeof res.end;

      (parent.app as unknown as RequestListener)(req, res);
    });
}
