// The MCP server (#139): JSON-RPC 2.0 over Streamable HTTP at /api/mcp, read-only tools, off until an
// administrator turns it on. A viewer token is enough; no token is refused; sessions belong to their caller;
// each tool answers what the matching REST route answers, never a secret.
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { MCP_LATEST } from "../src/mcp/protocol.js";
import { McpSessions } from "../src/mcp/sessions.js";
import { callTool, MAX_ANSWER_CHARS, toolList } from "../src/mcp/tools.js";
import { listenFakeNerdgram } from "./fakeNerdgram.js";
import { adminAgent, apiToken, fakeSnmpFactory, makeTestApp, syntheticDevice, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
let nerdgram: Awaited<ReturnType<typeof listenFakeNerdgram>> | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await nerdgram?.close();
  nerdgram = undefined;
});

const CORE = syntheticDevice({
  sysName: "core1.example.com",
  sysObjectId: "1.3.6.1.4.1.9.1.2494",
  sysDescr: "Cisco IOS Software, IOS-XE Software, Version 17.9.4",
  interfaces: [
    { ifIndex: 1, name: "GigabitEthernet1/0/1", ip: "192.0.2.1", mac: "00:00:5e:00:53:01" },
    { ifIndex: 2, name: "GigabitEthernet1/0/2", ip: "198.51.100.1" },
  ],
  lldp: [{ localPort: 2, remoteName: "access1.example.com", remotePort: "Ethernet1", remoteIp: "192.0.2.2" }],
});
const ACCESS = syntheticDevice({
  sysName: "access1.example.com",
  sysObjectId: "1.3.6.1.4.1.30065.1.3011",
  sysDescr: "Arista Networks EOS version 4.30.1F",
  interfaces: [{ ifIndex: 1, name: "Ethernet1", ip: "192.0.2.2" }],
});

const NG_TOKEN = "ngp_placeholder_token_for_mcp";

/** An admin, one scanned network (core1, access1), a viewer token and an admin token, and the MCP server on. */
async function setup(on = true) {
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.1": CORE, "192.0.2.2": ACCESS }) });
  const admin = await adminAgent(test);
  const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: CORE.community } });
  const network = (await admin.post("/api/networks").send({ name: "HQ", site: "Main office", targets: "192.0.2.1-2", snmpTimeoutMs: 250, snmpCredentialIds: [credential.body.credential.id] })).body.network.id as number;
  await admin.post(`/api/networks/${network}/scan`).send();
  await test.ctx.discovery.idle();
  if (on) expect((await admin.put("/api/settings").send({ mcpEnabled: true })).status).toBe(200);
  const viewer = await apiToken(test, admin, "viewer", "Assistant");
  const adminToken = await apiToken(test, admin, "admin", "Admin assistant");
  const core = test.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE sys_name = ?", ["core1.example.com"])!.id;
  const access = test.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE sys_name = ?", ["access1.example.com"])!.id;
  return { admin, network, viewer, adminToken, core, access, app: test.app };
}

type Client = { id: string; rpc: (method: string, params?: Record<string, unknown>) => Promise<request.Response>; call: (name: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>> };

/** initialize, then notifications/initialized, as a client does; then requests in the session. */
async function connect(app: TestApp["app"], token: string): Promise<Client> {
  const init = await post(app, token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_LATEST, capabilities: {}, clientInfo: { name: "test-client", version: "1.0" } } });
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

function post(app: TestApp["app"], token: string | null, body: unknown, headers: Record<string, string> = {}) {
  let req = request(app).post("/api/mcp").set("Accept", "application/json, text/event-stream").set("Content-Type", "application/json");
  if (token) req = req.set("Authorization", `Bearer ${token}`);
  for (const [name, value] of Object.entries(headers)) req = req.set(name, value);
  return req.send(JSON.stringify(body));
}

const data = (result: Record<string, unknown>) => result.structuredContent as Record<string, any>;

describe("MCP server (#139)", () => {
  it("is off until an administrator turns it on, refuses a caller with no token, and takes a viewer token", async () => {
    const { admin, viewer, app } = await setup(false);
    expect((await admin.get("/api/settings")).body.settings.mcpEnabled).toBe(false);
    const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MCP_LATEST, capabilities: {}, clientInfo: { name: "x", version: "1" } } };

    const off = await post(app, viewer.secret, initialize);
    expect(off.status).toBe(403);
    expect(off.body.error).toBe("The MCP server is off. An administrator turns it on in Settings & outputs.");

    expect((await post(app, null, initialize)).status).toBe(401);
    expect((await post(app, "np_not_a_real_token", initialize)).status).toBe(401);
    // A viewer token cannot turn it on: settings are for administrators.
    expect((await request(app).put("/api/settings").set("Authorization", `Bearer ${viewer.secret}`).send({ mcpEnabled: true })).status).toBe(403);

    expect((await admin.put("/api/settings").send({ mcpEnabled: true })).body.settings.mcpEnabled).toBe(true);
    const res = await post(app, viewer.secret, initialize);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: MCP_LATEST,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "nerdpoll1337", title: "NerdPoll1337", version: "0.0.0-test" },
        instructions: expect.stringContaining("Every tool reads; none changes anything."),
      },
    });
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
  });

  it("follows the protocol's session and header rules", async () => {
    const { viewer, adminToken, app } = await setup();
    // An older client's version is answered in kind; an unknown one gets the newest.
    const older = await post(app, viewer.secret, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "old", version: "1" } } });
    expect(older.body.result.protocolVersion).toBe("2025-03-26");
    const unknown = await post(app, viewer.secret, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2099-01-01", capabilities: {}, clientInfo: { name: "new", version: "1" } } });
    expect(unknown.body.result.protocolVersion).toBe(MCP_LATEST);

    const client = await connect(app, viewer.secret);
    expect((await client.rpc("ping")).body).toEqual({ jsonrpc: "2.0", id: 2, result: {} });

    // No session: 400. An unknown session: 404, so the client initializes again.
    const noSession = await post(app, viewer.secret, { jsonrpc: "2.0", id: 9, method: "ping" });
    expect(noSession.status).toBe(400);
    expect(noSession.body.error.code).toBe(-32600);
    const unknownSession = await post(app, viewer.secret, { jsonrpc: "2.0", id: 9, method: "ping" }, { "Mcp-Session-Id": "00000000-0000-4000-8000-000000000000" });
    expect(unknownSession.status).toBe(404);
    expect(unknownSession.body.error.code).toBe(-32001);
    // Another caller cannot use the session, even an administrator's token.
    expect((await post(app, adminToken.secret, { jsonrpc: "2.0", id: 9, method: "ping" }, { "Mcp-Session-Id": client.id })).status).toBe(404);
    // An unsupported MCP-Protocol-Version header: 400.
    const badVersion = await post(app, viewer.secret, { jsonrpc: "2.0", id: 9, method: "ping" }, { "Mcp-Session-Id": client.id, "MCP-Protocol-Version": "1999-01-01" });
    expect(badVersion.status).toBe(400);
    // A client that does not accept JSON: 406.
    const notJson = await request(app).post("/api/mcp").set("Authorization", `Bearer ${viewer.secret}`).set("Accept", "text/event-stream").set("Content-Type", "application/json").send(JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping" }));
    expect(notJson.status).toBe(406);
    // Not JSON-RPC, a batch, and JSON that does not parse.
    expect((await post(app, viewer.secret, { id: 1, method: "ping" }, { "Mcp-Session-Id": client.id })).body.error.code).toBe(-32600);
    expect((await post(app, viewer.secret, [{ jsonrpc: "2.0", id: 1, method: "ping" }], { "Mcp-Session-Id": client.id })).body.error.code).toBe(-32600);
    const broken = await request(app).post("/api/mcp").set("Authorization", `Bearer ${viewer.secret}`).set("Content-Type", "application/json").send("{not json");
    expect(broken.status).toBe(400);
    expect(broken.body).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "The body is not valid JSON." } });
    // A method the server does not have: -32601. initialize again in the session: -32600.
    const missing = await client.rpc("resources/list");
    expect(missing.body.error).toEqual({ code: -32601, message: "This server has no method resources/list: it offers ping, tools/list, and tools/call." });
    expect((await client.rpc("initialize", { protocolVersion: MCP_LATEST })).body.error.code).toBe(-32600);
    // A browser page on another site cannot reach it.
    expect((await post(app, viewer.secret, { jsonrpc: "2.0", id: 9, method: "ping" }, { "Mcp-Session-Id": client.id, Origin: "https://elsewhere.example.com" })).status).toBe(403);

    // GET offers no event stream.
    const stream = await request(app).get("/api/mcp").set("Authorization", `Bearer ${viewer.secret}`).set("Accept", "text/event-stream");
    expect(stream.status).toBe(405);
    expect(stream.headers.allow).toBe("POST, DELETE");

    // DELETE ends the session; then it is gone.
    expect((await request(app).delete("/api/mcp").set("Authorization", `Bearer ${viewer.secret}`).set("Mcp-Session-Id", client.id)).status).toBe(204);
    expect((await client.rpc("ping")).status).toBe(404);
    expect((await request(app).delete("/api/mcp").set("Authorization", `Bearer ${viewer.secret}`).set("Mcp-Session-Id", client.id)).status).toBe(404);
    expect((await request(app).delete("/api/mcp").set("Authorization", `Bearer ${viewer.secret}`)).status).toBe(400);
  });

  it("lists thirteen read-only tools, each with a JSON Schema for its arguments", async () => {
    const { viewer, app } = await setup();
    const client = await connect(app, viewer.secret);
    const tools = (await client.rpc("tools/list")).body.result.tools as { name: string; inputSchema: Record<string, unknown>; annotations: Record<string, unknown> }[];
    expect(tools.map((tool) => tool.name)).toEqual(["list_networks", "search_devices", "get_device", "find_address", "list_changes", "get_topology", "crypto_findings", "search_crypto_assets", "get_crypto_asset", "check_crypto_policy", "migration_plan", "list_scans", "nerdgram_diagrams"]);
    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    }
    expect(tools.find((tool) => tool.name === "find_address")!.inputSchema).toMatchObject({ required: ["address"], properties: { address: { type: "string", maxLength: 64 } } });
    expect(toolList()).toEqual(tools);
  });

  it("answers each tool from the inventory, as the REST routes do", async () => {
    const { admin, network, viewer, core, access, app } = await setup();
    const client = await connect(app, viewer.secret);

    const networks = data(await client.call("list_networks"));
    expect(networks.items).toEqual([expect.objectContaining({ id: network, name: "HQ", kind: "devices", site: "Main office", deviceCount: 2, cryptoScansAllowed: false })]);

    const found = data(await client.call("search_devices", { query: "core1" }));
    expect(found.total).toBe(1);
    expect(found.items[0]).toMatchObject({ id: core, name: "core1.example.com", managementIp: "192.0.2.1", vendor: "Cisco", networkName: "HQ", status: "up" });
    expect(data(await client.call("search_devices", { networkId: network, limit: 1 }))).toMatchObject({ total: 2, returned: 1 });

    // get_device is GET /api/devices/:id, by id or by name, with the hardware list.
    const byId = data(await client.call("get_device", { id: core }));
    const route = (await admin.get(`/api/devices/${core}`)).body;
    expect({ ...byId, components: undefined }).toEqual({ ...route, components: undefined });
    expect(byId.components).toEqual([]);
    expect(data(await client.call("get_device", { name: "ACCESS1.example.com" })).device.id).toBe(access);
    const none = await client.call("get_device", { name: "nowhere.example.com" });
    expect(none).toEqual({ content: [{ type: "text", text: 'No device is named "nowhere.example.com". search_devices finds one by part of its name.' }], isError: true });

    // find_address: a management address, an interface address and MAC, and an endpoint on an access port.
    test!.ctx.db.run("INSERT INTO endpoints (device_id, interface, vlan, mac, ips, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [
      access,
      "Ethernet7",
      20,
      "00:00:5e:00:53:42",
      "203.0.113.42",
      "2026-12-01T00:00:00.000Z",
      "2026-12-20T00:00:00.000Z",
    ]);
    const management = data(await client.call("find_address", { address: "192.0.2.1" }));
    expect(management.matches.map((match: { kind: string }) => match.kind)).toEqual(["management", "interface"]);
    expect(management.matches[1]).toMatchObject({ kind: "interface", device: { id: core, name: "core1.example.com", networkName: "HQ" }, interface: "GigabitEthernet1/0/1" });
    expect(data(await client.call("find_address", { address: "198.51.100.1" })).matches).toEqual([expect.objectContaining({ kind: "interface", interface: "GigabitEthernet1/0/2" })]);
    expect(data(await client.call("find_address", { address: "203.0.113.42" })).matches).toEqual([
      { kind: "endpoint", device: expect.objectContaining({ id: access }), interface: "Ethernet7", vlan: 20, mac: "00:00:5e:00:53:42", ips: ["203.0.113.42"], lastSeenAt: "2026-12-20T00:00:00.000Z" },
    ]);
    expect(data(await client.call("find_address", { address: "0000.5e00.5342" })).matches[0]).toMatchObject({ kind: "endpoint", interface: "Ethernet7" });
    expect(data(await client.call("find_address", { address: "00-00-5E-00-53-01" })).matches).toEqual([expect.objectContaining({ kind: "interface", interface: "GigabitEthernet1/0/1", mac: "00:00:5e:00:53:01" })]);
    expect(data(await client.call("find_address", { address: "203.0.113.99" }))).toEqual({ address: "203.0.113.99", matches: [], total: 0 });
    expect((await client.call("find_address", { address: "not-an-address" })).isError).toBe(true);

    // list_changes is GET /api/changes.
    const changes = data(await client.call("list_changes", { networkId: network, since: "7d" }));
    const changesRoute = (await admin.get(`/api/changes?networkId=${network}&pageSize=50`)).body;
    expect(changes.items).toEqual(changesRoute.items);
    expect(changes.total).toBe(changesRoute.total);
    expect(changes.total).toBeGreaterThan(0);
    expect(data(await client.call("list_changes", { kinds: ["device_removed"] })).total).toBe(0);

    // get_topology is the topology document; omit leaves parts out.
    const topology = data(await client.call("get_topology", { networkIds: [network] }));
    const topologyRoute = (await request(app).get(`/api/networks/${network}/topology`).set("Authorization", `Bearer ${viewer.secret}`)).body;
    expect({ ...topology, generatedAt: "" }).toEqual({ ...topologyRoute, generatedAt: "" });
    const slim = data(await client.call("get_topology", { networkIds: [network], omit: ["interfaces", "vlans"] }));
    expect(slim.interfaces).toBeUndefined();
    expect(slim.vlans).toBeUndefined();
    expect(slim.devices).toHaveLength(2);
    expect((await client.call("get_topology", { networkIds: [9999] })).isError).toBe(true);

    // crypto_findings is GET /api/crypto/findings: with no crypto scan, what discovery knows, SNMP v2c on both devices.
    const findings = data(await client.call("crypto_findings", { networkId: network }));
    const findingsRoute = (await admin.get(`/api/crypto/findings?networkId=${network}&pageSize=50`)).body;
    expect(findings.items).toEqual(findingsRoute.items);
    expect(findings.counts).toEqual(findingsRoute.counts);
    expect(findings).toMatchObject({ total: 2, counts: { critical: 0, high: 2, medium: 0, low: 0 }, byRule: { "snmp-unprotected": 2 }, rules: [expect.objectContaining({ id: "snmp-unprotected" })] });
    expect(data(await client.call("crypto_findings", { networkId: network, severity: "critical" })).total).toBe(0);

    // No crypto scan: no assets, every policy unproven, nothing to plan. cbom.test.ts has the tools on a scanned network.
    expect(data(await client.call("search_crypto_assets", { networkId: network }))).toMatchObject({ items: [], total: 0 });
    expect(await client.call("get_crypto_asset", { ref: "crypto/algorithm/none" })).toMatchObject({ isError: true });
    expect(data(await client.call("check_crypto_policy")).policies.map((policy: { days: { pass: boolean }[] }) => policy.days.map((day) => day.pass))).toEqual([[false, false, false], [false, false, false], [false]]);
    expect((await client.rpc("tools/call", { name: "check_crypto_policy", arguments: { at: "2031-01-01" } })).body.error.code).toBe(-32602);
    expect(data(await client.call("migration_plan"))).toMatchObject({ items: [], summary: { endpoints: 0 } });

    // list_scans is GET /api/scans.
    const scans = data(await client.call("list_scans", { networkId: network }));
    expect(scans.items).toEqual((await admin.get(`/api/scans?networkId=${network}`)).body.items);
    expect(scans.items[0]).toMatchObject({ networkName: "HQ", status: "completed", devicesFound: 2 });

    // nerdgram_diagrams: none yet.
    expect(data(await client.call("nerdgram_diagrams"))).toEqual({ items: [{ networkId: network, networkName: "HQ", diagrams: [] }], total: 1 });
  });

  it("refuses an unknown tool and bad arguments as protocol errors, and caps what a tool answers", async () => {
    const { viewer, app, network } = await setup();
    const client = await connect(app, viewer.secret);
    const unknown = await client.rpc("tools/call", { name: "set_device", arguments: {} });
    expect(unknown.body.error).toEqual({ code: -32602, message: 'There is no tool "set_device": tools/list lists them.' });
    const extra = await client.rpc("tools/call", { name: "search_devices", arguments: { query: "core", password: "x" } });
    expect(extra.body.error.code).toBe(-32602);
    expect(extra.body.error.data.issues[0].message).toMatch(/password/);
    const big = await client.rpc("tools/call", { name: "search_devices", arguments: { limit: 500 } });
    expect(big.body.error.code).toBe(-32602);
    expect(big.body.error.data.issues).toEqual([expect.objectContaining({ path: "limit" })]);
    const both = await client.rpc("tools/call", { name: "get_device", arguments: { id: 1, name: "core1.example.com" } });
    expect(both.body.error.data.issues[0].message).toBe("Give id or name, one of them.");

    // An answer over the cap is refused with what to ask for instead.
    for (let i = 0; i < 60; i++) {
      test!.ctx.db.run("INSERT INTO interfaces (device_id, if_index, name, descr, alias) VALUES ((SELECT id FROM devices ORDER BY id LIMIT 1), ?, ?, ?, ?)", [100 + i, `Port${i} ${"x".repeat(4000)}`, "x".repeat(4000), "x".repeat(4000)]);
    }
    const capped = callTool(test!.ctx, "get_topology", { networkIds: [network] }, { admin: false });
    expect(capped.kind).toBe("result");
    const result = (capped as unknown as { result: { isError: boolean; content: { text: string }[] } }).result;
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(new RegExp(`over the ${MAX_ANSWER_CHARS / 1000} KB a tool answers with`));
    expect(callTool(test!.ctx, "get_topology", { networkIds: [network], omit: ["interfaces"] }, { admin: false })).toMatchObject({ result: { isError: false } });
  });

  it("never answers a secret, and gives NerdGram addresses to administrators only", async () => {
    const { admin, network, viewer, adminToken, app } = await setup();
    nerdgram = await listenFakeNerdgram({ [NG_TOKEN]: "read-write" });
    const consumer = await admin.post("/api/nerdgram").send({ name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: NG_TOKEN, folder: "NerdPoll", allNetworks: true, autoSync: false });
    expect(consumer.status).toBe(201);
    expect((await admin.post(`/api/nerdgram/${consumer.body.consumer.id}/sync`).send({})).status).toBe(200);

    const asViewer = await connect(app, viewer.secret);
    const asAdmin = await connect(app, adminToken.secret);
    expect(data(await asViewer.call("nerdgram_diagrams", { networkId: network })).items[0].diagrams).toEqual([{ connection: "Main", path: "NerdPoll/HQ.mmd", url: null }]);
    expect(data(await asAdmin.call("nerdgram_diagrams", { networkId: network })).items[0].diagrams).toEqual([{ connection: "Main", path: "NerdPoll/HQ.mmd", url: `${nerdgram.url}/edit/NerdPoll/HQ.mmd` }]);
    expect(data(await asViewer.call("get_topology", { networkIds: [network] })).networks[0].nerdgram).toEqual([{ connection: "Main", path: "NerdPoll/HQ.mmd", url: null }]);

    // Every answer of every tool, as either caller: no SNMP community, no NerdGram token, no API token.
    const calls: [string, Record<string, unknown>][] = [
      ["list_networks", {}],
      ["search_devices", {}],
      ["get_device", { name: "core1.example.com" }],
      ["find_address", { address: "192.0.2.1" }],
      ["list_changes", {}],
      ["get_topology", { networkIds: [network] }],
      ["crypto_findings", {}],
      ["search_crypto_assets", {}],
      ["check_crypto_policy", {}],
      ["check_crypto_policy", { policy: "nist" }],
      ["migration_plan", {}],
      ["list_scans", {}],
      ["nerdgram_diagrams", {}],
    ];
    for (const client of [asViewer, asAdmin]) {
      for (const [name, args] of calls) {
        const text = JSON.stringify(await client.call(name, args));
        for (const secret of [CORE.community, NG_TOKEN, viewer.secret, adminToken.secret]) expect(text).not.toContain(secret);
      }
    }
  });

  it("records each session in the audit log by token, ends sessions when it is turned off, and limits each caller's rate", async () => {
    const { admin, viewer, app } = await setup();
    const client = await connect(app, viewer.secret);
    await client.call("list_networks");
    await client.call("list_scans");
    expect((await request(app).delete("/api/mcp").set("Authorization", `Bearer ${viewer.secret}`).set("Mcp-Session-Id", client.id)).status).toBe(204);
    const audit = (await admin.get("/api/audit?search=mcp")).body.items as { action: string; target: string; detail: string; username: string }[];
    expect(audit.map((entry) => [entry.action, entry.target, entry.detail])).toEqual([
      ["mcp.session", "token Assistant (" + viewer.secret.slice(0, 11) + ")", "closed: 2 tool calls"],
      ["mcp.session", "token Assistant (" + viewer.secret.slice(0, 11) + ")", `opened: MCP ${MCP_LATEST}, test-client 1.0`],
    ]);
    expect(audit[0]!.username).toMatch(/^admin via token np_/);
    // MCP requests are not each logged as token.use: the session entries say who used it.
    expect((await admin.get("/api/audit?search=token.use")).body.items).toEqual([]);

    // Turning the server off ends open sessions.
    const second = await connect(app, viewer.secret);
    expect((await admin.put("/api/settings").send({ mcpEnabled: false })).status).toBe(200);
    expect((await admin.put("/api/settings").send({ mcpEnabled: true })).status).toBe(200);
    expect((await second.rpc("ping")).status).toBe(404);
    expect((await admin.get("/api/audit?search=mcp")).body.items[0]).toMatchObject({ action: "mcp.session", detail: "closed: 0 tool calls, the MCP server was turned off" });

    // 600 requests a minute per caller; the next is refused with Retry-After.
    const third = await connect(app, viewer.secret);
    let refused: request.Response | undefined;
    for (let i = 0; i < 600 && !refused; i++) {
      const res = await third.rpc("ping");
      if (res.status === 429) refused = res;
    }
    expect(refused?.status).toBe(429);
    expect(Number(refused!.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("ends an idle session after 30 minutes and holds at most 32", () => {
    const closed: string[] = [];
    const sessions = new McpSessions((session, why) => closed.push(`${session.client}: ${why}`), 30 * 60 * 1000, 2);
    const caller = { key: "token:1", userId: 1, username: "admin via token np_x", label: "token A (np_x)" };
    const a = sessions.open(caller, MCP_LATEST, "a", 0)!;
    sessions.open(caller, MCP_LATEST, "b", 1000);
    expect(sessions.open(caller, MCP_LATEST, "c", 2000)).toBeNull();
    expect(sessions.use(a.id, caller, 29 * 60 * 1000)).toBe(a);
    expect(sessions.use(a.id, { ...caller, key: "token:2" }, 29 * 60 * 1000)).toBeUndefined();
    // b was last used at 1 s; at 31 min it is idle and goes, and c fits.
    expect(sessions.open(caller, MCP_LATEST, "c", 31 * 60 * 1000)).not.toBeNull();
    expect(closed).toEqual(["b: idle"]);
    expect(sessions.size).toBe(2);
  });
});
