// An MCP client for the tests: what a client sends over Streamable HTTP, in supertest.
import request from "supertest";
import { expect } from "vitest";
import { MCP_LATEST } from "../src/mcp/protocol.js";
import type { TestApp } from "./helpers.js";

export type McpClient = { id: string; rpc: (method: string, params?: Record<string, unknown>) => Promise<request.Response>; call: (name: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>> };

/** initialize, then notifications/initialized, as a client does; then requests in the session. */
export async function connect(app: TestApp["app"], token: string, query = ""): Promise<McpClient> {
  const init = await post(app, token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_LATEST, capabilities: {}, clientInfo: { name: "test-client", version: "1.0" } } }, {}, query);
  expect(init.status).toBe(200);
  const id = init.headers["mcp-session-id"] as string;
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  const done = await post(app, token, { jsonrpc: "2.0", method: "notifications/initialized" }, { "Mcp-Session-Id": id, "MCP-Protocol-Version": MCP_LATEST });
  expect(done.status).toBe(202);
  let next = 2;
  const rpc = (method: string, params?: Record<string, unknown>) =>
    post(app, token, { jsonrpc: "2.0", id: next++, method, ...(params ? { params } : {}) }, { "Mcp-Session-Id": id, "MCP-Protocol-Version": MCP_LATEST });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await rpc("tools/call", { name, arguments: args });
    expect(res.status).toBe(200);
    expect(res.body.error).toBeUndefined();
    return res.body.result as Record<string, unknown>;
  };
  return { id, rpc, call };
}

export function post(app: TestApp["app"], token: string | null, body: unknown, headers: Record<string, string> = {}, query = "") {
  let req = request(app).post(`/api/mcp${query}`).set("Accept", "application/json, text/event-stream").set("Content-Type", "application/json");
  if (token) req = req.set("Authorization", `Bearer ${token}`);
  for (const [name, value] of Object.entries(headers)) req = req.set(name, value);
  return req.send(JSON.stringify(body));
}

export const data = (result: Record<string, unknown>) => result.structuredContent as Record<string, any>;
