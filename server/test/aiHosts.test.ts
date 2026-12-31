// AI identification of hosts that discovery finds and cannot poll (#238), and
// the places that show what a person accepted: the topology, NerdGram's
// diagrams, and the device page. The provider is fakeAi.ts on 127.0.0.1.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { httpAiFactory } from "../src/ai/http.js";
import { tableTcpProbe } from "../src/discovery/tcp.js";
import { careful, FakeAi } from "./fakeAi.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type FakeAgent, type TestApp } from "./helpers.js";

type Agent = Awaited<ReturnType<typeof adminAgent>>;
type Body = Record<string, any>;

const COMMUNITY = "placeholder-community";
const SWITCH = "192.0.2.31";
const ROUTER = "192.0.2.30";
/** Reported by the switch over CDP, with its platform. */
const NAS = "192.0.2.120";
/** On the switch's access ports: one with a maker's MAC address, one with a made-up one. */
const PRINTER = "192.0.2.131";
const PHONE = "192.0.2.132";
/** Answers TCP and nothing else. */
const LOCKED = "192.0.2.140";

const agents = (): Record<string, FakeAgent> => ({
  [SWITCH]: syntheticDevice({
    sysName: "edge-sw31.example.com",
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
    sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
    community: COMMUNITY,
    interfaces: [
      { ifIndex: 1, name: "Ethernet1" },
      { ifIndex: 2, name: "Ethernet2" },
      { ifIndex: 3, name: "Ethernet3", alias: "Copier, asset 0012345, 192.0.2.131" },
      { ifIndex: 4, name: "Ethernet4" },
      { ifIndex: 100, name: "Vlan100", ip: SWITCH, mac: "00:00:5e:00:53:31" },
    ],
    // The router says an address NerdPoll does not know it by; its name is enough to know it.
    lldp: [{ localPort: 1, remoteName: "rtr30.example.com", remotePort: "GigabitEthernet0/0/0", remoteIp: "192.0.2.250" }],
    cdp: [{ ifIndex: 2, remoteName: "files.example.com", remotePort: "eth0", remoteIp: NAS, platform: "Synology DS923+" }],
    vlans: {
      list: [{ id: 10, name: "Synology backups" }, { id: 20, name: "VOICE" }],
      ports: [{ ifIndex: 1, trunk: [10, 20] }, { ifIndex: 3, access: 10 }, { ifIndex: 4, access: 20 }],
    },
    fdb: {
      mib: "qbridge",
      entries: [
        { ifIndex: 3, mac: "00:00:5e:00:53:01", vlan: 10 },
        { ifIndex: 4, mac: "02:00:00:aa:00:02", vlan: 20 },
      ],
    },
  }),
  [ROUTER]: syntheticDevice({
    sysName: "rtr30.example.com",
    sysObjectId: "1.3.6.1.4.1.9.1.1",
    sysDescr: "Cisco IOS Software, ISR4000 Software, Version 17.6.5",
    community: COMMUNITY,
    interfaces: [{ ifIndex: 1, name: "GigabitEthernet0/0/0", ip: ROUTER }],
    arp: [
      { ifIndex: 1, ip: PRINTER, mac: "00:00:5e:00:53:01" },
      { ifIndex: 1, ip: PHONE, mac: "02:00:00:aa:00:02" },
    ],
  }),
});

describe("hosts that discovery finds", () => {
  const fake = new FakeAi({});
  const tcp: Record<string, Record<number, "open" | "refused">> = { [LOCKED]: { 22: "open", 443: "refused" } };
  let at: Awaited<ReturnType<FakeAi["listen"]>>;
  let test: TestApp;
  let admin: Agent;
  let viewer: Agent;
  let networkId: number;

  const scan = async () => {
    const started = await admin.post(`/api/networks/${networkId}/scan`).send();
    expect(started.status, started.text).toBe(202);
    await test.ctx.discovery.idle();
    await test.ctx.ai.idle();
    const run = (await admin.get(`/api/scans/${started.body.run.id}`)).body;
    expect(run.run.status, run.log).toBe("completed");
  };
  const save = async (body: Body) => expect((await admin.put("/api/ai/settings").send(body)).status).toBe(200);
  const hosts = async (query = ""): Promise<Body> => {
    const response = await viewer.get(`/api/ai/hosts${query}`);
    expect(response.status, response.text).toBe(200);
    return response.body;
  };
  const host = async (address: string): Promise<Body> => (await hosts()).items.find((item: Body) => item.address === address);
  const texts = async (address: string): Promise<string[]> => (await host(address)).clues.map((clue: Body) => clue.text);
  const identify = async (body: Body, status = 202): Promise<Body> => {
    const response = await admin.post("/api/ai/identify").send(body);
    expect(response.status, response.text).toBe(status);
    await test.ctx.ai.idle();
    return response.body;
  };
  const accept = async (address: string, body: Body = {}) => {
    const response = await admin.put(`/api/ai/identities/${(await host(address)).identity.id}`).send({ decision: "accept", ...body });
    expect(response.status, response.text).toBe(200);
  };
  const topology = async (query = ""): Promise<Body> => (await viewer.get(`/api/networks/${networkId}/topology${query}`)).body;
  const deviceId = (address: string) => test.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE management_ip = ?", [address])!.id;

  beforeAll(async () => {
    at = await fake.listen();
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents()), tcpProbe: tableTcpProbe(tcp), aiApi: httpAiFactory({ hosts: at.hosts, sleep: async () => undefined }) });
    admin = await adminAgent(test);
    ({ agent: viewer } = await userAgent(test, admin));
    const snmp = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id;
    const targets = [ROUTER, SWITCH, LOCKED].join("\n");
    networkId = (await admin.post("/api/networks").send({ name: "Edge", targets, snmpCredentialIds: [snmp], snmpTimeoutMs: 250, collectEndpoints: true, crawlNeighbors: false })).body.network.id;
    await save({ provider: "ollama", url: at.url, model: "qwen4:35b-a3b", enabled: true });
    await scan();
  }, 60_000);
  afterAll(async () => {
    await test.close();
    await at.close();
  });
  beforeEach(() => {
    fake.requests.length = 0;
    fake.answer = careful;
  });
  afterEach(() => test.ctx.ai.idle());

  it("lists neighbors, hosts on switch ports, and addresses that only answer TCP, with where each connects", async () => {
    const sw = deviceId(SWITCH);
    const { items, counts, toAsk } = await hosts();
    expect(items.map((item: Body) => [item.address, item.foundBy, item.connectedTo && [item.connectedTo.deviceId, item.connectedTo.device, item.connectedTo.interface, item.connectedTo.vlan], item.thin, item.ports])).toEqual([
      [NAS, ["neighbor"], [sw, "edge-sw31.example.com", "Ethernet2", null], false, 0],
      [PRINTER, ["port"], [sw, "edge-sw31.example.com", "Ethernet3", 10], false, 0],
      [PHONE, ["port"], [sw, "edge-sw31.example.com", "Ethernet4", 20], true, 0],
      [LOCKED, ["tcp"], null, true, 0],
    ]);
    // The router is polled: the other address its neighbor gives is no unknown host.
    expect(JSON.stringify(items)).not.toContain("192.0.2.250");
    expect(counts.new).toBe(4);
    expect(toAsk).toEqual({ first: 2, again: 2 });
    for (const [how, addresses] of [["neighbor", [NAS]], ["port", [PRINTER, PHONE]], ["tcp", [LOCKED]], ["crypto", []]] as const) {
      const found = await hosts(`?foundBy=${how}`);
      expect(found.items.map((item: Body) => item.address), how).toEqual(addresses);
      expect(found.counts.new, how).toBe(addresses.length);
    }
    expect((await hosts("?q=ethernet3")).items.map((item: Body) => item.address)).toEqual([PRINTER]);
    expect((await viewer.get("/api/ai/hosts?foundBy=ping")).status).toBe(400);
  });

  it("gives what discovery knows as clues, and VLAN names and port descriptions only when chosen", async () => {
    expect((await texts(NAS)).join("\n")).toContain("Synology DS923+");
    expect(await texts(PRINTER)).toEqual(["Its MAC address starts with 00:00:5e, the part that names the maker"]);
    expect(await texts(PHONE)).toEqual(["Its MAC address was made up by software, as phones and virtual machines do"]);
    expect(await texts(LOCKED)).toEqual(["Of its management ports, TCP 22 open, TCP 443 refused. It takes no SNMP or SSH sign-in NerdPoll has"]);

    await save({ includeLabels: true });
    expect(await texts(PRINTER)).toEqual([
      "The switch port it is on is described as: Copier, asset <number>, <address>",
      "Its VLAN is named: Synology backups",
      "Its MAC address starts with 00:00:5e, the part that names the maker",
    ]);
    // A VLAN named VOICE is something to go by.
    expect((await host(PHONE)).thin).toBe(false);
    await save({ includeLabels: false });
    expect((await admin.get("/api/audit?search=ai.settings")).body.items[0].detail).toContain("VLAN names and port descriptions are not sent");
  });

  it("asks about the most telling first, leaves out what nothing could name, and takes one of those by itself", async () => {
    await save({ maxHosts: 1 });
    expect(await identify({ networkId, foundBy: "tcp" }, 409)).toMatchObject({ code: "conflict" });
    await identify({ hosts: [{ networkId, address: LOCKED }], foundBy: "tcp" }, 400);
    expect(await identify({ networkId })).toMatchObject({ left: 1, run: { hosts: 1 } });
    expect((await host(NAS)).identity).toMatchObject({ status: "suggested", name: "Synology DiskStation" });
    await save({ maxHosts: 50 });
    expect(await identify({ networkId })).toMatchObject({ left: 0, run: { hosts: 1 } });
    expect((await hosts()).toAsk).toEqual({ first: 0, again: 2 });
    await identify({ hosts: [{ networkId, address: LOCKED }] });
    expect((await host(LOCKED)).identity.status).toBe("unknown");
    expect(JSON.stringify(fake.questions())).not.toContain("192.0.2.");
  });

  it("names nothing anywhere until a person accepts it", async () => {
    expect(JSON.stringify(await topology())).not.toContain("identified");
    expect((await viewer.get(`/api/devices/${deviceId(SWITCH)}`)).body.neighbors.map((item: Body) => item.identified)).toEqual([null, null]);
  });

  it("names an accepted neighbor and draws an accepted host on its switch port, apart from what NerdPoll read", async () => {
    const before = await topology();
    await accept(NAS);
    await accept(PRINTER, { vendor: "Example Print", product: "MFP 9", type: "printer" });
    const after = await topology();
    const sw = deviceId(SWITCH);
    const links = after.links.filter((link: Body) => link.b.external?.identified);
    expect(links).toEqual([
      expect.objectContaining({
        kind: before.links.find((link: Body) => link.b.external)!.kind,
        b: expect.objectContaining({ external: expect.objectContaining({ address: NAS, platform: "Synology DS923+", identified: { name: "Synology DiskStation", type: "storage", role: "server", vendor: "Synology", product: "DiskStation", operatingSystem: "DSM", source: "ai", by: "identified by AI" } }) }),
      }),
      {
        kind: "port", inferred: true, label: "", members: [], blocked: [], a: { deviceId: sw, interface: "Ethernet3" },
        b: { deviceId: null, interface: "", external: { name: "", platform: "", role: "", address: PRINTER, deviceId: null, identified: { name: "Example Print MFP 9", type: "printer", role: "endpoint", vendor: "Example Print", product: "MFP 9", operatingSystem: "", source: "person", by: "named by admin" } } },
      },
    ]);
    // Devices and every other link are as they were.
    expect(after.devices).toEqual(before.devices);
    expect(after.links).toHaveLength(before.links.length + 1);
    expect((await viewer.get(`/api/topology?networkIds=${networkId}`)).body.links).toEqual(after.links);

    const device = (await viewer.get(`/api/devices/${sw}`)).body;
    expect(device.neighbors.map((item: Body) => [item.remoteIp, item.identified?.name ?? null])).toEqual(expect.arrayContaining([[NAS, "Synology DiskStation"], ["192.0.2.250", null]]));
    const endpoints = (await viewer.get(`/api/devices/${sw}/endpoints`)).body.items;
    expect(endpoints.map((item: Body) => [item.interface, item.identified?.name ?? null])).toEqual([["Ethernet3", "Example Print MFP 9"], ["Ethernet4", null]]);
  });

  it("writes them into NerdGram's document with what named them and no user's name, on the port they are on", async () => {
    const connection = await admin.post("/api/nerdgram").send({ name: "Main", baseUrl: "https://nerdgram.example.com", token: "ngp_placeholder_token_for_hosts", autoSync: false });
    expect(connection.status, connection.text).toBe(201);
    const document = async (): Promise<Body> => (await admin.get(`/api/nerdgram/${connection.body.consumer.id}/preview?networkId=${networkId}`)).body;
    const json = await document();
    expect(json.devices.find((item: Body) => item.name === "files")).toMatchObject({ platform: "Synology DS923+, Synology DiskStation (identified by AI)", role: "server", managementIp: NAS });
    expect(json.devices.find((item: Body) => item.name === PRINTER)).toEqual({ name: PRINTER, platform: "Example Print MFP 9 (named by hand)", role: "endpoint" });
    expect(json.links).toContainEqual(expect.objectContaining({ a: { device: "edge-sw31", interface: "Ethernet3" }, b: { device: PRINTER, interface: "host" } }));
    expect(json.interfaces).toContainEqual(expect.objectContaining({ device: "edge-sw31", name: "Ethernet3" }));
    await save({ drawAccepted: false });
    const without = await document();
    expect(JSON.stringify(without)).not.toMatch(/identified by AI|named by hand/);
    expect(without.devices).toHaveLength(json.devices.length - 1);
    await save({ drawAccepted: true });
  });

  it("keeps identified hosts out of the drawings when told to, and in them when AI is turned off", async () => {
    await save({ drawAccepted: false });
    expect(JSON.stringify(await topology())).not.toContain("identified");
    const neighbors = async () => (await viewer.get(`/api/devices/${deviceId(SWITCH)}`)).body.neighbors.filter((item: Body) => item.identified).length;
    expect(await neighbors()).toBe(1);
    await save({ drawAccepted: true, enabled: false });
    expect(await neighbors()).toBe(1);
    expect(JSON.stringify(await topology())).toContain("Synology DiskStation");
    await save({ enabled: true });
    expect(JSON.stringify(await topology())).toContain("Synology DiskStation");
  });

  it("asks after a discovery scan only when chosen, about what discovery found", async () => {
    for (const address of [NAS, PRINTER]) await admin.delete(`/api/ai/identities/${(await host(address)).identity.id}`).send();
    await save({ afterScans: true });
    await scan();
    expect(fake.questions()).toEqual([]);
    await save({ afterScans: false, afterDiscovery: true });
    expect((await viewer.get("/api/ai")).body).toMatchObject({ afterScans: false, afterDiscovery: true });
    await scan();
    expect(fake.questions()).toHaveLength(2);
    expect((await viewer.get("/api/ai/runs")).body.items[0]).toMatchObject({ status: "completed", requestedBy: "discovery scan", hosts: 2 });
    await scan();
    expect(fake.questions()).toHaveLength(2);
    await save({ afterDiscovery: false });
  }, 30_000);

  it("forgets an address that no longer answers, and keeps when it was first seen while it does", async () => {
    const row = () => test.ctx.db.get<Body>("SELECT * FROM answering_hosts WHERE network_id = ?", [networkId]);
    const first = row()!;
    tcp[LOCKED] = { 22: "open" };
    await scan();
    expect(row()).toMatchObject({ address: LOCKED, answer: "22 open", first_seen_at: first.first_seen_at });
    delete tcp[LOCKED];
    await scan();
    expect(row()).toBeUndefined();
    expect((await hosts("?foundBy=tcp")).total).toBe(0);
    expect((await viewer.get(`/api/ai/preview?networkId=${networkId}&address=${LOCKED}`)).status).toBe(404);
  }, 30_000);
});
