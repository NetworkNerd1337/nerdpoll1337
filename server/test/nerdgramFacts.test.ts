// NerdGram facts on device pages (#131): when a device page asks, NerdPoll looks the device up in each NerdGram
// that draws its network, by its name and its management address: the rack elevation rows that name it, what
// depends on it (NerdGram's impact report), and the documents that hold it. It only reads, keeps the answer
// 5 minutes, and gives NerdGram's links to an administrator only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { lookupNames, mergeFound } from "../src/consumers/nerdgramDeviceFacts.js";
import { namesDevice, rackRowsFor, readFindAnswer, readImpact, shortName } from "../src/consumers/nerdgramFacts.js";
import { listenFakeNerdgram } from "./fakeNerdgram.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type FakeAgent, type TestApp } from "./helpers.js";

const TOKEN = "ngp_placeholder_token_for_device_facts";
const RACKS = "Sites/HQ.racks.json";

let test: TestApp | undefined;
let nerdgram: Awaited<ReturnType<typeof listenFakeNerdgram>> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await test?.close();
  test = undefined;
  await nerdgram?.close();
  nerdgram = undefined;
});

describe("reading what NerdGram answers (#131)", () => {
  it("names a device by its full or short name, as a whole word and without case", () => {
    expect(shortName("core1.example.com")).toBe("core1");
    expect(shortName("192.0.2.1")).toBe("192.0.2.1");
    expect(shortName("2001:db8::1")).toBe("2001:db8::1");
    expect(lookupNames({ name: "core1.example.com", managementIp: "" })).toEqual(["core1.example.com", "core1"]);
    const names = ["core1.example.com", "core1"];
    for (const value of ["core1", "CORE1", "core1 Gi0/1", "[core1]", "  core1  ", "core1.example.com", "Uplink to core1.", "core1-Gi0/1 is wrong"]) {
      expect(namesDevice(value, names), value).toBe(value !== "core1-Gi0/1 is wrong");
    }
    for (const value of ["core10", "edge-core1a", "xcore1", "core1_b", "acore1.example.com"]) expect(namesDevice(value, names), value).toBe(false);
  });

  it("keeps what the card shows from find, a rack elevation, and an impact report, and nothing that is not text", () => {
    const found = readFindAnswer({
      documents: [
        { kind: "racks", path: RACKS, name: "HQ racks", matches: [{ where: "Device core1", field: "Name", value: "core1", relation: "text", target: { row: "d1" } }], more: 3 },
        { kind: "spreadsheet", path: "x.xlsx", name: "x", matches: [] },
        { kind: "diagram", path: "", name: "no path" },
        { kind: "diagram", path: "NerdPoll/HQ.mmd", matches: "not a list", more: -2 },
      ],
      truncated: true,
    });
    expect(found).toEqual({
      documents: [
        { kind: "racks", path: RACKS, name: "HQ racks", matches: [{ where: "Device core1", field: "Name", value: "core1", relation: "text", row: "d1" }], more: 3 },
        { kind: "diagram", path: "NerdPoll/HQ.mmd", name: "HQ.mmd", matches: [], more: 0 },
      ],
      truncated: true,
    });
    expect(readFindAnswer("nonsense")).toEqual({ documents: [], truncated: false });

    const rows = rackRowsFor(
      {
        name: "HQ racks",
        devices: [
          { id: "d1", name: "Core1", rack: "R12", position: "20", heightU: "2", face: "front", serial: "FOC1", psu1Pdu: "PDU-A", psu1Outlet: "7", psu2Pdu: "", psu2Outlet: "" },
          { id: "d2", name: "core10", rack: "R12", position: "30" },
          { id: "d3", name: "spare", mgmtAddress: "192.0.2.1/24", rack: "R14" },
          { id: "d4", name: 42 },
        ],
      },
      ["core1.example.com", "core1"],
      "192.0.2.1",
    );
    expect(rows.name).toBe("HQ racks");
    expect(rows.rows.map((row) => [row.id, row.name, row.rack, row.position, row.power])).toEqual([
      ["d1", "Core1", "R12", "20", [{ psu: 1, pdu: "PDU-A", outlet: "7" }]],
      ["d3", "spare", "R14", "", []],
    ]);
    expect(rackRowsFor(null, ["core1"], "").rows).toEqual([]);

    const impact = readImpact({
      totals: { power: 0, powerDown: 0, devices: 2, circuits: 1, cabling: 3, addresses: -1, documents: "2" },
      circuits: [{ id: "CKT-100", carrier: "Example Carrier", status: "Active", a: "core1", z: "Branch", why: "Carried on Cable C-1", listed: true }],
      devices: Array.from({ length: 40 }, (_, index) => ({ name: `sw${index}`, rack: "R12", lostCount: 1 })),
      cabling: [{ where: "Cable C-1", from: "core1 Gi0/1", to: "sw1 Gi0/1", status: "Active", direct: false }],
      notes: ["Two racks have a device named core1.", 7],
    });
    expect(impact.totals).toEqual({ power: 0, powerDown: 0, devices: 2, circuits: 1, cabling: 3, addresses: 0, documents: 0 });
    expect(impact.devices).toHaveLength(25);
    expect(impact.circuits).toEqual([{ id: "CKT-100", carrier: "Example Carrier", status: "Active", a: "core1", z: "Branch", why: "Carried on Cable C-1" }]);
    expect(impact.cabling).toEqual([{ where: "Cable C-1", from: "core1 Gi0/1", to: "sw1 Gi0/1", status: "Active", direct: false }]);
    expect(impact.notes).toEqual(["Two racks have a device named core1."]);
  });

  it("merges what was found by name and by address, and keeps only matches about the device", () => {
    const names = ["core1.example.com", "core1"];
    const match = (value: string, relation = "text", where = "Line 1") => ({ where, field: "", value, relation, row: "" });
    const merged = mergeFound(
      {
        documents: [
          { kind: "ipplan", path: "Plans/HQ.ipplan.json", name: "HQ addressing", matches: [match("core1", "text", "Host 192.0.2.1")], more: 0 },
          { kind: "diagram", path: "NerdPoll/HQ.mmd", name: "HQ", matches: [match('core1["core1.example.com"]'), match("core10", "text", "Line 2")], more: 0 },
          { kind: "cablemap", path: "Sites/Other.cablemap.json", name: "Other", matches: [match("core10", "text", "Cable C-9")], more: 0 },
          { kind: "racks", path: RACKS, name: "HQ racks", matches: Array.from({ length: 8 }, (_, index) => match("core1", "text", `Device core1 ${index}`)), more: 0 },
        ],
        truncated: false,
      },
      {
        documents: [
          { kind: "ipplan", path: "Plans/HQ.ipplan.json", name: "HQ addressing", matches: [match("192.0.2.1", "equal", "Host 192.0.2.1"), match("192.0.2.0/25", "contains", "Subnet 192.0.2.0/25")], more: 0 },
          { kind: "diagram", path: "Other.mmd", name: "Other", matches: [match("192.0.2.0/24", "contains")], more: 0 },
        ],
        truncated: false,
      },
      names,
    );
    // Kinds in NerdGram's order; core10 alone is not the device, and a diagram's subnet that holds the address is not it either.
    expect(merged.documents.map((doc) => [doc.kind, doc.path, doc.by, doc.matches.length, doc.more])).toEqual([
      ["diagram", "NerdPoll/HQ.mmd", ["name"], 1, 0],
      ["racks", RACKS, ["name"], 5, 3],
      ["ipplan", "Plans/HQ.ipplan.json", ["name", "address"], 3, 0],
    ]);
    expect(merged.documents[2]!.matches.map((item) => item.value)).toEqual(["core1", "192.0.2.1", "192.0.2.0/25"]);
    expect(merged.more).toBe(0);
  });
});

/** HQ's rack elevation: core1 in R12 at U20 on two PDUs, and core10 beside it. */
const hqRacks = (extra: Record<string, string>[] = [], core1: Partial<Record<string, string>> = {}) => ({
  name: "HQ racks",
  devices: [
    {
      id: "d1",
      rack: "R12",
      position: "20",
      heightU: "2",
      face: "front",
      name: "core1",
      model: "C9500-24Y4C",
      serial: "LAB0000F001",
      status: "Active",
      mgmtAddress: "192.0.2.1",
      psu1Pdu: "PDU-A",
      psu1Outlet: "7",
      psu2Pdu: "PDU-B",
      psu2Outlet: "7",
      ...core1,
    },
    { id: "d2", rack: "R12", position: "30", heightU: "1", face: "front", name: "core10", model: "C9300", serial: "", status: "Active", mgmtAddress: "198.51.100.10" },
    ...extra,
  ],
});

async function setup() {
  const make = (name: string, ip: string) =>
    syntheticDevice({ sysName: name, sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.2", interfaces: [{ ifIndex: 1, name: "Gi0/1", ip, mask: "255.255.255.0" }] });
  const core = make("core1.example.com", "192.0.2.1");
  const agents: Record<string, FakeAgent> = { "192.0.2.1": core, "198.51.100.20": make("branch1.example.com", "198.51.100.20") };
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
  nerdgram = await listenFakeNerdgram({ [TOKEN]: "read-write" });
  const admin = await adminAgent(test);
  const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: core.community } });
  const credentials = [cred.body.credential.id];
  const hq = (await admin.post("/api/networks").send({ name: "HQ", targets: "192.0.2.1", snmpCredentialIds: credentials })).body.network.id as number;
  const branch = (await admin.post("/api/networks").send({ name: "Branch", targets: "198.51.100.20", snmpCredentialIds: credentials })).body.network.id as number;
  for (const id of [hq, branch]) {
    await admin.post(`/api/networks/${id}/scan`).send();
    await test.ctx.discovery.idle();
  }
  const body = { name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, allNetworks: false, networkIds: [hq], baselineKeep: 0, tagFacts: [], cableCheck: false, planCheck: false };
  const created = await admin.post("/api/nerdgram").send(body);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.consumer.id as number;
  await admin.post(`/api/nerdgram/${id}/sync`).send({});
  const devices = (await admin.get("/api/devices")).body.items as { id: number; name: string }[];
  const deviceId = (name: string) => devices.find((device) => device.name.startsWith(name))!.id;
  const state = nerdgram.state;
  state.racks.set(RACKS, hqRacks());
  state.impacts.set(`${RACKS}#d1`, {
    totals: { devices: 1, circuits: 1, cabling: 2, addresses: 1, documents: 2 },
    devices: [{ name: "sw1", rack: "R12", lostCount: 1, keeps: 0, lost: [] }],
    circuits: [{ id: "CKT-100", carrier: "Example Carrier", status: "Active", a: "HQ core1", z: "Branch", why: "Carried on Cable C-1", listed: true }],
    cabling: [
      { where: "Cable C-1", from: "core1 Gi0/1", to: "sw1 Gi0/1", status: "Active", direct: true },
      { where: "Cable C-2", from: "core1 Gi0/2", to: "Patch P1-02", status: "Active", direct: false },
    ],
  });
  state.cableMaps.set("Sites/HQ.cablemap.json", [
    { id: "C-1", a: { device: "core1", port: "Gi0/1" }, b: { device: "sw1", port: "Gi0/1" } },
    { id: "C-9", a: { device: "core10", port: "Gi0/1" }, b: { device: "sw9", port: "Gi0/1" } },
  ]);
  state.ipPlans.set("Plans/HQ.ipplan.json", {
    name: "HQ addressing",
    subnets: [{ id: "s1", prefix: "192.0.2.0/24", name: "Core", vlan: "", vrf: "", gateway: "192.0.2.254", status: "Active" }],
    vlans: [],
    hosts: [],
  });
  return { admin, id, body, hq, coreId: deviceId("core1"), branchId: deviceId("branch1") };
}

type Facts = {
  consumerName: string;
  cached: boolean;
  error: string;
  racks: {
    path: string;
    name: string;
    url: string | null;
    ambiguous: boolean;
    impactUrl: string | null;
    error: string;
    rows: { id: string; rack: string; position: string; heightU: string; face: string; model: string; serial: string; power: unknown[]; impactUrl: string | null }[];
    impact: { totals: Record<string, number>; circuits: { id: string }[]; cabling: unknown[]; devices: unknown[] } | null;
  }[];
  documents: { kind: string; path: string; name: string; url: string | null; by: string[]; matches: { where: string; value: string }[] }[];
};

describe("NerdGram facts on a device page (#131)", () => {
  it("looks a device up by name and address in each NerdGram that draws its network, and keeps the answer 5 minutes", async () => {
    const { admin, coreId, branchId } = await setup();
    const url = nerdgram!.url;
    const calls = () => nerdgram!.state.calls.filter((call) => /\/api\/v1\/(find|racks\/content|impact)/.test(call.url));

    // The device page says how many connections draw it, and calls none of them.
    expect((await admin.get(`/api/devices/${coreId}`)).body.nerdgramConnections).toBe(1);
    expect((await admin.get(`/api/devices/${branchId}`)).body.nerdgramConnections).toBe(0);
    expect(calls()).toHaveLength(0);

    const answer = await admin.get(`/api/devices/${coreId}/nerdgram`);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const [facts] = answer.body.items as Facts[];
    expect(facts).toMatchObject({ consumerName: "Main", cached: false, error: "" });
    // Where it is, from the rack elevation's row, and what depends on it, from NerdGram's impact report.
    expect(facts!.racks).toHaveLength(1);
    const [rack] = facts!.racks;
    expect(rack).toMatchObject({ path: RACKS, name: "HQ racks", url: `${url}/tools/racks/edit/Sites/HQ.racks.json`, ambiguous: false, error: "" });
    expect(rack!.impactUrl).toBe(`${url}/impact?kind=device&path=Sites%2FHQ.racks.json&id=d1`);
    expect(rack!.rows.map((row) => [row.id, row.rack, row.position, row.heightU, row.face, row.model, row.serial, row.power])).toEqual([
      ["d1", "R12", "20", "2", "front", "C9500-24Y4C", "LAB0000F001", [
        { psu: 1, pdu: "PDU-A", outlet: "7" },
        { psu: 2, pdu: "PDU-B", outlet: "7" },
      ]],
    ]);
    expect(rack!.impact!.totals).toEqual({ power: 0, powerDown: 0, devices: 1, circuits: 1, cabling: 2, addresses: 1, documents: 2 });
    expect(rack!.impact!.circuits.map((circuit) => circuit.id)).toEqual(["CKT-100"]);
    expect(rack!.impact!.cabling).toHaveLength(2);
    // The documents that name it or hold its address, in NerdGram's order, each linked to its editor. core10 is not core1.
    expect(facts!.documents.map((doc) => [doc.kind, doc.path, doc.by, doc.url])).toEqual([
      ["diagram", "NerdPoll/HQ.mmd", ["name"], `${url}/edit/NerdPoll/HQ.mmd`],
      ["cablemap", "Sites/HQ.cablemap.json", ["name"], `${url}/tools/cables/edit/Sites/HQ.cablemap.json`],
      ["racks", RACKS, ["name", "address"], `${url}/tools/racks/edit/Sites/HQ.racks.json`],
      ["ipplan", "Plans/HQ.ipplan.json", ["address"], `${url}/tools/ipplans/edit/Plans/HQ.ipplan.json`],
    ]);
    expect(facts!.documents[1]!.matches.map((match) => match.where)).toEqual(["Cable C-1"]);
    expect(facts!.documents[3]!.matches.map((match) => match.value)).toEqual(["192.0.2.0/24"]);
    // Only reads, and only the device's name and address: two finds, the rack elevation, and one impact.
    expect(calls().map((call) => [call.method, decodeURIComponent(call.url)])).toEqual([
      ["GET", "/api/v1/find?q=core1&kinds=diagram,cablemap,circuits,runbook,racks,ipplan"],
      ["GET", "/api/v1/find?q=192.0.2.1&kinds=diagram,cablemap,circuits,runbook,racks,ipplan"],
      ["GET", `/api/v1/racks/content?path=${RACKS}`],
      ["GET", `/api/v1/impact?kind=device&path=${RACKS}&id=d1`],
    ]);
    expect(nerdgram!.state.calls.filter((call) => call.method !== "GET" && call.url.includes("find"))).toHaveLength(0);

    // Asked again within 5 minutes: from the cache, with no call. Refresh within 15 seconds is the cache too.
    expect(((await admin.get(`/api/devices/${coreId}/nerdgram`)).body.items as Facts[])[0]!.cached).toBe(true);
    expect(((await admin.get(`/api/devices/${coreId}/nerdgram?refresh=true`)).body.items as Facts[])[0]!.cached).toBe(true);
    expect(calls()).toHaveLength(4);
    // After 15 seconds Refresh asks NerdGram again; after 5 minutes any look does.
    const start = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(start + 16_000);
    expect(((await admin.get(`/api/devices/${coreId}/nerdgram?refresh=true`)).body.items as Facts[])[0]!.cached).toBe(false);
    expect(calls()).toHaveLength(8);
    vi.spyOn(Date, "now").mockReturnValue(start + 16_000 + 5 * 60_000 + 1);
    expect(((await admin.get(`/api/devices/${coreId}/nerdgram`)).body.items as Facts[])[0]!.cached).toBe(false);
    expect(calls()).toHaveLength(12);

    // A device whose network no connection draws asks no NerdGram; a device that does not exist is 404.
    expect((await admin.get(`/api/devices/${branchId}/nerdgram`)).body).toEqual({ items: [] });
    expect(calls()).toHaveLength(12);
    expect((await admin.get("/api/devices/99999/nerdgram")).status).toBe(404);
    expect((await admin.get(`/api/devices/${coreId}/nerdgram?refresh=yes`)).status).toBe(400);
  });

  it("gives anyone signed in the facts, and NerdGram's links to an administrator only", async () => {
    const { admin, coreId } = await setup();
    const viewer = await userAgent(test!, admin);
    expect((await viewer.agent.get(`/api/devices/${coreId}`)).body.nerdgramConnections).toBe(1);
    const answer = await viewer.agent.get(`/api/devices/${coreId}/nerdgram`);
    expect(answer.status).toBe(200);
    const text = JSON.stringify(answer.body);
    expect(text).not.toContain(nerdgram!.url);
    expect(text).not.toContain(TOKEN);
    const [facts] = answer.body.items as Facts[];
    expect(facts!.racks[0]).toMatchObject({ url: null, impactUrl: null, name: "HQ racks" });
    expect(facts!.racks[0]!.rows[0]).toMatchObject({ position: "20", impactUrl: null });
    expect(facts!.documents.every((doc) => doc.url === null)).toBe(true);
    // The administrator's look comes from the same cache, with the links.
    const mine = ((await admin.get(`/api/devices/${coreId}/nerdgram`)).body.items as Facts[])[0]!;
    expect(mine.cached).toBe(true);
    expect(mine.racks[0]!.url).toContain(nerdgram!.url);
  });

  it("lists the rows instead of guessing when several share the device's name, and says why NerdGram could not answer", async () => {
    const { admin, id, body, coreId } = await setup();
    const state = nerdgram!.state;
    const look = async () => {
      // Refresh asks NerdGram again once 15 seconds have passed.
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16_000);
      return ((await admin.get(`/api/devices/${coreId}/nerdgram?refresh=true`)).body.items as Facts[])[0]!;
    };

    // A second core1, in R14 without an address: the row that holds the device's address is the one.
    state.racks.set(RACKS, hqRacks([{ id: "d3", rack: "R14", position: "4", name: "core1", mgmtAddress: "" }]));
    let facts = await look();
    expect(facts.racks[0]).toMatchObject({ ambiguous: false });
    expect(facts.racks[0]!.rows.map((row) => row.id)).toEqual(["d1"]);

    // Neither holds it: both are listed, each with its own impact link, and no impact is read.
    state.racks.set(RACKS, hqRacks([{ id: "d3", rack: "R14", position: "4", name: "core1", mgmtAddress: "" }], { mgmtAddress: "" }));
    const before = state.calls.filter((call) => call.url.includes("/impact")).length;
    facts = await look();
    expect(facts.racks[0]).toMatchObject({ ambiguous: true, impact: null, impactUrl: null });
    expect(facts.racks[0]!.rows.map((row) => [row.id, row.rack, row.impactUrl])).toEqual([
      ["d1", "R12", `${nerdgram!.url}/impact?kind=device&path=Sites%2FHQ.racks.json&id=d1`],
      ["d3", "R14", `${nerdgram!.url}/impact?kind=device&path=Sites%2FHQ.racks.json&id=d3`],
    ]);
    expect(state.calls.filter((call) => call.url.includes("/impact")).length).toBe(before);

    // A rack elevation that went away between find and read is said on its own; the documents still show.
    state.racks.set(RACKS, hqRacks());
    const realGet = state.racks.get.bind(state.racks);
    vi.spyOn(state.racks, "get").mockImplementation((key) => (key === RACKS && state.calls.at(-1)?.url.includes("/racks/content") ? undefined : realGet(key)));
    facts = await look();
    expect(facts.error).toBe("");
    expect(facts.racks[0]!.error).toBe(`NerdGram has no rack elevation ${RACKS}.`);
    expect(facts.documents.length).toBeGreaterThan(0);
    vi.mocked(state.racks.get).mockRestore();

    // A NerdGram older than find and impact says to update it.
    state.findsValues = false;
    facts = await look();
    expect(facts).toMatchObject({ error: "This NerdGram cannot look up devices. Update it to 3.5.1 or later.", racks: [], documents: [] });
    state.findsValues = true;

    // A connection that is off is not asked.
    expect((await admin.put(`/api/nerdgram/${id}`).send({ ...body, enabled: false })).status).toBe(200);
    expect((await admin.get(`/api/devices/${coreId}`)).body.nerdgramConnections).toBe(0);
    expect((await admin.get(`/api/devices/${coreId}/nerdgram`)).body).toEqual({ items: [] });
  });
});
