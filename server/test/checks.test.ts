// Every difference from NerdGram's plans in one list (#257): each one once however many diagrams report it, for
// anyone signed in, filtered and exported, with the Map's Plans overlay counting the same rows.
import { afterEach, describe, expect, it } from "vitest";
import { plannedCable, type CheckStatus, type ListedCheck } from "../src/consumers/checks.js";
import { listenFakeNerdgram } from "./fakeNerdgram.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

const TOKEN = "ngp_placeholder_token_for_checks";
const MAP = "Sites/HQ.cablemap.json";
const PLAN = "Sites/HQ.ipplan.json";

let test: TestApp | undefined;
let nerdgram: Awaited<ReturnType<typeof listenFakeNerdgram>> | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await nerdgram?.close();
  nerdgram = undefined;
});

type Listed = { items: ListedCheck[]; total: number; withoutDevice: number | null; checks: CheckStatus[] };

/** core1 and sw1 in HQ, sent as HQ's own diagram and in a combined one, both checked against one map and one plan. */
async function setup() {
  const core = syntheticDevice({
    sysName: "core1.example.com",
    sysObjectId: "1.3.6.1.4.1.9.1.1",
    sysDescr: "Cisco IOS Software, Version 15.2",
    interfaces: [
      { ifIndex: 1, name: "Gi0/1", ip: "192.0.2.1" },
      { ifIndex: 2, name: "Gi0/2" },
      { ifIndex: 5, name: "Gi0/5" },
    ],
    cdp: [
      { ifIndex: 1, remoteName: "sw1.example.com", remotePort: "Gi0/1" },
      { ifIndex: 2, remoteName: "=evil.example.com", remotePort: "Gi0/9" },
    ],
  });
  const sw = syntheticDevice({ sysName: "sw1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.2", interfaces: [{ ifIndex: 1, name: "Gi0/1", ip: "192.0.2.2" }] });
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.1": core, "192.0.2.2": sw }) });
  nerdgram = await listenFakeNerdgram({ [TOKEN]: "read-write" });
  nerdgram.state.cableMaps.set(MAP, [
    { id: "C1", a: { device: "core1", port: "Gi0/1" }, b: { device: "sw1", port: "Gi0/7" } },
    { id: "C4", a: { device: "core1", port: "Gi0/5" }, b: { device: "fw1", port: "eth0" } },
  ]);
  // sw1's address is in no subnet of the plan, and nothing holds the plan's gateway.
  nerdgram.state.ipPlans.set(PLAN, { name: "HQ addressing", subnets: [{ id: "a", prefix: "192.0.2.0/31", name: "", vlan: "", vrf: "", gateway: "192.0.2.0", status: "Active" }], vlans: [], hosts: [] });
  const admin = await adminAgent(test);
  const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: core.community } });
  const add = async (name: string, targets: string) => {
    const id = (await admin.post("/api/networks").send({ name, targets, snmpCredentialIds: [cred.body.credential.id] })).body.network.id as number;
    await admin.post(`/api/networks/${id}/scan`).send();
    await test!.ctx.discovery.idle();
    return id;
  };
  const network = await add("HQ", "192.0.2.1, 192.0.2.2");
  const body = { name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, baselineKeep: 0, tagFacts: [], cableMaps: [MAP], ipPlans: [PLAN], combined: { name: "Everything", networkIds: [network, await add("Annex", "192.0.2.77")] } };
  const created = await admin.post("/api/nerdgram").send(body);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.consumer.id as number;
  await admin.post(`/api/nerdgram/${id}/sync`).send({});
  const devices = (await admin.get(`/api/devices?networkId=${network}`)).body.items as { id: number; name: string }[];
  const deviceId = (name: string) => devices.find((device) => device.name.startsWith(name))!.id;
  const list = async (query = "") => (await admin.get(`/api/checks${query}`)).body as Listed;
  return { admin, id, body, network, deviceId, list };
}

describe("differences from NerdGram's plans", () => {
  it("lists each difference once, naming every diagram that reports it, what was planned, and what was found", async () => {
    const { deviceId, network, list } = await setup();
    const { items, total, checks } = await list();
    expect(total).toBe(items.length);
    const cabling = items.filter((item) => item.check === "cabling");
    expect(cabling.map((item) => [item.kind, item.device, item.deviceId, item.subject, item.planned, item.found])).toEqual([
      ["port", "core1.example.com", deviceId("core1"), "Gi0/1", "C1 records core1 Gi0/1 to sw1 Gi0/7", "sw1.example.com Gi0/1 (CDP)"],
      ["missing", "core1.example.com", deviceId("core1"), "Gi0/2", "No cable", "=evil.example.com Gi0/9 (CDP)"],
    ]);
    for (const item of items) expect(item.diagrams.map((diagram) => [diagram.consumerName, diagram.networkId])).toEqual([["Main", network], ["Main", null]]);
    const plan = items.filter((item) => item.check === "ipplan");
    expect(plan.map((item) => [item.kind, item.deviceId, item.planned, item.planName])).toEqual(expect.arrayContaining([["no-subnet", deviceId("sw1"), "No subnet", "HQ addressing"], ["gateway", null, "Gateway 192.0.2.0 of 192.0.2.0/31", "HQ addressing"]]));
    // Two diagrams, each with its map and its plan.
    expect(checks.map((check) => [check.check, check.networkName, check.plan, check.error, check.more])).toEqual([
      ["cabling", "HQ", MAP, "", 0],
      ["cabling", "Everything", MAP, "", 0],
      ["ipplan", "HQ", PLAN, "", 0],
      ["ipplan", "Everything", PLAN, "", 0],
    ]);
  });

  it("filters by network, kind, device, and plan, and keeps what is planned but not seen apart", async () => {
    const { admin, deviceId, network, list } = await setup();
    const all = await list();
    expect(all.items.some((item) => item.kind === "unseen")).toBe(false);
    expect((await list("?kind=unseen")).items.map((item) => [item.subject, item.found])).toEqual([["Gi0/5", "No neighbor"]]);
    expect((await list("?kind=missing,gateway")).items.map((item) => item.kind).sort()).toEqual(["gateway", "missing"]);
    expect((await list("?check=cabling")).total).toBe(2);
    expect((await list(`?plan=${encodeURIComponent(PLAN)}`)).total).toBe(all.total - 2);
    expect((await list(`?deviceId=${deviceId("core1")}`)).items.every((item) => item.device === "core1.example.com")).toBe(true);
    // A difference about no device is in the network of its diagrams.
    expect((await list(`?networkId=${network}`)).total).toBe(all.total);
    expect((await list("?networkId=999")).total).toBe(0);
    // At a site (#262): the devices there. A difference only the plan names has no device, so it is counted apart.
    const alone = all.items.filter((item) => item.deviceId === null).length;
    expect(await list("?site=none")).toMatchObject({ total: all.total - alone, withoutDevice: alone });
    expect(await list("?site=Elsewhere")).toMatchObject({ total: 0, withoutDevice: alone });
    expect(all.withoutDevice).toBeNull();
    // The dashboard's line opens this list (#258), and the plans were checked.
    const { attention } = (await admin.get("/api/dashboard")).body;
    expect(attention.lines).toContainEqual({ id: "plans", count: all.total });
    expect(attention.notChecked).not.toContain("plans");
    expect(await list("?pageSize=5&page=2")).toMatchObject({ items: all.items.slice(5, 10), total: all.total });
    for (const bad of ["?kind=nonsense", "?check=other"]) expect((await admin.get(`/api/checks${bad}`)).status, bad).toBe(400);
  });

  it("is for anyone signed in, exports the same rows, and shows a viewer no NerdGram address or token", async () => {
    const { admin, list } = await setup();
    expect((await list()).items.find((item) => item.check === "ipplan")!.planUrl).toContain(nerdgram!.url);
    const { agent: viewer } = await userAgent(test!, admin);
    const seen = await viewer.get("/api/checks");
    expect(seen.status).toBe(200);
    expect(seen.body.total).toBe((await list()).total);
    const csv = await viewer.get("/api/checks/export.csv?check=cabling");
    expect(csv.headers["content-disposition"]).toContain("nerdpoll-checks.csv");
    const lines = csv.text.trim().split("\r\n");
    expect(lines[0]).toBe("checkedAt,network,device,subject,planned,found,kind,description,check,plan,planName,diagrams,message,acceptedBy,acceptedAt,acceptedReason,acceptedUntil");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain("Main: NerdPoll/HQ.mmd; Main: NerdPoll/Everything.mmd");
    // A neighbor's name is no formula in a spreadsheet.
    expect(lines[2]).toContain(",'=evil.example.com Gi0/9 (CDP),");
    for (const text of [JSON.stringify(seen.body), csv.text]) {
      expect(text).not.toContain(nerdgram!.url);
      expect(text).not.toContain(TOKEN);
    }
    expect((await viewer.get("/api/checks/export.csv?page=2")).status).toBe(400);
    const { default: request } = await import("supertest");
    expect((await request(test!.app).get("/api/checks")).status).toBe(401);
  });

  it("counts on the Map's Plans overlay what the page lists", async () => {
    const { admin, id, body, network, deviceId, list } = await setup();
    const overlay = async () => (await admin.get(`/api/networks/${network}/topology?overlay=plans`)).body.overlay;
    const drawn = await overlay();
    expect(drawn).toMatchObject({ kind: "plans", checkedNetworkIds: [network] });
    for (const name of ["core1", "sw1"]) {
      const listed = (await list(`?deviceId=${deviceId(name)}`)).total;
      expect(drawn.devices.find((device: { deviceId: number }) => device.deviceId === deviceId(name))?.count ?? 0, name).toBe(listed);
    }
    expect(drawn.links.map((link: { interface: string }) => link.interface)).toEqual(["Gi0/1", "Gi0/2"]);
    expect(drawn.withoutDevice).toBe((await list()).items.filter((item) => item.deviceId === null).length);

    // A check turned off counts nowhere, and a failed one keeps its last result and says why.
    nerdgram!.state.cableMaps.delete(MAP);
    await admin.post(`/api/nerdgram/${id}/cabling/check`).send({});
    expect((await list("?check=cabling")).total).toBe(2);
    expect((await list()).checks[0]!.error).toBe(`NerdGram has no cable map ${MAP}.`);
    expect((await admin.put(`/api/nerdgram/${id}`).send({ ...body, token: undefined, cableCheck: false })).status).toBe(200);
    expect((await list()).items.some((item) => item.check === "cabling")).toBe(false);
    expect((await overlay()).links).toEqual([]);
  });

  it("leaves out a difference an administrator accepted, everywhere it counts, through the next check (#273)", async () => {
    const { admin, id, network, deviceId, list } = await setup();
    const all = await list();
    const port = all.items.find((item) => item.kind === "port")!;
    expect((await admin.post("/api/acceptances").send({ source: "check", key: port.key, reason: "Moved for the audit" })).status).toBe(201);
    await admin.post(`/api/nerdgram/${id}/cabling/check`).send({});
    const left = await list();
    expect(left.total).toBe(all.total - 1);
    expect(left.items.map((item) => item.key)).not.toContain(port.key);
    expect((await list("?accepted=true")).items).toMatchObject([{ key: port.key, accepted: { reason: "Moved for the audit", by: "admin", until: null } }]);
    expect((await list("?accepted=any")).total).toBe(all.total);
    // Each check says how many of its differences the list leaves out.
    expect(left.checks.map((check) => check.accepted)).toEqual([1, 1, 0, 0]);
    expect((await admin.get("/api/dashboard")).body.attention.lines).toContainEqual({ id: "plans", count: left.total });
    const overlay = (await admin.get(`/api/networks/${network}/topology?overlay=plans`)).body.overlay;
    expect(overlay.links.map((link: { interface: string }) => link.interface)).toEqual(["Gi0/2"]);
    expect(overlay.devices.find((device: { deviceId: number }) => device.deviceId === deviceId("core1")).count).toBe((await list(`?deviceId=${deviceId("core1")}`)).total);
    expect((await admin.get("/api/checks/export.csv?accepted=true")).text).toMatch(/,admin,[^,]+,Moved for the audit,\r\n$/);
  });

  it("says how many findings of a check are not listed", async () => {
    const { network, list } = await setup();
    test!.ctx.db.run("UPDATE nerdgram_plan_checks SET more = 40 WHERE diagram_id IN (SELECT id FROM nerdgram_diagrams WHERE network_id = ?)", [network]);
    expect((await list()).checks.map((check) => check.more)).toEqual([0, 0, 40, 0]);
  });

  it("reads what the map records from NerdGram's sentence, dots in names included", () => {
    const say = (kind: "port" | "missing" | "unseen", cable: string, message: string) => plannedCable({ kind, cable, message });
    expect(say("port", "C-1", "a sees b.example.com Gi1. C-1 records a.example.com Gi0/1 to b.example.com Gi0/2.")).toBe("C-1 records a.example.com Gi0/1 to b.example.com Gi0/2");
    expect(say("unseen", "C-1", "C-1 records a Gi0/1 to b Gi0/2. a reports no neighbor on that port.")).toBe("C-1 records a Gi0/1 to b Gi0/2");
    expect(say("missing", "", "a sees b. No cable in use is recorded on either port.")).toBe("No cable");
    expect(say("port", "C-9", "Another wording.")).toBe("C-9");
  });
});
