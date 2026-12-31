// The MCP server (#139), as an administrator sets it up and as an assistant reads it: Settings & outputs turns it
// on and gives the address and client configurations to copy; a request context with no cookies that sends only a
// viewer API token, made by tara (lab.ts tokenAdmin), then talks MCP to it. K81 lets an admin token change things over
// MCP, and K82 reads the API's own description. The rows turn the server off and delete the tokens at the end.
import { readFileSync } from "node:fs";
import { request as playwrightRequest, type APIRequestContext, type Page } from "@playwright/test";
import { answerYes, api, bearer, ensureHqDevices, ensureV2c, expect, scan, test, tokenAdmin, openSettings } from "./lab.js";
import { BASE_URL } from "./ports.js";

test.describe.configure({ mode: "serial" });

let tara: Awaited<ReturnType<typeof tokenAdmin>>;
let assistant: APIRequestContext;
let token = "";
let tokenId = 0;
let tokenPrefix = "";
let admin = { token: "", id: 0, prefix: "" };

test.beforeAll(async ({ browser }) => {
  tara = await tokenAdmin(browser);
  const created = await tara.client.post("/tokens", { name: "Assistant", role: "viewer", expiresInDays: 30, code: await tara.codes.next() });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  token = created.body.secret;
  tokenId = created.body.token.id;
  tokenPrefix = created.body.token.prefix;
  const second = await tara.client.post("/tokens", { name: "Operator", role: "admin", expiresInDays: 30, code: await tara.codes.next() });
  expect(second.status, JSON.stringify(second.body)).toBe(201);
  admin = { token: second.body.secret, id: second.body.token.id, prefix: second.body.token.prefix };
  assistant = await playwrightRequest.newContext({ storageState: { cookies: [], origins: [] } });
});
test.afterAll(async () => {
  await assistant.dispose();
  await tara.client.put("/settings", { mcpEnabled: false, mcpChanges: false });
  for (const id of [tokenId, admin.id]) if (id) await tara.client.del(`/tokens/${id}`);
  await tara.context.close();
});

const card = (page: Page) => page.locator("section.mcp-card");
const ADDRESS = `${BASE_URL}/api/mcp`;

/** One JSON-RPC message, as an MCP client posts it. */
async function rpc(body: Record<string, unknown>, session?: string, as = token, query = "") {
  const response = await assistant.post(`${ADDRESS}${query}`, {
    headers: {
      Authorization: `Bearer ${as}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(session ? { "Mcp-Session-Id": session, "MCP-Protocol-Version": "2025-11-25" } : {}),
    },
    data: body,
  });
  const text = await response.text();
  return { status: response.status(), session: response.headers()["mcp-session-id"], body: (text ? JSON.parse(text) : null) as Record<string, any> | null };
}

const INITIALIZE = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "lab-assistant", version: "1.0" } } };

/** Opens a session for a token, and gives a call of a tool in it. */
async function open(as: string, query = "") {
  const session = (await rpc(INITIALIZE, undefined, as, query)).session!;
  expect(session).toMatch(/^[0-9a-f-]{36}$/);
  let id = 1;
  return {
    session,
    tools: async () => (await rpc({ jsonrpc: "2.0", id: ++id, method: "tools/list" }, session, as)).body!.result.tools as { name: string; annotations: { readOnlyHint: boolean } }[],
    call: async (name: string, args: Record<string, unknown> = {}) => {
      const { body } = await rpc({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }, session, as);
      expect(body!.error, JSON.stringify(body)).toBeUndefined();
      return body!.result as { isError: boolean; content: { text: string }[]; structuredContent: Record<string, any> };
    },
  };
}

test("K64 Settings & outputs turns the MCP server on and off, and gives its address and client configurations to copy, the token left in NERDPOLL_TOKEN", async () => {
  const { page } = tara;
  await tara.client.put("/settings", { mcpEnabled: false, mcpChanges: false });
  await tara.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE_URL });
  await openSettings(page);
  const mcp = card(page);
  await expect(mcp.getByRole("heading", { name: "MCP server", level: 2 })).toBeVisible();
  await expect(mcp.locator(".mcp-facts .pill").first()).toHaveText("Off");
  await expect(mcp.getByText("Turn the server on first: until then it refuses every client.")).toBeVisible();
  await expect(mcp.getByLabel("MCP server address")).toHaveText(ADDRESS);

  // Off, the server refuses even a good token.
  const refused = await rpc(INITIALIZE);
  expect(refused.status).toBe(403);
  expect(refused.body!.error).toBe("The MCP server is off. An administrator turns it on in Settings & outputs.");

  await mcp.getByRole("button", { name: "Turn on" }).click();
  await expect(mcp.locator(".banner-ok")).toHaveText("The MCP server is on.");
  await expect(mcp.locator(".mcp-facts .pill").first()).toHaveText("On");
  expect((await tara.client.get("/settings")).body.settings.mcpEnabled).toBe(true);

  // The address, and each configuration, copy as shown.
  await mcp.locator(".mcp-address").getByRole("button", { name: "Copy" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ADDRESS);
  const command = `claude mcp add --transport http --scope project nerdpoll ${ADDRESS} --header 'Authorization: Bearer \${NERDPOLL_TOKEN}'`;
  await expect(mcp.getByRole("heading", { name: "Claude Code", level: 3 })).toBeVisible();
  await expect(mcp.getByLabel("Claude Code", { exact: true })).toHaveText(command);
  await mcp.getByRole("button", { name: "Copy the Claude Code configuration" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(command);
  await mcp.getByRole("button", { name: "Copy the .mcp.json and other clients configuration" }).click();
  const json = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  expect(json).toEqual({ mcpServers: { nerdpoll: { type: "http", url: ADDRESS, headers: { Authorization: "Bearer ${NERDPOLL_TOKEN}" } } } });
  // No token is on the page: only the variable's name.
  expect(await mcp.textContent()).not.toContain("np_");

  await expect(mcp.getByRole("heading", { name: "The 101 tools" })).toBeVisible();
  await expect(mcp.locator(".mcp-tools li")).toHaveCount(101);
  await mcp.locator(".mcp-tools summary", { hasText: "Inventory" }).click();
  await expect(mcp.locator(".mcp-tools li:visible").first()).toContainText("list_networks");
  await expect(mcp.locator(".mcp-tools li:visible").first()).toContainText("viewer token");
  await expect(mcp.locator(".mcp-tools li:visible", { hasText: "delete_device" })).toContainText("changes, not allowed");

  // Turn off asks first, and ends a session that is open.
  const opened = await rpc(INITIALIZE);
  expect(opened.status).toBe(200);
  await mcp.getByRole("button", { name: "Turn off" }).click();
  expect(await answerYes(page)).toContain("Assistants connected now lose their session");
  await expect(mcp.locator(".banner-ok")).toHaveText("The MCP server is off. Open sessions ended.");
  await expect(mcp.locator(".mcp-facts .pill").first()).toHaveText("Off");
  await tara.client.put("/settings", { mcpEnabled: true });
  expect((await rpc({ jsonrpc: "2.0", id: 2, method: "ping" }, opened.session)).status).toBe(404);
});

test("K65 a viewer token talks MCP: it initializes, lists only tools that read, finds core1 and the device that holds 192.0.2.1, and the audit log records its session by token", async () => {
  const client = api(tara.page.request);
  const hq = await ensureHqDevices(client);
  expect((await scan(client, hq)).status).toBe("completed");
  expect((await tara.client.put("/settings", { mcpEnabled: true })).status).toBe(200);

  const init = await rpc(INITIALIZE);
  expect(init.status, JSON.stringify(init.body)).toBe(200);
  expect(init.body!.result).toMatchObject({ protocolVersion: "2025-11-25", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "nerdpoll1337" } });
  const session = init.session!;
  expect(session).toMatch(/^[0-9a-f-]{36}$/);
  expect((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" }, session)).status).toBe(202);

  const tools = (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, session)).body!.result.tools as { name: string; annotations: { readOnlyHint: boolean } }[];
  expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["get_overview", "search_devices", "find_address", "list_interfaces", "get_config_backup", "crypto_findings"]));
  expect(tools.filter((tool) => /^(list_audit_log|list_outputs|start_|delete_)/.test(tool.name))).toEqual([]);
  expect((await (await open(token, "?groups=scans")).tools()).map((tool) => tool.name)).toEqual(["list_scans", "get_scan", "get_scan_log", "estimate_scan", "get_cluster", "get_cluster_node", "list_polling_agents"]);
  expect(tools.every((tool) => tool.annotations.readOnlyHint)).toBe(true);

  // search_devices answers what the Devices list shows for core1.
  const search = (await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_devices", arguments: { query: "core1.example.com" } } }, session)).body!.result;
  const listed = (await client.get("/devices?search=core1.example.com")).body.items as { id: number; name: string; managementIp: string }[];
  expect(search.isError).toBe(false);
  expect(search.structuredContent.items.map((device: { id: number }) => device.id)).toEqual(listed.map((device) => device.id));
  expect(JSON.parse(search.content[0].text)).toEqual(search.structuredContent);

  // find_address: 192.0.2.1 is core1's management address.
  const found = (await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "find_address", arguments: { address: "192.0.2.1" } } }, session)).body!.result.structuredContent;
  expect(found.matches[0]).toMatchObject({ kind: "management", device: { name: "core1.example.com", networkName: "HQ devices" } });

  // list_interfaces: core1's, as its page has them.
  const ports = (await rpc({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "list_interfaces", arguments: { deviceId: found.matches[0].device.id, limit: 200 } } }, session)).body!.result.structuredContent;
  expect(ports.items.map((port: { name: string }) => port.name)).toEqual((await client.get(`/devices/${found.matches[0].device.id}`)).body.interfaces.map((port: { name: string }) => port.name));

  // A tool that does not exist, and an argument the schema does not have, are protocol errors.
  expect((await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "reboot_device", arguments: {} } }, session)).body!.error.code).toBe(-32602);
  expect((await rpc({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "list_scans", arguments: { networkId: hq, force: true } } }, session)).body!.error.code).toBe(-32602);

  // Ending the session records it, with its tool calls, under the token's name.
  const ended = await assistant.delete(ADDRESS, { headers: { Authorization: `Bearer ${token}`, "Mcp-Session-Id": session } });
  expect(ended.status()).toBe(204);
  const audit = (await client.get("/audit?search=mcp.session")).body.items as { action: string; target: string; detail: string }[];
  // The session that asked for one group is still open, so its entry stands between these two.
  const opened = [`token Assistant (${tokenPrefix})`, "opened: MCP 2025-11-25, lab-assistant 1.0"];
  expect(audit.slice(0, 3).map((entry) => [entry.target, entry.detail])).toEqual([[opened[0], "closed: 3 tool calls"], opened, opened]);
  await tara.page.goto("/audit");
  await tara.page.getByLabel("Search the audit log").fill("mcp.session");
  await expect(tara.page.locator("tbody tr").first()).toContainText("closed: 3 tool calls");
});

test("K81 Allow changes lets an admin token make, scan, and delete a network over MCP, a viewer token still only reads, and Stop changes ends it at once", async () => {
  const { page, client } = tara;
  const credentialId = await ensureV2c(client);
  await client.put("/settings", { mcpEnabled: true, mcpChanges: false });
  await openSettings(page);
  const mcp = card(page);
  const state = mcp.locator(".mcp-changes .pill");
  await expect(state).toHaveText("Not allowed");
  const operator = await open(admin.token);
  expect((await operator.tools()).every((tool) => tool.annotations.readOnlyHint)).toBe(true);
  const off = await operator.call("start_scan", { networkId: 1 });
  expect(off.isError).toBe(true);
  expect(off.content[0]!.text).toContain("changes over MCP are off");

  await mcp.getByRole("button", { name: "Allow changes" }).click();
  expect(await answerYes(page)).toContain("One with a scan token can start and cancel scans.");
  await expect(mcp.locator(".banner-ok")).toHaveText("An assistant with a scan or admin token can now change things.");
  await expect(state).toHaveText("Allowed");
  await mcp.locator(".mcp-tools summary", { hasText: "Scans" }).click();
  await expect(mcp.locator(".mcp-tools li:visible", { hasText: "start_scan" }).locator(".pill")).toHaveText(["scan token", "changes"]);

  const made = await operator.call("create_network", { name: "MCP branch", targets: "192.0.2.1", snmpCredentialIds: [credentialId], description: "Made over MCP" });
  expect(made.isError, made.content[0]!.text).toBe(false);
  const id = made.structuredContent.network.id as number;
  // Every network on one page: by now the lab has more than ten.
  await page.goto("/networks?size=100");
  await expect(page.locator("main tbody tr", { hasText: "MCP branch" })).toBeVisible();
  const started = await operator.call("start_scan", { networkId: id });
  expect(started.isError, started.content[0]!.text).toBe(false);
  await expect.poll(async () => (await operator.call("get_scan", { id: started.structuredContent.run.id })).structuredContent.run.status, { timeout: 30_000 }).toBe("completed");

  const viewer = await open(token);
  const refused = await viewer.call("create_network", { name: "Not allowed", targets: "192.0.2.9", snmpCredentialIds: [credentialId] });
  expect(refused.content[0]!.text).toBe("create_network needs an administrator, or an API token with the admin role.");
  expect((await operator.call("delete_network", { id })).isError).toBe(false);
  await page.reload();
  await expect(page.locator("main tbody tr").first()).toBeVisible();
  await expect(page.locator("main tbody tr", { hasText: "MCP branch" })).toHaveCount(0);

  // The audit log: what the assistant asked for, and the change itself.
  await page.goto("/audit");
  await page.getByLabel("Search the audit log").fill("mcp.call");
  await expect(page.locator("main tbody tr", { hasText: "create_network: done" }).first()).toContainText(`tara via token ${admin.prefix}`);
  await page.getByLabel("Search the audit log").fill("network.create");
  await expect(page.locator("main tbody tr", { hasText: "MCP branch" }).first()).toContainText(`tara via token ${admin.prefix}`);

  await openSettings(page);
  await mcp.getByRole("button", { name: "Stop changes" }).click();
  await expect(mcp.locator(".banner-ok")).toHaveText("An assistant can now only read.");
  await expect(state).toHaveText("Not allowed");
  expect((await operator.call("start_scan", { networkId: 1 })).isError).toBe(true);
});

test("K82 GET /api/openapi.json describes every documented route to a token, and only an admin token reads the users", async () => {
  const viewer = bearer(assistant, token);
  const document = await viewer.get("/openapi.json");
  expect(document.status).toBe(200);
  expect(document.body).toMatchObject({ openapi: "3.1.0", info: { title: "NerdPoll1337 API", version: (await viewer.get("/about")).body.version } });
  const described = Object.entries(document.body.paths as Record<string, object>).flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ":$1")}`));
  const documented = [...readFileSync(new URL("../../docs/api.md", import.meta.url), "utf8").matchAll(/^\| `((?:GET|POST|PUT|PATCH|DELETE) \/api\/[^`\s]*)` \|/gm)].map((match) => match[1]);
  expect(described.sort()).toEqual(documented.sort());
  expect((await viewer.get("/users")).status).toBe(403);
  const users = await bearer(assistant, admin.token).get("/users");
  expect(users.status).toBe(200);
  expect(users.body.items.map((user: { username: string }) => user.username)).toContain("tara");
});
