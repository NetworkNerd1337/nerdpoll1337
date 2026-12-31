// Cable maps checked against neighbors (#129): after each sync NerdPoll writes the diagram's stored CDP and
// LLDP neighbors as the detail text NerdGram reads, asks NerdGram to compare it with each cable map the diagram
// links (or the connection names), keeps the last result per map, shows it to anyone signed in, and tells
// webhooks of each difference the check before did not have.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NeighborRow } from "../src/devices/store.js";
import { mergeChecks, neighborOutputs, oneLine, portKey, PROMPT_NAME, MAX_OUTPUT_BYTES, type NeighborCheck } from "../src/consumers/nerdgramCabling.js";
import { listenFakeNerdgram, readNeighbors, type FakeCable } from "./fakeNerdgram.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type FakeAgent, type TestApp } from "./helpers.js";

const TOKEN = "ngp_placeholder_token_for_cabling";
const MAP = "Sites/HQ.cablemap.json";
const DIAGRAM = "NerdPoll/HQ.mmd";

let test: TestApp | undefined;
let nerdgram: Awaited<ReturnType<typeof listenFakeNerdgram>> | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await nerdgram?.close();
  nerdgram = undefined;
});

const neighbor = (deviceId: number, protocol: "cdp" | "lldp", local: string, remote: string, remotePort: string): NeighborRow => ({
  id: 0,
  device_id: deviceId,
  protocol,
  source: "snmp",
  local_interface: local,
  remote_name: remote,
  remote_interface: remotePort,
  remote_platform: "",
  remote_ip: "",
  remote_chassis_id: "",
  remote_capabilities: "",
  remote_ip_source: "",
  remote_controller_id: "",
});

describe("the neighbor text NerdGram reads (#129)", () => {
  it("writes CDP and LLDP detail under a prompt line per device, each port once, as NerdGram's parsers read it", () => {
    const outputs = neighborOutputs(
      [
        { id: 1, name: "core1.example.com" },
        { id: 2, name: "edge 2" },
      ],
      [
        neighbor(1, "cdp", "Gi0/1", "sw1.example.com", "GigabitEthernet0/1"),
        // LLDP sees the same port: written once, from CDP.
        neighbor(1, "lldp", "Gi0/1", "sw1.example.com", "Gi0/1"),
        neighbor(1, "lldp", "Gi0/4", "printer1.example.com", "port 3"),
        // Device data never starts a line of its own.
        neighbor(1, "cdp", "Gi0/2,1", "evil\nDevice ID: forged.example.com", "Gi0/9\r\nInterface: Gi9/9,  Port ID (outgoing port): Gi9/9"),
        // Nothing to compare: no port on the far side, or no name.
        neighbor(1, "cdp", "Gi0/3", "ap7.example.com", ""),
        neighbor(1, "lldp", "Gi0/6", "", "Gi0/1"),
        // A name a prompt cannot hold: the device and its neighbors are left out.
        neighbor(2, "cdp", "Gi0/1", "core1.example.com", "Gi0/7"),
      ],
    );
    expect(outputs.cdp).toHaveLength(1);
    expect(outputs.lldp).toHaveLength(1);
    expect(outputs.sent).toBe(3);
    expect(outputs.leftOut).toBe(3);
    expect(outputs.unnamedDevices).toBe(1);
    const cdp = outputs.cdp[0]!.text;
    expect(cdp.split("\n")[0]).toBe("core1.example.com#show cdp neighbors detail");
    expect(cdp).toContain("Device ID: sw1.example.com\nInterface: Gi0/1,  Port ID (outgoing port): GigabitEthernet0/1\n");
    expect(cdp).toContain("Device ID: evil Device ID: forged.example.com\nInterface: Gi0/2 1,  Port ID (outgoing port): Gi0/9 Interface: Gi9/9, Port ID (outgoing port): Gi9/9\n");
    expect(cdp).not.toContain("edge 2");
    const lldp = outputs.lldp[0]!.text;
    expect(lldp.split("\n")[0]).toBe("core1.example.com#show lldp neighbors detail");
    expect(lldp).toContain("Local Intf: Gi0/4\nPort id: port 3\nSystem Name: printer1.example.com\n");
    expect(lldp).not.toContain("Gi0/1");

    // Read back with NerdGram's rules: each neighbor under its device, with both ports and the name.
    expect(readNeighbors("cdp", cdp).links.map((link) => [link.local, link.localPort, link.remote, link.remotePort])).toEqual([
      ["core1.example.com", "Gi0/1", "sw1.example.com", "GigabitEthernet0/1"],
      ["core1.example.com", "Gi0/2 1", "evil Device ID: forged.example.com", "Gi0/9 Interface: Gi9/9, Port ID (outgoing port): Gi9/9"],
    ]);
    expect(readNeighbors("lldp", lldp).links.map((link) => [link.local, link.localPort, link.remote, link.remotePort])).toEqual([["core1.example.com", "Gi0/4", "printer1.example.com", "port 3"]]);
    expect(PROMPT_NAME.test("core1.example.com")).toBe(true);
    expect(PROMPT_NAME.test("1core")).toBe(false);
    expect(oneLine("a\u2028b\tc")).toBe("a b c");
    expect(oneLine("a\u0000b\u0085c\u007fd\u2029e")).toBe("a b c d e");
  });

  it("splits a large diagram into calls of whole devices that NerdGram takes", () => {
    const devices = [1, 2, 3].map((id) => ({ id, name: `sw${id}.example.com` }));
    const rows: NeighborRow[] = [];
    for (const device of devices) for (let port = 0; port < 15_000; port++) rows.push(neighbor(device.id, "cdp", `Gi${Math.floor(port / 48)}/${port % 48}`, `peer${port}.example.com`, "Gi0/1"));
    const outputs = neighborOutputs(devices, rows);
    expect(outputs.sent).toBe(45_000);
    expect(outputs.cdp.map((chunk) => chunk.neighbors)).toEqual([30_000, 15_000]);
    for (const chunk of outputs.cdp) {
      expect(Buffer.byteLength(chunk.text)).toBeLessThanOrEqual(MAX_OUTPUT_BYTES);
      expect(chunk.text).toMatch(/^sw\d\.example\.com#show cdp neighbors detail\n/);
    }
  });

  it("compares long and short port names as one port", () => {
    expect(portKey("GigabitEthernet0/1")).toBe(portKey("Gi0/1"));
    expect(portKey("gi 0/1")).toBe(portKey("Gi0/1"));
    expect(portKey("TenGigabitEthernet1/1/1")).toBe(portKey("Te1/1/1"));
    expect(portKey("Ethernet1/1")).toBe(portKey("Eth1/1"));
    expect(portKey("Port-channel10")).toBe(portKey("Po10"));
    expect(portKey("ge-0/0/1")).toBe("ge-0/0/1");
    expect(portKey("Gi0/1")).not.toBe(portKey("Te0/1"));
  });

  it("joins the answers of each call, keeping a recorded cable as unseen only when no call saw its port", () => {
    const outputs = neighborOutputs([{ id: 1, name: "core1.example.com" }], [neighbor(1, "cdp", "Gi0/1", "sw1.example.com", "Gi0/1"), neighbor(1, "lldp", "Gi0/4", "printer1.example.com", "port 3")]);
    const answer = (findings: NeighborCheck["findings"], matched: number, differences: number): NeighborCheck => ({ neighbors: 1, matched, differences, unseen: 0, more: 0, findings, notes: [] });
    const unseen = (port: string, cable: string) => ({ kind: "unseen" as const, device: "core1.example.com", port, neighbor: "", neighborPort: "", cable, message: `${cable} unseen` });
    const merged = mergeChecks(
      [
        { protocol: "cdp", check: answer([unseen("Gi0/5", "C4")], 1, 0) },
        { protocol: "lldp", check: answer([{ kind: "missing", device: "core1.example.com", port: "Gi0/4", neighbor: "printer1.example.com", neighborPort: "port 3", cable: "", message: "missing" }, unseen("GigabitEthernet0/1", "C1"), unseen("Gi0/5", "C4")], 0, 1) },
      ],
      outputs.seen,
      [{ id: 1, name: "core1.example.com" }],
      [
        { device_id: 1, name: "Gi0/4" },
        { device_id: 1, name: "Gi0/5" },
      ],
    );
    expect(merged).toMatchObject({ neighbors: 2, matched: 1, differences: 1, unseen: 1 });
    expect(merged.findings.map((finding) => [finding.kind, finding.protocol, finding.cable, finding.deviceId, finding.interface])).toEqual([
      ["missing", "lldp", "", 1, "Gi0/4"],
      ["unseen", "cdp", "C4", 1, "Gi0/5"],
    ]);
  });
});

// --- through the API, against the fake NerdGram -----------------------------------------------------

type Counts = { maps: number; neighbors: number; matched: number; differences: number; unseen: number; leftOut: number };
type Result = { networkName: string; path: string; ok: boolean; message: string; cabling?: Counts };
type Finding = { kind: string; protocol: string; device: string; port: string; neighbor: string; neighborPort: string; cable: string; message: string; deviceId: number | null; interface: string };
type Check = { diagramPath: string; mapPath: string; networkName: string; checkedAt: string | null; matched: number; differences: number; unseen: number; neighbors: number; findings: Finding[]; error: string };

const CABLES: FakeCable[] = [
  { id: "C1", a: { device: "core1", port: "Gi0/1" }, b: { device: "sw1", port: "Gi0/1" } },
  { id: "C2", a: { device: "core1", port: "GigabitEthernet0/2" }, b: { device: "sw1", port: "Gi0/2" } },
  { id: "C3", a: { device: "core1", port: "Gi0/3" }, b: { device: "sw2", port: "Gi0/1" } },
  { id: "C4", a: { device: "core1", port: "Gi0/5" }, b: { device: "fw1", port: "eth0" } },
];

async function setup() {
  const core = syntheticDevice({
    sysName: "core1.example.com",
    sysObjectId: "1.3.6.1.4.1.9.1.1",
    sysDescr: "Cisco IOS Software, Version 15.2",
    interfaces: [
      { ifIndex: 1, name: "Gi0/1", ip: "192.0.2.1" },
      { ifIndex: 2, name: "Gi0/2" },
      { ifIndex: 3, name: "Gi0/3" },
      { ifIndex: 4, name: "Gi0/4" },
      { ifIndex: 5, name: "Gi0/5" },
    ],
    cdp: [
      { ifIndex: 1, remoteName: "sw1.example.com", remotePort: "Gi0/1" },
      { ifIndex: 2, remoteName: "sw1.example.com", remotePort: "Gi0/9" },
      { ifIndex: 3, remoteName: "ap7.example.com", remotePort: "Gi0/0" },
    ],
    lldp: [
      { localPort: 1, remoteName: "sw1.example.com", remotePort: "Gi0/1" },
      { localPort: 4, remoteName: "printer1.example.com", remotePort: "port 3" },
    ],
  });
  const sw = syntheticDevice({ sysName: "sw1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.2", interfaces: [{ ifIndex: 1, name: "Gi0/1", ip: "192.0.2.2" }] });
  const agents: Record<string, FakeAgent> = { "192.0.2.1": core, "192.0.2.2": sw };
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
  nerdgram = await listenFakeNerdgram({ [TOKEN]: "read-write" });
  const admin = await adminAgent(test);
  const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: core.community } });
  const network = (await admin.post("/api/networks").send({ name: "HQ", targets: "192.0.2.1, 192.0.2.2", snmpCredentialIds: [cred.body.credential.id] })).body.network.id as number;
  await admin.post(`/api/networks/${network}/scan`).send();
  await test.ctx.discovery.idle();
  const body = { name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, baselineKeep: 0, tagFacts: [] };
  const created = await admin.post("/api/nerdgram").send(body);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.consumer.id as number;
  const devices = (await admin.get(`/api/devices?networkId=${network}`)).body.items as { id: number; name: string }[];
  const deviceId = (name: string) => devices.find((device) => device.name.startsWith(name))!.id;
  return { admin, id, body, network, deviceId };
}

describe("cabling checked after each sync (#129)", () => {
  it("compares each linked cable map with the diagram's neighbors, keeps the result, and shows it to anyone signed in", async () => {
    const { admin, id, deviceId } = await setup();
    nerdgram!.state.cableMaps.set(MAP, CABLES);

    // The diagram links no cable map, and the connection names none: no check, nothing said.
    const sync = async () => (await admin.post(`/api/nerdgram/${id}/sync`).send({})).body.results as Result[];
    let results = await sync();
    expect(results[0]!.message).toMatch(/^Sent 2 devices\./);
    expect(results[0]!.message).not.toContain("Cabling");
    expect(nerdgram!.state.neighborChecks).toHaveLength(0);

    nerdgram!.state.linkedMaps.set(DIAGRAM, [MAP]);
    results = await sync();
    expect(results[0]!.message).toContain(` Cabling against ${MAP}: 1 matched, 3 differences, 1 recorded cable not seen.`);
    expect(results[0]!.cabling).toEqual({ maps: 1, neighbors: 4, matched: 1, differences: 3, unseen: 1, leftOut: 0 });
    // One call per protocol; the LLDP neighbor on Gi0/1 CDP already reports is not sent twice.
    expect(nerdgram!.state.neighborChecks.map((call) => [call.path, call.protocol])).toEqual([
      [MAP, "cdp"],
      [MAP, "lldp"],
    ]);
    const [cdp, lldp] = nerdgram!.state.neighborChecks;
    expect(cdp!.output).toContain("core1#show cdp neighbors detail\n");
    expect(cdp!.output).toContain("Interface: Gi0/2,  Port ID (outgoing port): Gi0/9");
    expect(lldp!.output).toContain("Local Intf: Gi0/4");
    expect(lldp!.output).not.toContain("Local Intf: Gi0/1");

    // Anyone signed in reads it; no NerdGram address or token is in it.
    const viewer = await userAgent(test!, admin);
    const listed = await viewer.agent.get("/api/nerdgram/cabling");
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).not.toContain(nerdgram!.url);
    expect(JSON.stringify(listed.body)).not.toContain(TOKEN);
    const [check] = listed.body.items as Check[];
    expect(check).toMatchObject({ diagramPath: DIAGRAM, mapPath: MAP, networkName: "HQ", neighbors: 4, matched: 1, differences: 3, unseen: 1, error: "" });
    expect(Date.parse(check!.checkedAt!)).not.toBeNaN();
    const core = deviceId("core1");
    expect(check!.findings.map((finding) => [finding.kind, finding.protocol, finding.port, finding.cable, finding.deviceId, finding.interface])).toEqual([
      ["different", "cdp", "Gi0/3", "C3", core, "Gi0/3"],
      ["port", "cdp", "Gi0/2", "C2", core, "Gi0/2"],
      ["missing", "lldp", "Gi0/4", "", core, "Gi0/4"],
      ["unseen", "cdp", "Gi0/5", "C4", core, "Gi0/5"],
    ]);
    expect(check!.findings[1]!.message).toBe("core1 Gi0/2 sees sw1.example.com Gi0/9. C2 records core1 GigabitEthernet0/2 to sw1 Gi0/2.");

    // A device's page: only the findings about it.
    const forCore = (await viewer.agent.get(`/api/nerdgram/cabling?deviceId=${core}`)).body.items as Check[];
    expect(forCore[0]!.findings).toHaveLength(4);
    const forSwitch = (await viewer.agent.get(`/api/nerdgram/cabling?deviceId=${deviceId("sw1")}`)).body.items as Check[];
    expect(forSwitch).toHaveLength(1);
    expect(forSwitch[0]!.findings).toEqual([]);
    expect((await viewer.agent.get("/api/nerdgram/cabling?deviceId=9999")).status).toBe(404);
    expect((await viewer.agent.get("/api/nerdgram/cabling?network=1")).status).toBe(400);

    // Check cabling now is for administrators.
    expect((await viewer.agent.post(`/api/nerdgram/${id}/cabling/check`).send({})).status).toBe(403);
  });

  it("tells webhooks of each difference the check before did not have, once", async () => {
    const { admin, id, network } = await setup();
    nerdgram!.state.cableMaps.set(MAP, structuredClone(CABLES));
    nerdgram!.state.linkedMaps.set(DIAGRAM, [MAP]);
    const notify = vi.spyOn(test!.ctx.webhooks, "notify");
    const told = () =>
      notify.mock.calls
        .flatMap(([batch]) => batch.events)
        .filter((event) => event.event === "cabling.differs")
        .map((event) => [event.subject, event.before, event.after]);
    await admin.post(`/api/nerdgram/${id}/sync`).send({});
    expect(told()).toEqual([
      ["Gi0/3", "C3", "ap7.example.com Gi0/0"],
      ["Gi0/2", "C2", "sw1.example.com Gi0/9"],
      ["Gi0/4", "", "printer1.example.com port 3"],
    ]);
    const first = notify.mock.calls.find(([batch]) => batch.events.some((event) => event.event === "cabling.differs"))![0];
    expect(first.network).toEqual({ id: network, name: "HQ" });
    expect(first.events[0]!.text).toBe(`Main: ${MAP}: core1 Gi0/3 sees ap7.example.com Gi0/0. C3 records core1 Gi0/3 to sw2 Gi0/1.`);
    expect(first.events[0]!.device).toMatchObject({ name: "core1", address: "192.0.2.1" });

    // The same differences again: nothing new to tell.
    notify.mockClear();
    await admin.post(`/api/nerdgram/${id}/cabling/check`).send({});
    expect(told()).toEqual([]);

    // Someone fixes C2 in the map and moves C1: C2 now matches, and C1 is new.
    const map = nerdgram!.state.cableMaps.get(MAP)!;
    map[1]!.b.port = "Gi0/9";
    map[0]!.b.device = "sw9";
    const checked = await admin.post(`/api/nerdgram/${id}/cabling/check`).send({});
    expect(checked.status, JSON.stringify(checked.body)).toBe(200);
    expect(checked.body.results[0]).toMatchObject({ networkName: "HQ", ok: true, cabling: { matched: 1, differences: 3 } });
    expect(told()).toEqual([["Gi0/1", "C1", "sw1.example.com Gi0/1"]]);
  });

  it("uses the connection's own maps for a diagram that links none, keeps the last result when a check fails, and can be turned off", async () => {
    const { admin, id, body } = await setup();
    nerdgram!.state.cableMaps.set(MAP, CABLES);
    const save = async (patch: Record<string, unknown>) => {
      const res = await admin.put(`/api/nerdgram/${id}`).send({ ...body, token: undefined, ...patch });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.consumer as { cableCheck: boolean; cableMaps: string[] };
    };

    // Check cabling now needs a diagram NerdGram holds.
    expect((await admin.post(`/api/nerdgram/${id}/cabling/check`).send({})).body.error).toBe("NerdGram has no diagram from this connection yet. Sync it first.");
    let results = (await admin.post(`/api/nerdgram/${id}/sync`).send({})).body.results as Result[];
    expect(results[0]!.message).not.toContain("Cabling");

    expect(await save({ cableMaps: [MAP, MAP, "Sites/Other.cablemap.json"] })).toMatchObject({ cableCheck: true, cableMaps: [MAP, "Sites/Other.cablemap.json"] });
    expect((await admin.put(`/api/nerdgram/${id}`).send({ ...body, cableMaps: ["Sites/HQ.mmd"] })).status).toBe(400);
    expect((await admin.put(`/api/nerdgram/${id}`).send({ ...body, cableMaps: ["../HQ.cablemap.json"] })).status).toBe(400);
    expect((await admin.put(`/api/nerdgram/${id}`).send({ ...body, cableMaps: ["Sites/H\u0007Q.cablemap.json"] })).status).toBe(400);
    let checked = (await admin.post(`/api/nerdgram/${id}/cabling/check`).send({})).body as { results: Result[]; items: Check[] };
    expect(checked.results[0]!.ok).toBe(false);
    expect(checked.results[0]!.message).toBe(
      ` Cabling against ${MAP}: 1 matched, 3 differences, 1 recorded cable not seen. Could not check cabling against Sites/Other.cablemap.json: NerdGram has no cable map Sites/Other.cablemap.json.`.trim(),
    );
    expect(checked.items.map((item) => [item.mapPath, item.error, item.checkedAt === null])).toEqual([
      [MAP, "", false],
      ["Sites/Other.cablemap.json", "NerdGram has no cable map Sites/Other.cablemap.json.", true],
    ]);

    // A NerdGram without the tags route links no map: the connection's own maps are still checked, and its 404 is no error.
    nerdgram!.state.readsTags = false;
    checked = (await admin.post(`/api/nerdgram/${id}/cabling/check`).send({})).body;
    expect(checked.results[0]!.message).toBe(
      `Cabling against ${MAP}: 1 matched, 3 differences, 1 recorded cable not seen. Could not check cabling against Sites/Other.cablemap.json: NerdGram has no cable map Sites/Other.cablemap.json.`,
    );
    nerdgram!.state.readsTags = true;

    // NerdGram stops answering: the last result is kept, with why the next one failed.
    nerdgram!.state.cableMaps.delete(MAP);
    await save({ cableMaps: [MAP] });
    checked = (await admin.post(`/api/nerdgram/${id}/cabling/check`).send({})).body;
    expect(checked.items).toHaveLength(1);
    expect(checked.items[0]).toMatchObject({ mapPath: MAP, matched: 1, differences: 3, error: `NerdGram has no cable map ${MAP}.` });
    expect(checked.items[0]!.findings).toHaveLength(4);

    // A NerdGram from before check-neighbors answers it as an unknown route: NerdPoll says to update it, not that the map is gone.
    nerdgram!.state.checksNeighbors = false;
    checked = (await admin.post(`/api/nerdgram/${id}/cabling/check`).send({})).body;
    expect(checked.items[0]).toMatchObject({ mapPath: MAP, matched: 1, error: "This NerdGram cannot check cable maps against neighbors. Update it to 3.5.3 or later." });
    nerdgram!.state.checksNeighbors = true;

    // A map the diagram links wins over the connection's, and a map no longer used keeps no result.
    nerdgram!.state.cableMaps.set("Sites/Linked.cablemap.json", []);
    nerdgram!.state.linkedMaps.set(DIAGRAM, ["Sites/Linked.cablemap.json"]);
    checked = (await admin.post(`/api/nerdgram/${id}/cabling/check`).send({})).body;
    expect(checked.items.map((item) => item.mapPath)).toEqual(["Sites/Linked.cablemap.json"]);
    expect(checked.items[0]!.findings.map((finding) => finding.kind)).toEqual(["missing", "missing", "missing", "missing"]);

    // Turned off: no check after a sync, and Check cabling now says so.
    expect(await save({ cableCheck: false })).toMatchObject({ cableCheck: false });
    const before = nerdgram!.state.neighborChecks.length;
    results = (await admin.post(`/api/nerdgram/${id}/sync`).send({})).body.results as Result[];
    expect(results[0]!.message).not.toContain("Cabling");
    expect(nerdgram!.state.neighborChecks.length).toBe(before);
    const off = await admin.post(`/api/nerdgram/${id}/cabling/check`).send({});
    expect(off.status).toBe(409);
    expect(off.body.error).toBe("Check cabling is turned off for this connection. Edit it to turn it on.");
  });

  it("records in change history what a check found and cleared, once however many connections report it (#256)", async () => {
    const { admin, id, body, network, deviceId } = await setup();
    const core = deviceId("core1");
    nerdgram!.state.cableMaps.set(MAP, structuredClone(CABLES));
    nerdgram!.state.linkedMaps.set(DIAGRAM, [MAP]);
    const second = (await admin.post("/api/nerdgram").send({ ...body, name: "Second" })).body.consumer.id as number;
    const check = async (consumer: number) => {
      const res = await admin.post(`/api/nerdgram/${consumer}/cabling/check`).send({});
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.results[0] as Result;
    };
    type Row = { kind: string; subject: string; description: string; source: string; runId: number | null; cryptoScanId: number | null; networkId: number; deviceId: number };
    const history = async (query = "") => (await admin.get(`/api/changes?deviceId=${core}&kind=cabling_differs,cabling_cleared${query}`)).body.items as Row[];

    // The first check of each connection is a baseline, differences and all.
    await admin.post(`/api/nerdgram/${id}/sync`).send({});
    await admin.post(`/api/nerdgram/${second}/sync`).send({});
    expect(await history()).toEqual([]);

    // C1 is moved in the plan: one difference, found by both connections and recorded once.
    const map = nerdgram!.state.cableMaps.get(MAP)!;
    map[0]!.b.device = "sw9";
    await check(id);
    await check(second);
    await check(id);
    expect(await history()).toEqual([
      expect.objectContaining({
        kind: "cabling_differs",
        subject: "Gi0/1",
        description: "cabling differs from the plan: core1 Gi0/1 sees sw1.example.com Gi0/1. C1 records core1 Gi0/1 to sw9 Gi0/1.",
        source: "check",
        runId: null,
        cryptoScanId: null,
        networkId: network,
        deviceId: core,
      }),
    ]);
    // It is since the last scan, though no scan found it, and a scan's own list does not have it.
    expect(await history("&latest=true")).toHaveLength(1);
    const run = (await admin.get(`/api/scans?networkId=${network}`)).body.items[0].id as number;
    expect((await admin.get(`/api/changes?runId=${run}&kind=cabling_differs`)).body.total).toBe(0);
    expect((await admin.get(`/api/networks/${network}/topology?overlay=changes`)).body.overlay.devices.find((item: { deviceId: number }) => item.deviceId === core).kinds.cabling_differs).toBe(1);

    // NerdGram refuses, and then does not answer: nothing is cleared.
    nerdgram!.state.cableMaps.delete(MAP);
    expect((await check(id)).ok).toBe(false);
    nerdgram!.state.cableMaps.set(MAP, map);

    // The neighbor is gone from the port, as when a cable is pulled: not cleared either.
    const neighbors = test!.ctx.db.all<Record<string, string | number | null>>("SELECT * FROM neighbors WHERE device_id = ? AND local_interface = 'Gi0/1'", [core]);
    expect(neighbors.length).toBeGreaterThan(0);
    test!.ctx.db.run("DELETE FROM neighbors WHERE device_id = ? AND local_interface = 'Gi0/1'", [core]);
    await check(id);
    await check(second);
    expect(await history()).toHaveLength(1);

    // The right neighbor is there: one connection still has the difference until it checks too, then it is cleared, once.
    for (const row of neighbors) test!.ctx.db.run(`INSERT INTO neighbors (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`, Object.values(row));
    map[0]!.b.device = "sw1";
    await check(id);
    expect(await history()).toHaveLength(1);
    await check(second);
    await check(id);
    expect((await history()).map((row) => [row.kind, row.description])).toEqual([
      ["cabling_cleared", "cabling difference cleared: core1 Gi0/1 sees sw1.example.com Gi0/1. C1 records core1 Gi0/1 to sw9 Gi0/1."],
      ["cabling_differs", expect.any(String)],
    ]);

    // Again wrong: a new difference. A connection that is turned off holds nothing back.
    map[0]!.b.device = "sw9";
    await check(second);
    await check(id);
    expect(await history()).toHaveLength(3);
    await admin.put(`/api/nerdgram/${second}`).send({ ...body, name: "Second", token: undefined, enabled: false });
    map[0]!.b.device = "sw1";
    await check(id);
    expect((await history()).map((row) => row.kind)).toEqual(["cabling_cleared", "cabling_differs", "cabling_cleared", "cabling_differs"]);

    // Exported and pruned with the rest.
    expect((await admin.get("/api/changes/export.csv?kind=cabling_cleared")).text.trim().split("\r\n")).toHaveLength(3);
    test!.ctx.db.run("UPDATE change_events SET at = '2020-01-01T00:00:00.000Z' WHERE kind LIKE 'cabling%'");
    map[0]!.b.device = "sw9";
    await check(id);
    expect((await history()).map((row) => row.kind)).toEqual(["cabling_differs"]);
  });
});
