// IP and VLAN plans checked against what is in use (#130): after each sync NerdPoll reads each IP and VLAN
// plan the diagram links in NerdGram (or the connection names), compares it with the addresses, VRFs, VLANs,
// and hosts it found, keeps the last result per plan, shows it to anyone signed in, and tells webhooks of
// each difference the check before did not have. Nothing is written to NerdGram.
import { afterEach, describe, expect, it, vi } from "vitest";
import { listenFakeNerdgram } from "./fakeNerdgram.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type FakeAgent, type TestApp } from "./helpers.js";

const TOKEN = "ngp_placeholder_token_for_ip_plans";
const PLAN = "Plans/HQ.ipplan.json";
const DIAGRAM = "NerdPoll/HQ.mmd";

let test: TestApp | undefined;
let nerdgram: Awaited<ReturnType<typeof listenFakeNerdgram>> | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await nerdgram?.close();
  nerdgram = undefined;
});

type Totals = { plans: number; addresses: number; vlans: number; matched: number; differences: number; unseen: number };
type Result = { ok: boolean; message: string; networkName: string; plans?: Totals };
type Finding = { kind: string; message: string; deviceId: number | null; device: string; interface: string; address: string; vlan: number | null; table: string; rowId: string | null };
type Check = {
  planPath: string;
  planName: string;
  planUrl: string | null;
  networkName: string;
  diagramPath: string;
  checkedAt: string | null;
  addresses: number;
  vlans: number;
  matched: number;
  differences: number;
  unseen: number;
  findings: Finding[];
  error: string;
};

/** HQ's plan, as NerdGram stores it: every cell text, with a status per row. */
const hqPlan = () => ({
  name: "HQ addressing",
  subnets: [
    { id: "s-users", prefix: "192.0.2.0/25", name: "Users", vlan: "10", vrf: "", gateway: "192.0.2.1", status: "Active" },
    { id: "s-users6", prefix: "2001:db8:10::/64", name: "Users v6", vlan: "10", vrf: "", gateway: "", status: "Active" },
    { id: "s-voice", prefix: "198.51.100.0/24", name: "Voice", vlan: "20", vrf: "", gateway: "198.51.100.1", status: "Active" },
    { id: "s-guest", prefix: "203.0.113.0/24", name: "Guest", vlan: "", vrf: "default", gateway: "", status: "Planned" },
  ],
  vlans: [
    { id: "v10", vlanId: "10", name: "USERS", status: "Active" },
    { id: "v20", vlanId: "20", name: "VOICE", status: "Active" },
    { id: "v30", vlanId: "30", name: "CAMERAS", status: "Active" },
    { id: "v40", vlanId: "40", name: "LATER", status: "Reserved" },
  ],
  hosts: [{ id: "h-sw1", address: "192.0.2.2", hostname: "sw1", device: "sw9", interface: "", status: "Active" }],
});

async function setup() {
  const core = syntheticDevice({
    sysName: "core1.example.com",
    sysObjectId: "1.3.6.1.4.1.9.1.1",
    sysDescr: "Cisco IOS Software, Version 15.2",
    interfaces: [
      { ifIndex: 1, name: "Gi0/1", ip: "192.0.2.1", mask: "255.255.255.128", ipv6: "2001:db8:10::1/64" },
      { ifIndex: 2, name: "Vlan20", ip: "198.51.100.10", mask: "255.255.255.0" },
      { ifIndex: 3, name: "Gi0/3", ip: "203.0.113.5", mask: "255.255.255.0", vrf: "Guest" },
    ],
    vlans: {
      list: [
        { id: 1, name: "default" },
        { id: 10, name: "users" },
        { id: 20, name: "PHONES" },
        { id: 99, name: "ROGUE" },
      ],
      ports: [],
    },
  });
  const sw = syntheticDevice({
    sysName: "sw1.example.com",
    sysObjectId: "1.3.6.1.4.1.9.1.1",
    sysDescr: "Cisco IOS Software, Version 15.2",
    interfaces: [{ ifIndex: 1, name: "Gi0/1", ip: "192.0.2.2", mask: "255.255.255.128" }],
  });
  const agents: Record<string, FakeAgent> = { "192.0.2.1": core, "192.0.2.2": sw };
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
  nerdgram = await listenFakeNerdgram({ [TOKEN]: "read-write" });
  const admin = await adminAgent(test);
  const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: core.community } });
  const network = (await admin.post("/api/networks").send({ name: "HQ", targets: "192.0.2.1, 192.0.2.2", snmpCredentialIds: [cred.body.credential.id] })).body.network.id as number;
  await admin.post(`/api/networks/${network}/scan`).send();
  await test.ctx.discovery.idle();
  const body = { name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, baselineKeep: 0, tagFacts: [], cableCheck: false };
  const created = await admin.post("/api/nerdgram").send(body);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.consumer.id as number;
  const devices = (await admin.get(`/api/devices?networkId=${network}`)).body.items as { id: number; name: string }[];
  const deviceId = (name: string) => devices.find((device) => device.name.startsWith(name))!.id;
  return { admin, id, body, network, deviceId };
}

const EXPECTED = [
  ["vrf", "core1 Gi0/3: 203.0.113.5/24 is in VRF Guest, but the plan puts 203.0.113.0/24 in the global table."],
  ["gateway", "The plan's gateway 198.51.100.1 of 198.51.100.0/24 is on no interface NerdPoll found, though the subnet is in use."],
  ["gateway", "core1 Vlan20: 198.51.100.10 is not the gateway of 198.51.100.0/24. The plan's gateway is 198.51.100.1."],
  ["host", "192.0.2.2 is planned on sw9 but is on sw1 Gi0/1."],
  ["vlan-missing", "VLAN 99 (ROGUE) is on core1 but is not in the plan."],
  ["vlan-name", "VLAN 20 is named PHONES on core1 and VOICE in the plan."],
  ["unseen", "VLAN 30 (CAMERAS) is Active in the plan, but no switch NerdPoll read has it."],
];

describe("IP and VLAN plans checked after each sync (#130)", () => {
  it("compares each linked plan with what is in use, keeps the result, and shows it to anyone signed in", async () => {
    const { admin, id, deviceId } = await setup();
    nerdgram!.state.ipPlans.set(PLAN, hqPlan());

    // The diagram links no plan, and the connection names none: no check, nothing said.
    const sync = async () => (await admin.post(`/api/nerdgram/${id}/sync`).send({})).body.results as Result[];
    let results = await sync();
    expect(results[0]!.message).toMatch(/^Sent 2 devices\./);
    expect(results[0]!.message).not.toContain("IP plan");
    expect(nerdgram!.state.calls.filter((call) => call.url.includes("/ipplans/"))).toHaveLength(0);

    nerdgram!.state.linkedPlans.set(DIAGRAM, [PLAN]);
    results = await sync();
    expect(results[0]!.message).toContain(` IP plan ${PLAN}: 5 addresses and 4 VLANs compared, 6 differences, 1 planned but not seen.`);
    expect(results[0]!.plans).toEqual({ plans: 1, addresses: 5, vlans: 4, matched: 4, differences: 6, unseen: 1 });
    // NerdPoll only reads the plan: one GET, nothing written.
    const planCalls = nerdgram!.state.calls.filter((call) => call.url.includes("/ipplans/"));
    expect(planCalls.map((call) => [call.method, call.url])).toEqual([["GET", `/api/v1/ipplans/content?path=${encodeURIComponent(PLAN)}`]]);

    // Anyone signed in reads it, without NerdGram's address or the token; an administrator also gets the plan's link.
    const viewer = await userAgent(test!, admin);
    const listed = await viewer.agent.get("/api/nerdgram/ipplans");
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).not.toContain(nerdgram!.url);
    expect(JSON.stringify(listed.body)).not.toContain(TOKEN);
    const [check] = listed.body.items as Check[];
    expect(check).toMatchObject({ diagramPath: DIAGRAM, planPath: PLAN, planName: "HQ addressing", planUrl: null, networkName: "HQ", addresses: 5, vlans: 4, differences: 6, unseen: 1, error: "" });
    expect(Date.parse(check!.checkedAt!)).not.toBeNaN();
    expect(check!.findings.map((finding) => [finding.kind, finding.message])).toEqual(EXPECTED);
    const core = deviceId("core1");
    expect(check!.findings[0]).toMatchObject({ deviceId: core, interface: "Gi0/3", address: "203.0.113.5/24", vrf: "Guest", table: "subnets", rowId: "s-guest" });
    expect(check!.findings[3]).toMatchObject({ deviceId: deviceId("sw1"), table: "hosts", rowId: "h-sw1" });
    expect(check!.findings[6]).toMatchObject({ deviceId: null, vlan: 30, table: "vlans", rowId: "v30" });
    const asAdmin = (await admin.get("/api/nerdgram/ipplans")).body.items as Check[];
    expect(asAdmin[0]!.planUrl).toBe(`${nerdgram!.url}/tools/ipplans/edit/Plans/HQ.ipplan.json`);

    // A device's page: only the findings about it.
    const forCore = (await viewer.agent.get(`/api/nerdgram/ipplans?deviceId=${core}`)).body.items as Check[];
    expect(forCore[0]!.findings.map((finding) => finding.kind)).toEqual(["vrf", "gateway", "vlan-missing", "vlan-name"]);
    const forSwitch = (await viewer.agent.get(`/api/nerdgram/ipplans?deviceId=${deviceId("sw1")}`)).body.items as Check[];
    expect(forSwitch[0]!.findings.map((finding) => finding.kind)).toEqual(["host"]);
    expect((await viewer.agent.get("/api/nerdgram/ipplans?deviceId=9999")).status).toBe(404);
    expect((await viewer.agent.get("/api/nerdgram/ipplans?network=1")).status).toBe(400);

    // Check IP plans now is for administrators.
    expect((await viewer.agent.post(`/api/nerdgram/${id}/ipplans/check`).send({})).status).toBe(403);
  });

  it("tells webhooks of each difference the check before did not have, once", async () => {
    const { admin, id, network } = await setup();
    nerdgram!.state.ipPlans.set(PLAN, hqPlan());
    nerdgram!.state.linkedPlans.set(DIAGRAM, [PLAN]);
    const notify = vi.spyOn(test!.ctx.webhooks, "notify");
    const told = () =>
      notify.mock.calls
        .flatMap(([batch]) => batch.events)
        .filter((event) => event.event === "ipplan.differs")
        .map((event) => [event.subject, event.device?.name ?? ""]);
    await admin.post(`/api/nerdgram/${id}/sync`).send({});
    // Differences only: a planned VLAN not seen is no difference.
    expect(told()).toEqual([
      ["203.0.113.5/24", "core1"],
      ["198.51.100.1", ""],
      ["198.51.100.10/24", "core1"],
      ["192.0.2.2", "sw1"],
      ["VLAN 99", "core1"],
      ["VLAN 20", "core1"],
    ]);
    const first = notify.mock.calls.find(([batch]) => batch.events.some((event) => event.event === "ipplan.differs"))![0];
    expect(first.network).toEqual({ id: network, name: "HQ" });
    expect(first.events[0]!.text).toBe(`Main: HQ addressing: ${EXPECTED[0]![1]}`);
    expect(first.events[0]!.device).toMatchObject({ name: "core1", address: "192.0.2.1" });

    // The same differences again: nothing new to tell.
    notify.mockClear();
    await admin.post(`/api/nerdgram/${id}/ipplans/check`).send({});
    expect(told()).toEqual([]);

    // Someone adds VLAN 99 to the plan and halves the Voice subnet: 99 is fixed, and Vlan20's prefix length is new.
    // The host row now names core1: the same finding, reworded, so it is not told again.
    const plan = hqPlan();
    plan.vlans.push({ id: "v99", vlanId: "99", name: "ROGUE", status: "Active" });
    plan.subnets[2]!.prefix = "198.51.100.0/25";
    plan.hosts[0]!.device = "core1";
    nerdgram!.state.ipPlans.set(PLAN, plan);
    const checked = await admin.post(`/api/nerdgram/${id}/ipplans/check`).send({});
    expect(checked.status, JSON.stringify(checked.body)).toBe(200);
    expect(checked.body.results[0]).toMatchObject({ networkName: "HQ", ok: true, plans: { differences: 6 } });
    expect(told()).toEqual([["198.51.100.10/24", "core1"]]);
    const findings = checked.body.items[0].findings as Finding[];
    expect(findings.find((finding) => finding.kind === "prefix-length")!.message).toBe("core1 Vlan20: 198.51.100.10/24 is a /24, but the plan subnet 198.51.100.0/25 is a /25.");
    expect(findings.find((finding) => finding.kind === "host")!.message).toBe("192.0.2.2 is planned on core1 but is on sw1 Gi0/1.");
  });

  it("records in change history what a check found and cleared, after a baseline (#256)", async () => {
    const { admin, id, network } = await setup();
    nerdgram!.state.ipPlans.set(PLAN, hqPlan());
    nerdgram!.state.linkedPlans.set(DIAGRAM, [PLAN]);
    const history = async () => ((await admin.get(`/api/changes?networkId=${network}&kind=ipplan_differs,ipplan_cleared`)).body.items as { kind: string; deviceName: string; subject: string; description: string; source: string }[]);
    const check = async () => expect((await admin.post(`/api/nerdgram/${id}/ipplans/check`).send({})).status).toBe(200);
    await admin.post(`/api/nerdgram/${id}/sync`).send({});
    expect(await history()).toEqual([]);

    const fixed = hqPlan();
    fixed.vlans.push({ id: "v99", vlanId: "99", name: "ROGUE", status: "Active" });
    nerdgram!.state.ipPlans.set(PLAN, fixed);
    await check();
    expect(await history()).toEqual([expect.objectContaining({ kind: "ipplan_cleared", deviceName: "core1.example.com", subject: "VLAN 99", source: "check", description: expect.stringContaining("IP plan difference cleared: VLAN 99 (ROGUE) is on core1") })]);

    // The plan cannot be read: nothing is cleared. Then the VLAN is gone from it.
    nerdgram!.state.ipPlans.delete(PLAN);
    await admin.post(`/api/nerdgram/${id}/ipplans/check`).send({});
    expect(await history()).toHaveLength(1);
    nerdgram!.state.ipPlans.set(PLAN, hqPlan());
    await check();
    await check();
    expect((await history()).map((row) => row.description)).toEqual(["differs from the IP plan: VLAN 99 (ROGUE) is on core1 but is not in the plan.", expect.any(String)]);
    // The assistant has the kinds too.
    expect(test!.ctx.changes.list({ kinds: ["ipplan_differs"] }, 0, 10).summary).toBe("1 IP plan difference found");
  });

  it("uses the connection's own plans for a diagram that links none, keeps the last result when a read fails, and can be turned off", async () => {
    const { admin, id, body } = await setup();
    nerdgram!.state.ipPlans.set(PLAN, hqPlan());
    const save = async (patch: Record<string, unknown>) => {
      const res = await admin.put(`/api/nerdgram/${id}`).send({ ...body, token: undefined, ...patch });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.consumer as { planCheck: boolean; ipPlans: string[] };
    };

    // Check IP plans now needs a diagram NerdGram holds.
    expect((await admin.post(`/api/nerdgram/${id}/ipplans/check`).send({})).body.error).toBe("NerdGram has no diagram from this connection yet. Sync it first.");
    await admin.post(`/api/nerdgram/${id}/sync`).send({});
    let checked = (await admin.post(`/api/nerdgram/${id}/ipplans/check`).send({})).body as { results: Result[]; items: Check[] };
    expect(checked.results[0]).toMatchObject({ ok: true, message: "No IP plan: the diagram links none in NerdGram, and the connection names none." });

    expect(await save({ ipPlans: [PLAN, PLAN, "Plans/Other.ipplan.json"] })).toMatchObject({ planCheck: true, ipPlans: [PLAN, "Plans/Other.ipplan.json"] });
    for (const bad of ["Plans/HQ.cablemap.json", "../HQ.ipplan.json", "Plans/H\u0007Q.ipplan.json"]) {
      expect((await admin.put(`/api/nerdgram/${id}`).send({ ...body, ipPlans: [bad] })).status).toBe(400);
    }
    checked = (await admin.post(`/api/nerdgram/${id}/ipplans/check`).send({})).body;
    expect(checked.results[0]!.ok).toBe(false);
    expect(checked.results[0]!.message).toBe(
      `IP plan ${PLAN}: 5 addresses and 4 VLANs compared, 6 differences, 1 planned but not seen. Could not check IP plan Plans/Other.ipplan.json: NerdGram has no IP and VLAN plan Plans/Other.ipplan.json.`,
    );
    expect(checked.items.map((item) => [item.planPath, item.error, item.checkedAt === null])).toEqual([
      [PLAN, "", false],
      ["Plans/Other.ipplan.json", "NerdGram has no IP and VLAN plan Plans/Other.ipplan.json.", true],
    ]);

    // A NerdGram without the tags route links no plan: the connection's own plans are still checked.
    nerdgram!.state.readsTags = false;
    checked = (await admin.post(`/api/nerdgram/${id}/ipplans/check`).send({})).body;
    expect(checked.results[0]!.message).toMatch(new RegExp(`^IP plan ${PLAN}: 5 addresses`));
    nerdgram!.state.readsTags = true;

    // The plan is gone: the last result is kept, with why the next read failed.
    nerdgram!.state.ipPlans.delete(PLAN);
    await save({ ipPlans: [PLAN] });
    checked = (await admin.post(`/api/nerdgram/${id}/ipplans/check`).send({})).body;
    expect(checked.items).toHaveLength(1);
    expect(checked.items[0]).toMatchObject({ planPath: PLAN, differences: 6, error: `NerdGram has no IP and VLAN plan ${PLAN}.` });
    expect(checked.items[0]!.findings).toHaveLength(7);

    // A NerdGram from before the plan route answers it as an unknown route: NerdPoll says to update it.
    nerdgram!.state.readsPlans = false;
    checked = (await admin.post(`/api/nerdgram/${id}/ipplans/check`).send({})).body;
    expect(checked.items[0]).toMatchObject({ planPath: PLAN, error: "This NerdGram cannot read IP and VLAN plans. Update it to 3.2.10 or later." });
    nerdgram!.state.readsPlans = true;

    // A plan the diagram links wins over the connection's, and a plan no longer used keeps no result.
    nerdgram!.state.ipPlans.set("Plans/Linked.ipplan.json", { name: "Linked", subnets: [], vlans: [], hosts: [] });
    nerdgram!.state.linkedPlans.set(DIAGRAM, ["Plans/Linked.ipplan.json"]);
    checked = (await admin.post(`/api/nerdgram/${id}/ipplans/check`).send({})).body;
    expect(checked.items.map((item) => item.planPath)).toEqual(["Plans/Linked.ipplan.json"]);
    expect(checked.items[0]!.findings.filter((finding) => finding.kind === "no-subnet")).toHaveLength(5);

    // Turned off: no check after a sync, and Check IP plans now says so.
    expect(await save({ planCheck: false })).toMatchObject({ planCheck: false });
    const before = nerdgram!.state.calls.filter((call) => call.url.includes("/ipplans/")).length;
    const results = (await admin.post(`/api/nerdgram/${id}/sync`).send({})).body.results as Result[];
    expect(results[0]!.message).not.toContain("IP plan");
    expect(nerdgram!.state.calls.filter((call) => call.url.includes("/ipplans/")).length).toBe(before);
    const off = await admin.post(`/api/nerdgram/${id}/ipplans/check`).send({});
    expect(off.status).toBe(409);
    expect(off.body.error).toBe("Check IP plans is turned off for this connection. Edit it to turn it on.");
  });
});
