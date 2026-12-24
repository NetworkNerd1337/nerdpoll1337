/**
 * The Model Context Protocol (#139), written by hand: JSON-RPC 2.0 over
 * Streamable HTTP, plain JSON answers, tools only. NerdPoll's MCP server reads
 * and never writes, so it needs no server-sent stream and offers none.
 */

/** The protocol versions this server speaks, newest first: those of NerdGram's server that carry Streamable HTTP. */
export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
export type McpProtocolVersion = (typeof MCP_PROTOCOL_VERSIONS)[number];
export const MCP_LATEST: McpProtocolVersion = MCP_PROTOCOL_VERSIONS[0];

/** The version a client named, if this server speaks it; otherwise the newest, as the protocol's negotiation says. */
export function negotiate(asked: unknown): McpProtocolVersion {
  return MCP_PROTOCOL_VERSIONS.find((version) => version === asked) ?? MCP_LATEST;
}

/** JSON-RPC 2.0 error codes, and the MCP ones this server uses. */
export const RPC = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  /** In JSON-RPC's range for a server's own errors: too many sessions are open. */
  serverBusy: -32000,
  /** Also a server's own: the MCP session is unknown or has ended. */
  sessionNotFound: -32001,
} as const;

export type RpcId = string | number | null;

export type RpcRequest = { jsonrpc: "2.0"; id?: RpcId; method: string; params?: Record<string, unknown> };

export type RpcResponse =
  | { jsonrpc: "2.0"; id: RpcId; result: Record<string, unknown> }
  | { jsonrpc: "2.0"; id: RpcId; error: { code: number; message: string; data?: unknown } };

export function rpcError(id: RpcId, code: number, message: string, data?: unknown): RpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } };
}

export function rpcResult(id: RpcId, result: Record<string, unknown>): RpcResponse {
  return { jsonrpc: "2.0", id, result };
}

export type Parsed =
  | { kind: "request"; message: RpcRequest & { id: RpcId } }
  | { kind: "notification"; message: RpcRequest }
  | { kind: "response" }
  | { kind: "invalid"; id: RpcId; message: string };

/** What a POST body is: one request, one notification, a client's response, or not a JSON-RPC message. */
export function parseMessage(body: unknown): Parsed {
  if (Array.isArray(body)) return { kind: "invalid", id: null, message: "Send one JSON-RPC message per request: this server takes no batches." };
  if (!body || typeof body !== "object") return { kind: "invalid", id: null, message: "The body is not a JSON-RPC 2.0 message." };
  const message = body as Record<string, unknown>;
  const id = validId(message.id) ? message.id : null;
  if (message.jsonrpc !== "2.0") return { kind: "invalid", id, message: 'The body is not a JSON-RPC 2.0 message: jsonrpc must be "2.0".' };
  if (message.method === undefined && ("result" in message || "error" in message)) return { kind: "response" };
  if (typeof message.method !== "string" || message.method === "") return { kind: "invalid", id, message: "A JSON-RPC request names its method." };
  if (message.params !== undefined && (message.params === null || typeof message.params !== "object" || Array.isArray(message.params))) {
    return { kind: "invalid", id, message: "params, when sent, is an object." };
  }
  if (!("id" in message)) return { kind: "notification", message: message as RpcRequest };
  if (!validId(message.id) || message.id === null) return { kind: "invalid", id: null, message: "A request's id is a string or a number." };
  return { kind: "request", message: message as RpcRequest & { id: RpcId } };
}

function validId(value: unknown): value is RpcId {
  return value === null || typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

/** The Accept header admits JSON: absent, application/json, application/*, or *\/*. */
export function acceptsJson(accept: string | undefined): boolean {
  if (!accept) return true;
  return accept
    .split(",")
    .map((part) => part.split(";")[0]!.trim().toLowerCase())
    .some((type) => type === "application/json" || type === "application/*" || type === "*/*");
}
