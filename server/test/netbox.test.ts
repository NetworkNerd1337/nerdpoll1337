// NetBox outputs (#75): NerdPoll creates and updates NetBox objects through
// NetBox's REST API. These tests sync to a fake NetBox on 127.0.0.1
// (fakeNetbox.ts), which enforces the NetBox rules a sync depends on. They
// check the mapping table by table, that a sync changes only what NerdPoll
// created, the dry run, the delete rule, and that the API never shows the token.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { slugify } from "../src/consumers/netboxSync.js";
import { startFakeNetbox, type FakeNetbox } from "./fakeNetbox.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
let netbox: FakeNetbox | undefined;
const hooks: Server[] = [];
afterEach(async () => {
  await test?.close();
  test = undefined;
  await netbox?.close();
  netbox = undefined;
  await Promise.all(hooks.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

const COMMUNITY = "placeholder-community";
const TOKEN = "0123456789abcdef0123456789abcdef01234567";
const READ_TOKEN = "fedcba9876543210fedcba9876543210fedcba98";
const V2_TOKEN = "nbt_placeholder1.PlaceholderV2TokenPlaceholderV2TokenPlaceh";
const EOS = "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8";

/** A leaf: two ports bundled into Port-Channel2000 toward its peer, an access port in VLAN 10, a trunk, and a management address. */
function leaf(n: number, peer: number) {
  return syntheticDevice({
    sysName: `leaf${n}.example.com`,
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
    sysDescr: EOS,
    community: COMMUNITY,
    model: "DCS-7050SX3-48YC8",
    serial: `SN-LEAF-${n}`,
    interfaces: [
      { ifIndex: 1, name: "Ethernet1" },
      { ifIndex: 2, name: "Ethernet2" },
      { ifIndex: 47, name: "Ethernet47" },
      { ifIndex: 48, name: "Ethernet48" },
      { ifIndex: 1002000, name: "Port-Channel2000", type: 161 },
      { ifIndex: 999001, name: "Management1", ip: `192.0.2.6${n}` },
    ],
    bundles: [{ ifIndex: 1002000, members: [47, 48], via: "lag" }],
    lldp: [
      { localPort: 47, remoteName: `leaf${peer}.example.com`, remotePort: "Ethernet47", remoteIp: `192.0.2.6${peer}` },
      { localPort: 48, remoteName: `leaf${peer}.example.com`, remotePort: "Ethernet48", remoteIp: `192.0.2.6${peer}` },
    ],
    vlans: {
      list: [
        { id: 10, name: "users" },
        { id: 20, name: "voice" },
      ],
      ports: [
        { ifIndex: 1, access: 10 },
        { ifIndex: 2, trunk: [10, 20], native: 10 },
      ],
    },
  });
}

function branch() {
  return syntheticDevice({
    sysName: "br-sw1.example.com",
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
    sysDescr: EOS,
    community: COMMUNITY,
    interfaces: [{ ifIndex: 1, name: "Management1", ip: "198.51.100.69" }],
  });
}

type Admin = Awaited<ReturnType<typeof adminAgent>>;

async function setup(fields: Record<string, unknown> = {}, netboxOptions: Parameters<typeof startFakeNetbox>[0] = {}) {
  netbox = await startFakeNetbox({ tokens: { [TOKEN]: "write", [READ_TOKEN]: "read", [V2_TOKEN]: "write" }, ...netboxOptions });
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.61": leaf(1, 2), "192.0.2.62": leaf(2, 1), "198.51.100.69": branch() }) });
  const admin = await adminAgent(test);
  const snmp = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id as number;
  const network = async (name: string, site: string, targets: string) => {
    const created = await admin.post("/api/networks").send({ name, site, targets, snmpCredentialIds: [snmp], snmpTimeoutMs: 250 });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return created.body.network.id as number;
  };
  const leaves = await network("Leaves", "HQ", "192.0.2.61-62");
  const branchNet = await network("Branch", "", "198.51.100.69");
  const connection = await admin
    .post("/api/netbox")
    .send({ name: "Lab NetBox", url: netbox.url, token: TOKEN, allowHttp: true, syncAfterScans: false, ...fields });
  expect(connection.status, JSON.stringify(connection.body)).toBe(201);
  return { admin, leaves, branch: branchNet, id: connection.body.connection.id as number };
}

async function scan(admin: Admin, networkId: number) {
  expect((await admin.post(`/api/networks/${networkId}/scan`).send()).status).toBe(202);
  await test!.ctx.discovery.idle();
  await test!.ctx.netbox.idle();
}

const byName = (items: Record<string, unknown>[], name: string) => items.find((item) => item.name === name)!;
const tagged = (item: Record<string, unknown>) => (item.tags as number[]).length === 1;

describe("NetBox outputs: the connection", () => {
  it("stores the token encrypted, never returns it, and checks the address", async () => {
    const { admin, id } = await setup();
    const list = await admin.get("/api/netbox");
    expect(list.status).toBe(200);
    expect(list.body.items).toEqual([
      expect.objectContaining({ id, name: "Lab NetBox", baseUrl: netbox!.url, hasToken: true, allowHttp: true, enabled: true, syncAfterScans: false, allNetworks: true, networkIds: [], deleteRemoved: false, lastSyncStatus: "" }),
    ]);
    expect(JSON.stringify(list.body)).not.toContain(TOKEN);
    const row = test!.ctx.db.get<{ token_enc: string }>("SELECT token_enc FROM netbox_connections WHERE id = ?", [id])!;
    expect(row.token_enc).not.toContain(TOKEN);
    expect(test!.ctx.box.decrypt(row.token_enc, `netbox_connections:${id}:token`)).toBe(TOKEN);

    // An http:// address needs Allow plain HTTP; an address with a user name is refused; /api at the end is dropped.
    const plain = await admin.post("/api/netbox").send({ name: "Plain", url: "http://netbox.example.com", token: TOKEN });
    expect(plain.status).toBe(400);
    expect(plain.body.error).toBe("url: Use an https:// address, or turn on Allow plain HTTP for this connection.");
    expect((await admin.post("/api/netbox").send({ name: "User", url: "https://user:pass@netbox.example.com", token: TOKEN })).status).toBe(400);
    expect((await admin.post("/api/netbox").send({ name: "No token", url: "https://netbox.example.com" })).body.error).toBe("token: Enter the NetBox API token.");
    const api = await admin.post("/api/netbox").send({ name: "With api", url: "https://netbox.example.com/api/", token: TOKEN });
    expect(api.body.connection.baseUrl).toBe("https://netbox.example.com");
    expect((await admin.post("/api/netbox").send({ name: "lab netbox", url: "https://netbox.example.com", token: TOKEN })).status).toBe(409);
    expect((await admin.post("/api/netbox").send({ name: "Strict", url: "https://netbox.example.com", token: TOKEN, extra: 1 })).status).toBe(400);

    // An empty token keeps the stored one; a new one replaces it. Turning plain HTTP off with an http:// address is refused.
    const keep = await admin.put(`/api/netbox/${id}`).send({ name: "Lab NetBox", allowHttp: true, syncAfterScans: false, deleteRemoved: true });
    expect(keep.status, JSON.stringify(keep.body)).toBe(200);
    expect(keep.body.connection).toMatchObject({ hasToken: true, deleteRemoved: true, baseUrl: netbox!.url });
    expect(test!.ctx.box.decrypt(test!.ctx.db.get<{ token_enc: string }>("SELECT token_enc FROM netbox_connections WHERE id = ?", [id])!.token_enc, `netbox_connections:${id}:token`)).toBe(TOKEN);
    expect((await admin.put(`/api/netbox/${id}`).send({ name: "Lab NetBox", allowHttp: false })).status).toBe(400);

    // The audit log names the connection and its address, never the token.
    const audit = await admin.get("/api/audit?search=netbox");
    expect(JSON.stringify(audit.body)).toContain("netbox.create");
    expect(JSON.stringify(audit.body)).not.toContain(TOKEN);

    expect((await admin.delete(`/api/netbox/${id}`)).status).toBe(200);
    expect((await admin.get("/api/netbox")).body.items.map((item: { name: string }) => item.name)).toEqual(["With api"]);
  });

  it("is for administrators only", async () => {
    const { admin, id } = await setup();
    const viewer = await userAgent(test!, admin);
    expect((await viewer.agent.get("/api/netbox")).status).toBe(403);
    expect((await viewer.agent.post(`/api/netbox/${id}/dry-run`).send({})).status).toBe(403);
    expect((await viewer.agent.post(`/api/netbox/${id}/sync`).send({})).status).toBe(403);
    expect((await request(test!.app).get("/api/netbox")).status).toBe(401);
  });

  it("tests the connection: NetBox's version, a refused token, and a NetBox too old", async () => {
    const { admin, id } = await setup();
    const ok = await admin.post(`/api/netbox/${id}/test`).send({});
    expect(ok.body).toMatchObject({ ok: true, version: "4.7.7", message: "Connected to NetBox 4.7.7. The token can read devices. Run a dry run to see what a sync would write." });
    expect(ok.body.connection.netboxVersion).toBe("4.7.7");
    // A test writes nothing.
    expect(netbox!.requests.every((item) => item.method === "GET")).toBe(true);

    netbox!.setToken(TOKEN, "none");
    const refused = await admin.post(`/api/netbox/${id}/test`).send({});
    expect(refused.body.ok).toBe(false);
    expect(refused.body.message).toBe(
      "NetBox answered 403 to GET /api/status/: Invalid v1 token. Check the API token, that it is write enabled, and that its user has the permissions in the NetBox section of the docs.",
    );
    expect(refused.body.message).not.toContain(TOKEN);

    netbox!.setToken(TOKEN, "write");
    netbox!.version = "3.7.8";
    expect((await admin.post(`/api/netbox/${id}/test`).send({})).body.message).toBe("NetBox 3.7.8 is older than NerdPoll supports. Use NetBox 4.0 or later.");
  });

  it("sends a v2 token as Bearer and a v1 token as Token", async () => {
    const { admin, id } = await setup();
    await admin.post(`/api/netbox/${id}/test`).send({});
    expect(new Set(netbox!.requests.map((item) => item.scheme))).toEqual(new Set(["Token"]));
    expect((await admin.put(`/api/netbox/${id}`).send({ name: "Lab NetBox", allowHttp: true, token: V2_TOKEN })).status).toBe(200);
    netbox!.requests.length = 0;
    expect((await admin.post(`/api/netbox/${id}/test`).send({})).body.ok).toBe(true);
    expect(new Set(netbox!.requests.map((item) => item.scheme))).toEqual(new Set(["Bearer"]));
  });
});

describe("NetBox outputs: the sync", () => {
  it("a dry run lists what a sync would create and writes nothing", async () => {
    const { admin, leaves, branch: branchNet, id } = await setup();
    await scan(admin, leaves);
    await scan(admin, branchNet);
    const dry = await admin.post(`/api/netbox/${id}/dry-run`).send({});
    expect(dry.status, JSON.stringify(dry.body)).toBe(200);
    expect(dry.body.dryRun).toBe(true);
    expect(dry.body.status).toBe("ok");
    expect(netbox!.requests.every((item) => item.method === "GET")).toBe(true);
    const lines = dry.body.lines as { action: string; object: string; name: string }[];
    const created = (object: string) => lines.filter((line) => line.action === "create" && line.object === object).map((line) => line.name);
    expect(created("tag")).toEqual(["NerdPoll"]);
    expect(created("custom field")).toEqual(["nerdpoll_device_id"]);
    expect(created("site").sort()).toEqual(["Branch", "HQ"]);
    expect(created("manufacturer")).toEqual(["Arista Networks"]);
    expect(created("device").sort()).toEqual(["br-sw1.example.com", "leaf1.example.com", "leaf2.example.com"]);
    expect(created("interface")).toContain("leaf1.example.com Port-Channel2000");
    expect(created("VLAN").sort()).toEqual(["10 users", "20 voice"]);
    expect(created("cable").sort()).toEqual(["leaf1.example.com Ethernet47 – leaf2.example.com Ethernet47", "leaf1.example.com Ethernet48 – leaf2.example.com Ethernet48"]);
    expect(created("IP address").sort()).toEqual([
      "192.0.2.61/24 on leaf1.example.com Management1",
      "192.0.2.62/24 on leaf2.example.com Management1",
      "198.51.100.69/24 on br-sw1.example.com Management1",
    ]);
    expect(dry.body.message).toMatch(/^Would create \d+, change 0, and leave 0 as they are\.$/);
    // A dry run is not the last sync.
    expect(dry.body.connection.lastSyncAt).toBeNull();
    expect(netbox!.objects("dcim/devices")).toEqual([]);
  });

  it("creates devices, interfaces, addresses, cables from LLDP, and VLANs, each tagged, then changes nothing on the next sync", async () => {
    const { admin, leaves, branch: branchNet, id } = await setup();
    await scan(admin, leaves);
    await scan(admin, branchNet);
    const first = await admin.post(`/api/netbox/${id}/sync`).send({});
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.status, JSON.stringify(first.body.lines)).toBe("ok");
    // Setting a new device's primary IP, or a new port's LAG, is part of creating it: nothing is counted as changed.
    expect(first.body.counts).toMatchObject({ changed: 0, conflicts: 0, errors: 0, deleted: 0 });
    expect(first.body.message).toMatch(/^Created \d+, changed 0, 0 unchanged\.$/);
    expect(first.body.connection).toMatchObject({ lastSyncStatus: "ok", netboxVersion: "4.7.7" });
    expect(first.body.connection.lastSyncCounts.created).toBe(first.body.counts.created);

    // Sites from the device's site, else its network's site, else its network's name.
    const sites = netbox!.objects("dcim/sites");
    expect(sites.map((site) => site.name).sort()).toEqual(["Branch", "HQ"]);
    const hq = byName(sites, "HQ");
    const tag = netbox!.objects("extras/tags")[0]!;
    expect(tag).toMatchObject({ name: "NerdPoll", slug: "nerdpoll" });
    expect(netbox!.objects("extras/custom-fields")[0]).toMatchObject({ name: "nerdpoll_device_id", type: "integer", object_types: ["dcim.device"] });

    // Devices: name, site, role, device type, serial, the custom field, NerdPoll's tag.
    const devices = netbox!.objects("dcim/devices");
    expect(devices).toHaveLength(3);
    const leaf1 = byName(devices, "leaf1.example.com");
    const nerdpollId = test!.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE management_ip = '192.0.2.61'")!.id;
    expect(leaf1).toMatchObject({ site: hq.id, serial: "SN-LEAF-1", status: "active", custom_fields: { nerdpoll_device_id: nerdpollId }, tags: [tag.id] });
    const role = test!.ctx.db.get<{ role: string }>("SELECT role FROM devices WHERE id = ?", [nerdpollId])!.role || "Network device";
    expect(byName(netbox!.objects("dcim/device-roles"), role).id).toBe(leaf1.role);
    const type = netbox!.objects("dcim/device-types").find((item) => item.id === leaf1.device_type)!;
    expect(type).toMatchObject({ model: "DCS-7050SX3-48YC8", slug: slugify("Arista Networks-DCS-7050SX3-48YC8") });
    expect(netbox!.objects("dcim/manufacturers").find((item) => item.id === type.manufacturer)!.name).toBe("Arista Networks");

    // Interfaces: the port-channel is a LAG and its members point at it; the access port and the trunk carry their VLANs.
    const interfaces = netbox!.objects("dcim/interfaces").filter((item) => item.device === leaf1.id);
    expect(interfaces.every(tagged)).toBe(true);
    const lag = byName(interfaces, "Port-Channel2000");
    expect(lag.type).toBe("lag");
    expect(byName(interfaces, "Ethernet47").lag).toBe(lag.id);
    expect(byName(interfaces, "Ethernet48").lag).toBe(lag.id);
    const vlans = netbox!.objects("ipam/vlans");
    expect(vlans.map((vlan) => [vlan.vid, vlan.name, vlan.site])).toEqual([
      [10, "users", hq.id],
      [20, "voice", hq.id],
    ]);
    expect(byName(interfaces, "Ethernet1")).toMatchObject({ mode: "access", untagged_vlan: vlans[0]!.id });
    expect(byName(interfaces, "Ethernet2")).toMatchObject({ mode: "tagged", untagged_vlan: vlans[0]!.id, tagged_vlans: [vlans[0]!.id, vlans[1]!.id] });

    // The management address, on its interface, is the device's primary IP.
    const ip = netbox!.objects("ipam/ip-addresses").find((item) => item.address === "192.0.2.61/24")!;
    expect(ip).toMatchObject({ assigned_object_type: "dcim.interface", assigned_object_id: byName(interfaces, "Management1").id, status: "active", tags: [tag.id] });
    expect(leaf1.primary_ip4).toBe(ip.id);

    // Cables: one per bundled port from LLDP, none on the port-channel itself.
    const cables = netbox!.objects("dcim/cables");
    expect(cables).toHaveLength(2);
    const ends = cables.map((cable) => [...(cable.a_terminations as { object_id: number }[]), ...(cable.b_terminations as { object_id: number }[])].map((end) => end.object_id));
    const names = new Map(netbox!.objects("dcim/interfaces").map((item) => [item.id, `${byName(devices, devices.find((d) => d.id === item.device)!.name as string).name as string} ${item.name as string}`]));
    expect(ends.map((pair) => pair.map((end) => names.get(end)).sort()).sort()).toEqual([
      ["leaf1.example.com Ethernet47", "leaf2.example.com Ethernet47"],
      ["leaf1.example.com Ethernet48", "leaf2.example.com Ethernet48"],
    ]);
    expect(cables.every((cable) => cable.status === "connected" && tagged(cable))).toBe(true);

    // The second sync finds everything in place.
    netbox!.requests.length = 0;
    const second = await admin.post(`/api/netbox/${id}/sync`).send({});
    expect(second.body.counts).toMatchObject({ created: 0, changed: 0, conflicts: 0, errors: 0 });
    expect(second.body.lines, JSON.stringify(second.body.lines)).toEqual([]);
    expect(second.body.message).toMatch(/^Created 0, changed 0, \d+ unchanged\.$/);
    expect(netbox!.requests.filter((item) => item.method !== "GET")).toEqual([]);
    expect((await admin.post(`/api/netbox/${id}/dry-run`).send({})).body.message).toMatch(/^Would create 0, change 0, and leave \d+ as they are\.$/);

    // The audit log has the sync.
    expect(JSON.stringify((await admin.get("/api/audit?search=netbox.sync")).body)).toContain("netbox.sync");
  });

  it("keeps the fields it maps in step and leaves the rest alone", async () => {
    const { admin, leaves, id } = await setup();
    await scan(admin, leaves);
    await admin.post(`/api/netbox/${id}/sync`).send({});
    const leaf1 = byName(netbox!.objects("dcim/devices"), "leaf1.example.com");
    // Someone changes a field NerdPoll maps, and one it does not.
    Object.assign(leaf1, { serial: "CHANGED-IN-NETBOX", comments: "Rack 4, top of rack" });
    const dry = await admin.post(`/api/netbox/${id}/dry-run`).send({});
    expect(dry.body.lines).toEqual([{ action: "change", object: "device", name: "leaf1.example.com", detail: "serial" }]);
    expect(leaf1.serial).toBe("CHANGED-IN-NETBOX");
    await admin.post(`/api/netbox/${id}/sync`).send({});
    expect(byName(netbox!.objects("dcim/devices"), "leaf1.example.com")).toMatchObject({ serial: "SN-LEAF-1", comments: "Rack 4, top of rack" });
  });

  it("leaves alone what someone else made: a device or address in the way is a conflict, a site or manufacturer is used as it is", async () => {
    const { admin, leaves, id } = await setup();
    const site = netbox!.seed("dcim/sites", { name: "HQ", slug: "hq", status: "active", description: "Head office" });
    netbox!.seed("dcim/manufacturers", { name: "Arista Networks", slug: "arista-networks" });
    const role = netbox!.seed("dcim/device-roles", { name: "Other", slug: "other" });
    const type = netbox!.seed("dcim/device-types", { manufacturer: 2, model: "Other", slug: "other" });
    const theirs = netbox!.seed("dcim/devices", { name: "LEAF2.example.com", site: site.id, role: role.id, device_type: type.id, status: "planned", serial: "THEIRS" });
    const address = netbox!.seed("ipam/ip-addresses", { address: "192.0.2.61/24", assigned_object_type: null, assigned_object_id: null, status: "reserved" });
    await scan(admin, leaves);
    const sync = await admin.post(`/api/netbox/${id}/sync`).send({});
    expect(sync.body.status).toBe("ok");
    const conflicts = (sync.body.lines as { action: string; object: string; name: string; detail: string }[]).filter((line) => line.action === "conflict");
    expect(conflicts).toEqual([
      { action: "conflict", object: "device", name: "leaf2.example.com", detail: "NetBox already has a device named leaf2.example.com at HQ that NerdPoll did not create. Left alone." },
      {
        action: "conflict",
        object: "IP address",
        name: "192.0.2.61/24 on leaf1.example.com Management1",
        detail: "NetBox already has this address on another interface, or on none. Left alone.",
      },
    ]);
    expect(sync.body.message).toMatch(/2 conflicts left alone\.$/);
    // Theirs is untouched; ours uses their site and manufacturer without changing them.
    expect(theirs).toMatchObject({ name: "LEAF2.example.com", status: "planned", serial: "THEIRS", tags: [] });
    expect(address).toMatchObject({ assigned_object_id: null, status: "reserved", tags: [] });
    expect(site).toMatchObject({ description: "Head office", tags: [] });
    expect(netbox!.objects("dcim/sites")).toHaveLength(1);
    expect(netbox!.objects("dcim/manufacturers")).toHaveLength(1);
    const leaf1 = byName(netbox!.objects("dcim/devices"), "leaf1.example.com");
    expect(leaf1.site).toBe(site.id);
    // No primary IP: the management address is someone else's. No cable: leaf2 is not NerdPoll's.
    expect(leaf1.primary_ip4).toBeNull();
    expect(netbox!.objects("dcim/cables")).toEqual([]);
  });

  it("a write NetBox refuses is reported and the sync goes on", async () => {
    const { admin, leaves, id } = await setup();
    await scan(admin, leaves);
    await admin.post(`/api/netbox/${id}/sync`).send({});
    // A read-only token: reads work, every write is refused with 403.
    netbox!.setToken(TOKEN, "read");
    byName(netbox!.objects("dcim/devices"), "leaf1.example.com").serial = "CHANGED";
    byName(netbox!.objects("dcim/devices"), "leaf2.example.com").serial = "CHANGED";
    const sync = await admin.post(`/api/netbox/${id}/sync`).send({});
    expect(sync.body.status).toBe("partial");
    expect(sync.body.counts.errors).toBe(2);
    expect(sync.body.lines[0].detail).toMatch(/^Not changed: NetBox answered 403 to PATCH \/api\/dcim\/devices\/\d+\/: You do not have permission to perform this action\./);
    expect(sync.body.message).toMatch(/2 refused by NetBox\.$/);
    expect(sync.body.connection.lastSyncStatus).toBe("partial");

    // NetBox out of reach fails the sync, and says where.
    await netbox!.close();
    const down = await admin.post(`/api/netbox/${id}/sync`).send({});
    expect(down.body.status).toBe("failed");
    expect(down.body.message).toMatch(/^Could not reach NetBox at http:\/\/127\.0\.0\.1:\d+: ECONNREFUSED\.$/);
    expect(down.body.message).not.toContain(TOKEN);
    netbox = undefined;
  });

  it("deletes a device only when Remove after removed it and Delete removed devices is on", async () => {
    const { admin, leaves, branch: branchNet, id } = await setup();
    await scan(admin, leaves);
    await scan(admin, branchNet);
    await admin.post(`/api/netbox/${id}/sync`).send({});
    expect(netbox!.objects("dcim/devices")).toHaveLength(3);
    // leaf2 stops answering and Remove after takes it out; br-sw1 is deleted by an administrator.
    const leaf2 = test!.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE management_ip = '192.0.2.62'")!.id;
    const brsw = test!.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE management_ip = '198.51.100.69'")!.id;
    test!.ctx.db.run("UPDATE devices SET last_seen_at = '2020-01-01T00:00:00.000Z', status = 'unreachable' WHERE id = ?", [leaf2]);
    expect(test!.ctx.devices.age(leaves, 0, 30).removed).toEqual([leaf2]);
    expect((await admin.delete(`/api/devices/${brsw}`)).status).toBe(200);

    // Off by default: both are left in NetBox, each with its reason.
    const off = await admin.post(`/api/netbox/${id}/dry-run`).send({});
    expect(off.body.lines.filter((line: { action: string }) => line.action === "leave")).toEqual([
      { action: "leave", object: "device", name: "br-sw1.example.com", detail: "No longer in NerdPoll, but not removed by a network's Remove after. Left in NetBox." },
      { action: "leave", object: "device", name: "leaf2.example.com", detail: "Removed by its network's Remove after. Left in NetBox: Delete removed devices is off." },
    ]);

    // On: the dry run shows the delete, the sync makes it. br-sw1 stays: an administrator removed it, not Remove after.
    expect((await admin.put(`/api/netbox/${id}`).send({ name: "Lab NetBox", allowHttp: true, syncAfterScans: false, deleteRemoved: true })).status).toBe(200);
    const dry = await admin.post(`/api/netbox/${id}/dry-run`).send({});
    expect(dry.body.lines.filter((line: { action: string }) => line.action === "delete")).toEqual([
      { action: "delete", object: "device", name: "leaf2.example.com", detail: "Removed by its network's Remove after." },
    ]);
    expect(netbox!.objects("dcim/devices")).toHaveLength(3);
    const sync = await admin.post(`/api/netbox/${id}/sync`).send({});
    expect(sync.body.counts.deleted).toBe(1);
    expect(netbox!.objects("dcim/devices").map((device) => device.name).sort()).toEqual(["br-sw1.example.com", "leaf1.example.com"]);
    // NetBox removed the device's interfaces, their addresses, and its cables with it; nothing else NerdPoll made was deleted.
    expect(netbox!.objects("dcim/cables")).toEqual([]);
    expect(netbox!.objects("ipam/ip-addresses").map((ip) => ip.address).sort()).toEqual(["192.0.2.61/24", "198.51.100.69/24"]);
    expect(netbox!.objects("ipam/vlans")).toHaveLength(2);
  });

  it("syncs after a scan when asked, only the networks it takes, and leaves stale devices alone when the network asks", async () => {
    const made = await setup();
    const update = await made.admin
      .put(`/api/netbox/${made.id}`)
      .send({ name: "Lab NetBox", allowHttp: true, syncAfterScans: true, allNetworks: false, networkIds: [made.leaves] });
    expect(update.status, JSON.stringify(update.body)).toBe(200);
    expect(update.body.connection).toMatchObject({ allNetworks: false, networkIds: [made.leaves], syncAfterScans: true });
    await scan(made.admin, made.branch);
    expect(netbox!.requests).toEqual([]);
    await scan(made.admin, made.leaves);
    expect(netbox!.objects("dcim/devices").map((device) => device.name).sort()).toEqual(["leaf1.example.com", "leaf2.example.com"]);
    const after = (await made.admin.get("/api/netbox")).body.items[0];
    expect(after.lastSyncStatus).toBe("ok");

    // A stale device in a network that leaves stale devices out of outputs is left as NetBox has it.
    test!.ctx.db.run("UPDATE networks SET stale_after_days = 30, omit_stale = 1 WHERE id = ?", [made.leaves]);
    test!.ctx.db.run("UPDATE devices SET stale_since = '2026-01-01T00:00:00.000Z', serial = 'NEW-SERIAL' WHERE management_ip = '192.0.2.62'");
    const dry = await made.admin.post(`/api/netbox/${made.id}/dry-run`).send({});
    expect(dry.body.lines).toEqual([]);

    // A connection that is off does not sync, but a dry run still works.
    await made.admin.put(`/api/netbox/${made.id}`).send({ name: "Lab NetBox", allowHttp: true, enabled: false, allNetworks: false, networkIds: [made.leaves] });
    expect((await made.admin.post(`/api/netbox/${made.id}/sync`).send({})).status).toBe(409);
    expect((await made.admin.post(`/api/netbox/${made.id}/dry-run`).send({})).status).toBe(200);
  });
});

it("syncs the devices a controller manages too, and still none of a cloud's (#305)", async () => {
  const made = await setup();
  await scan(made.admin, made.leaves);
  test!.ctx.db.run("UPDATE devices SET polled_via = 'unifi' WHERE management_ip = '192.0.2.61'");
  test!.ctx.db.run("UPDATE devices SET polled_via = 'aws' WHERE management_ip = '192.0.2.62'");
  expect((await made.admin.post(`/api/netbox/${made.id}/sync`).send({})).status).toBeLessThan(300);
  await test!.ctx.netbox.idle();
  expect(netbox!.objects("dcim/devices").map((device) => device.name)).toEqual(["leaf1.example.com"]);
});

type Hooked = { path: string; body: { network: { id: number; name: string } | null; summary: string; events: { event: string; subject?: string; text: string }[] } };

/** A local webhook endpoint that answers 204 and keeps what it is sent. */
async function hookReceiver(): Promise<{ url: string; received: Hooked[] }> {
  const received: Hooked[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      received.push({ path: req.url ?? "", body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Hooked["body"] });
      res.writeHead(204).end();
    });
  });
  hooks.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
}

/** The NetBox samples of GET /api/metrics, as `name{labels}` to value. */
async function netboxSamples(admin: Admin): Promise<Map<string, number>> {
  const text = (await admin.get("/api/metrics")).text;
  return new Map(
    text
      .split("\n")
      .filter((line) => line.startsWith("nerdpoll_netbox_"))
      .map((line) => {
        const at = line.lastIndexOf(" ");
        return [line.slice(0, at), Number(line.slice(at + 1))] as const;
      }),
  );
}

describe("NetBox outputs: alerts (#119)", () => {
  it("raises netbox.failed for a sync that NetBox refuses or that cannot run, never for a dry run, and counts each sync in the metrics", async () => {
    const { admin, leaves, id } = await setup();
    const hook = await hookReceiver();
    for (const [name, events] of [
      ["NetBox alerts", ["netbox.failed"]],
      ["NerdGram alerts", ["sync.failed"]],
    ] as const) {
      const made = await admin.post("/api/webhooks").send({ name, url: `${hook.url}/${name.split(" ")[0]}`, format: "json", events, allowHttp: true });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
    }
    const told = async () => {
      await test!.ctx.webhooks.idle();
      expect(hook.received.filter((item) => item.path !== "/NetBox"), "the endpoint without netbox.failed").toEqual([]);
      return hook.received.splice(0).map((item) => item.body);
    };
    await scan(admin, leaves);
    // Before the first sync the connection has counts and no last sync.
    let samples = await netboxSamples(admin);
    expect(samples.get('nerdpoll_netbox_syncs_total{connection="Lab NetBox",result="ok"}')).toBe(0);
    expect(samples.has('nerdpoll_netbox_last_sync_success{connection="Lab NetBox"}')).toBe(false);

    // A sync that writes everything: counted, nothing raised.
    expect((await admin.post(`/api/netbox/${id}/sync`).send({})).body.status).toBe("ok");
    expect(await told()).toEqual([]);
    samples = await netboxSamples(admin);
    expect(samples.get('nerdpoll_netbox_syncs_total{connection="Lab NetBox",result="ok"}')).toBe(1);
    expect(samples.get('nerdpoll_netbox_last_sync_success{connection="Lab NetBox"}')).toBe(1);
    expect(samples.get('nerdpoll_netbox_last_sync_timestamp_seconds{connection="Lab NetBox"}')).toBeGreaterThan(1_700_000_000);

    // NetBox refuses the writes: partial, raised with the summary. A dry run first: neither raised nor counted.
    netbox!.setToken(TOKEN, "read");
    byName(netbox!.objects("dcim/devices"), "leaf1.example.com").serial = "CHANGED";
    expect((await admin.post(`/api/netbox/${id}/dry-run`).send({})).status).toBe(200);
    expect(await told()).toEqual([]);
    const partial = await admin.post(`/api/netbox/${id}/sync`).send({});
    expect(partial.body.status).toBe("partial");
    expect(await told()).toEqual([
      expect.objectContaining({
        network: null,
        summary: "1 NetBox sync failed",
        events: [expect.objectContaining({ event: "netbox.failed", subject: "Lab NetBox", text: `Lab NetBox: ${partial.body.message as string}` })],
      }),
    ]);

    // NetBox out of reach after a scan: failed, raised with the network the scan was of.
    expect((await admin.put(`/api/netbox/${id}`).send({ name: "Lab NetBox", allowHttp: true, syncAfterScans: true })).status).toBe(200);
    await netbox!.close();
    netbox = undefined;
    await scan(admin, leaves);
    const [down] = await told();
    expect(down).toEqual(
      expect.objectContaining({
        network: { id: leaves, name: "Leaves" },
        summary: "1 NetBox sync failed",
        events: [expect.objectContaining({ event: "netbox.failed", subject: "Lab NetBox", text: expect.stringMatching(/^Lab NetBox: Leaves: Could not reach NetBox at http:\/\/127\.0\.0\.1:\d+: ECONNREFUSED\.$/) })],
      }),
    );

    // A token that is gone stops every sync: Sync now says so, and so does the endpoint.
    test!.ctx.db.run("UPDATE netbox_connections SET token_enc = NULL WHERE id = ?", [id]);
    const tokenless = await admin.post(`/api/netbox/${id}/sync`).send({});
    expect(tokenless.status).toBe(400);
    expect((await told())[0]!.events[0]).toEqual(expect.objectContaining({ event: "netbox.failed", text: "Lab NetBox: This connection has no API token. Enter it in Edit." }));
    expect((await admin.get("/api/netbox")).body.items[0]).toMatchObject({ lastSyncStatus: "failed", lastSyncMessage: "This connection has no API token. Enter it in Edit." });

    samples = await netboxSamples(admin);
    expect(samples.get('nerdpoll_netbox_syncs_total{connection="Lab NetBox",result="ok"}')).toBe(1);
    expect(samples.get('nerdpoll_netbox_syncs_total{connection="Lab NetBox",result="partial"}')).toBe(1);
    expect(samples.get('nerdpoll_netbox_syncs_total{connection="Lab NetBox",result="failed"}')).toBe(2);
    expect(samples.get('nerdpoll_netbox_last_sync_success{connection="Lab NetBox"}')).toBe(0);
    for (const value of [TOKEN, "Authorization"]) expect(JSON.stringify([...samples])).not.toContain(value);

    // A deleted connection drops out of the metrics.
    expect((await admin.delete(`/api/netbox/${id}`)).status).toBe(200);
    expect([...(await netboxSamples(admin)).keys()]).toEqual([]);
  });
});

describe("NetBox outputs: the dashboard", () => {
  it("shows each connection's last sync, without its address or token", async () => {
    const { admin, leaves, id } = await setup();
    await scan(admin, leaves);
    await admin.post(`/api/netbox/${id}/sync`).send({});
    const { agent: viewer } = await userAgent(test!, admin);
    const dashboard = await viewer.get("/api/dashboard");
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.netbox).toEqual([{ id, name: "Lab NetBox", enabled: true, lastSyncAt: expect.any(String), lastSyncStatus: "ok" }]);
    const text = JSON.stringify(dashboard.body);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("127.0.0.1");
  });
});

describe("Device ids", () => {
  it("are never used twice, so an app that keeps one cannot take one device for another", async () => {
    const { admin, leaves } = await setup();
    await scan(admin, leaves);
    const newest = test!.ctx.db.get<{ id: number }>("SELECT MAX(id) AS id FROM devices")!.id;
    expect((await admin.delete(`/api/devices/${newest}`)).status).toBe(200);
    await scan(admin, leaves);
    const again = test!.ctx.db.get<{ id: number }>("SELECT MAX(id) AS id FROM devices")!.id;
    expect(again).toBeGreaterThan(newest);
  });
});
