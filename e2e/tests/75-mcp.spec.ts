// The MCP server (#139), as an administrator sets it up and as an assistant reads it: Settings & outputs turns it
// on and gives the address and client configurations to copy; a request context with no cookies that sends only a
// viewer API token, made by tara (lab.ts tokenAdmin), then talks MCP to it. The rows turn the server off and delete
// the token at the end.
import { request as playwrightRequest, type APIRequestContext, type Page } from "@playwright/test";
import { answerYes, api, ensureHqDevices, expect, scan, test, tokenAdmin } from "./lab.js";
import { BASE_URL } from "./ports.js";

test.describe.configure({ mode: "serial" });

let tara: Awaited<ReturnType<typeof tokenAdmin>>;
let assistant: APIRequestContext;
let token = "";
let tokenId = 0;
let tokenPrefix = "";

test.beforeAll(async ({ browser }) => {
  tara = await tokenAdmin(browser);
  const created = await tara.client.post("/tokens", { name: "Assistant", role: "viewer", expiresInDays: 30, code: await tara.codes.next() });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  token = created.body.secret;
  tokenId = created.body.token.id;
  tokenPrefix = created.body.token.prefix;
  assistant = await playwrightRequest.newContext({ storageState: { cookies: [], origins: [] } });
});
test.afterAll(async () => {
  await assistant.dispose();
  await tara.client.put("/settings", { mcpEnabled: false });
  if (tokenId) await tara.client.del(`/tokens/${tokenId}`);
  await tara.context.close();
});

const card = (page: Page) => page.locator("section.mcp-card");
const ADDRESS = `${BASE_URL}/api/mcp`;

/** One JSON-RPC message, as an MCP client posts it. */
async function rpc(body: Record<string, unknown>, session?: string) {
  const response = await assistant.post(ADDRESS, {
    headers: {
      Authorization: `Bearer ${token}`,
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

test("K64 Settings & outputs turns the MCP server on and off, and gives its address and client configurations to copy, the token left in NERDPOLL_TOKEN", async () => {
  const { page } = tara;
  await tara.client.put("/settings", { mcpEnabled: false });
  await tara.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE_URL });
  await page.goto("/settings");
  const mcp = card(page);
  await expect(mcp.getByRole("heading", { name: "MCP server", level: 2 })).toBeVisible();
  await expect(mcp.locator(".pill")).toHaveText("Off");
  await expect(mcp.getByText("Turn the server on first: until then it refuses every client.")).toBeVisible();
  await expect(mcp.getByLabel("MCP server address")).toHaveText(ADDRESS);

  // Off, the server refuses even a good token.
  const refused = await rpc(INITIALIZE);
  expect(refused.status).toBe(403);
  expect(refused.body!.error).toBe("The MCP server is off. An administrator turns it on in Settings & outputs.");

  await mcp.getByRole("button", { name: "Turn on" }).click();
  await expect(mcp.locator(".banner-ok")).toHaveText("The MCP server is on.");
  await expect(mcp.locator(".pill")).toHaveText("On");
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

  await mcp.getByText("The 13 tools").click();
  await expect(mcp.locator(".mcp-tools li")).toHaveCount(13);
  await expect(mcp.locator(".mcp-tools li").first()).toHaveText("list_networks: every network, with its devices and last scan");

  // Turn off asks first, and ends a session that is open.
  const open = await rpc(INITIALIZE);
  expect(open.status).toBe(200);
  await mcp.getByRole("button", { name: "Turn off" }).click();
  expect(await answerYes(page)).toContain("Assistants connected now lose their session");
  await expect(mcp.locator(".banner-ok")).toHaveText("The MCP server is off. Open sessions ended.");
  await expect(mcp.locator(".pill")).toHaveText("Off");
  await tara.client.put("/settings", { mcpEnabled: true });
  expect((await rpc({ jsonrpc: "2.0", id: 2, method: "ping" }, open.session)).status).toBe(404);
});

test("K65 a viewer token talks MCP: it initializes, lists thirteen read-only tools, finds core1 and the device that holds 192.0.2.1, and the audit log records its session by token", async () => {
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
  expect(tools.map((tool) => tool.name)).toEqual(["list_networks", "search_devices", "get_device", "find_address", "list_changes", "get_topology", "crypto_findings", "search_crypto_assets", "get_crypto_asset", "check_crypto_policy", "migration_plan", "list_scans", "nerdgram_diagrams"]);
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

  // A tool that does not exist, and an argument the schema does not have, are protocol errors.
  expect((await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "delete_device", arguments: {} } }, session)).body!.error.code).toBe(-32602);
  expect((await rpc({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "list_scans", arguments: { networkId: hq, force: true } } }, session)).body!.error.code).toBe(-32602);

  // Ending the session records it, with its tool calls, under the token's name.
  const ended = await assistant.delete(ADDRESS, { headers: { Authorization: `Bearer ${token}`, "Mcp-Session-Id": session } });
  expect(ended.status()).toBe(204);
  const audit = (await client.get("/audit?search=mcp.session")).body.items as { action: string; target: string; detail: string }[];
  expect(audit.slice(0, 2).map((entry) => [entry.target, entry.detail])).toEqual([
    [`token Assistant (${tokenPrefix})`, "closed: 2 tool calls"],
    [`token Assistant (${tokenPrefix})`, "opened: MCP 2025-11-25, lab-assistant 1.0"],
  ]);
  await tara.page.goto("/audit");
  await tara.page.getByLabel("Search the audit log").fill("mcp.session");
  await expect(tara.page.locator("tbody tr").first()).toContainText("closed: 2 tool calls");
});
