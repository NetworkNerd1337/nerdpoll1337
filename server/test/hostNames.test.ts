// Unknown hosts without AI (#259), and their names from NerdGram's IP plans (#260): the list, a name given by hand or
// taken from a plan, where it shows, and that no model is asked about such a host. The provider is fakeAi.ts on
// 127.0.0.1, and NerdGram is fakeNerdgram.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { httpAiFactory } from "../src/ai/http.js";
import { careful, FakeAi } from "./fakeAi.js";
import { listenFakeNerdgram } from "./fakeNerdgram.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

type Agent = Awaited<ReturnType<typeof adminAgent>>;
type Body = Record<string, any>;

const COMMUNITY = "placeholder-community";
const TOKEN = "ngp_placeholder_token_for_host_names";
const SWITCH = "192.0.2.31";
const PRINTER = "192.0.2.131";
const CAMERA = "192.0.2.132";
const DOOR = "192.0.2.133";
const NAS = "192.0.2.134";
const PLAN = "Plans/HQ.ipplan.json";
const OTHER = "Plans/Printers.ipplan.json";
const macs: Record<string, string> = { [PRINTER]: "00:00:5e:00:53:01", [CAMERA]: "00:00:5e:00:53:02", [DOOR]: "00:00:5e:00:53:03", [NAS]: "00:00:5e:00:53:04" };

const row = (address: string, hostname: string, more: Body = {}): Body => ({ id: `h-${address}`, address, vrf: "", hostname, device: "", interface: "", role: "", status: "Active", mac: "", notes: "", ...more });
const plan = (name: string, hosts: Body[]) => ({ name, subnets: [], vlans: [], hosts });

describe("naming unknown hosts", () => {
  const fake = new FakeAi({});
  let at: Awaited<ReturnType<FakeAi["listen"]>>;
  let nerdgram: Awaited<ReturnType<typeof listenFakeNerdgram>>;
  let test: TestApp;
  let admin: Agent;
  let viewer: Agent;
  let networkId: number;
  let consumerId: number;

  const connection = () => ({ name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, baselineKeep: 0, tagFacts: [], cableCheck: false, ipPlans: [PLAN, OTHER], autoSync: false });
  const hosts = async (query = ""): Promise<Body> => {
    const response = await viewer.get(`/api/ai/hosts${query}`);
    expect(response.status, response.text).toBe(200);
    return response.body;
  };
  const host = async (address: string): Promise<Body> => (await hosts()).items.find((item: Body) => item.address === address);
  const name = async (body: Body, status = 200): Promise<Body> => {
    const response = await admin.put("/api/ai/hosts/name").send({ networkId, ...body });
    expect(response.status, response.text).toBe(status);
    return response.body;
  };
  const take = async (body: Body, status = 200): Promise<Body> => {
    const response = await admin.post("/api/ai/hosts/planned").send(body);
    expect(response.status, response.text).toBe(status);
    return response.body;
  };
  const forget = async (address: string) => expect((await admin.delete(`/api/ai/identities/${(await host(address)).identity.id}`).send()).status).toBe(200);
  const drawn = async (address: string): Promise<Body | undefined> =>
    (await viewer.get(`/api/networks/${networkId}/topology`)).body.links.map((link: Body) => link.b.external).find((end: Body) => end?.address === address)?.identified;
  const check = async (plans: Record<string, Body>) => {
    nerdgram.state.ipPlans.clear();
    for (const [path, document] of Object.entries(plans)) nerdgram.state.ipPlans.set(path, document as never);
    const response = await admin.post(`/api/nerdgram/${consumerId}/ipplans/check`).send({});
    expect(response.status, response.text).toBe(200);
  };
  const audits = async (action: string): Promise<Body[]> => (await admin.get(`/api/audit?search=${action}&pageSize=100`)).body.items;

  beforeAll(async () => {
    at = await fake.listen();
    fake.answer = careful;
    nerdgram = await listenFakeNerdgram({ [TOKEN]: "read-write" });
    const addresses = Object.entries(macs);
    const agents = {
      [SWITCH]: syntheticDevice({
        sysName: "edge-sw31.example.com",
        sysObjectId: "1.3.6.1.4.1.9.1.2494",
        sysDescr: "Cisco IOS Software, Version 17.9.4",
        community: COMMUNITY,
        interfaces: [...addresses.map((_, index) => ({ ifIndex: index + 1, name: `Gi1/0/${index + 1}` })), { ifIndex: 100, name: "Vlan10", ip: SWITCH, mac: "00:00:5e:00:53:31" }],
        vlans: { list: [{ id: 10, name: "USERS" }], ports: addresses.map((_, index) => ({ ifIndex: index + 1, access: 10 })) },
        fdb: { mib: "qbridge", entries: addresses.map(([, mac], index) => ({ ifIndex: index + 1, mac, vlan: 10 })) },
        arp: addresses.map(([ip, mac]) => ({ ifIndex: 100, ip, mac })),
      }),
    };
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents), aiApi: httpAiFactory({ hosts: at.hosts, sleep: async () => undefined }) });
    admin = await adminAgent(test);
    ({ agent: viewer } = await userAgent(test, admin));
    const snmp = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id;
    networkId = (await admin.post("/api/networks").send({ name: "HQ", targets: SWITCH, snmpCredentialIds: [snmp], snmpTimeoutMs: 250, collectEndpoints: true, crawlNeighbors: false })).body.network.id;
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test.ctx.discovery.idle();
    const created = await admin.post("/api/nerdgram").send(connection());
    expect(created.status, created.text).toBe(201);
    consumerId = created.body.consumer.id;
    expect((await admin.post(`/api/nerdgram/${consumerId}/sync`).send({})).status).toBe(200);
  }, 60_000);
  afterAll(async () => {
    await test.close();
    await Promise.all([at.close(), nerdgram.close()]);
  });

  it("lists the hosts with AI never set up, and draws one an administrator named, saying who named it", async () => {
    expect((await viewer.get("/api/ai")).body).toMatchObject({ enabled: false, provider: null, drawAccepted: true });
    const { items, counts } = await hosts();
    expect(items.map((item: Body) => [item.address, item.connectedTo.interface, item.mac, item.identity])).toEqual(Object.entries(macs).map(([address, mac], index) => [address, `Gi1/0/${index + 1}`, mac, null]));
    expect(counts).toMatchObject({ new: 4, accepted: 0 });
    expect(await drawn(DOOR)).toBeUndefined();

    expect((await viewer.put("/api/ai/hosts/name").send({ networkId, address: DOOR, product: "Door" })).status).toBe(403);
    expect((await name({ address: DOOR }, 400)).error).toContain("Say what the host is");
    await name({ address: "192.0.2.99", product: "Door" }, 404);
    expect((await name({ address: DOOR, vendor: "Example Locks", product: "Door controller", type: "building-or-industrial" })).identity).toMatchObject({ status: "accepted", source: "person", by: "named by admin", name: "Example Locks Door controller", outdated: false });
    expect(await drawn(DOOR)).toMatchObject({ name: "Example Locks Door controller", by: "named by admin", role: "endpoint" });
    // It is no device, and no host the list lost.
    expect((await viewer.get(`/api/devices?networkId=${networkId}`)).body.total).toBe(1);
    expect((await hosts("?status=unnamed")).total).toBe(3);
    expect((await hosts("?status=accepted")).items.map((item: Body) => item.address)).toEqual([DOOR]);
    expect((await audits("host.name"))[0]).toMatchObject({ target: DOOR, detail: "Example Locks Door controller" });
    expect(fake.requests).toEqual([]);
  });

  it("refuses what needs a model while AI is off", async () => {
    for (const response of [await viewer.get(`/api/ai/preview?networkId=${networkId}&address=${DOOR}`), await admin.post("/api/ai/identify").send({ networkId })]) {
      expect(response.status).toBe(409);
      expect(response.body.error).toContain("AI identification is off");
    }
  });

  it("offers a host's name in a checked plan, and names it only once an administrator takes it", async () => {
    await check({
      [PLAN]: plan("HQ addressing", [
        row(PRINTER, "prn-lobby", { role: "Printer", interface: "eth0", mac: "0000.5e00.5301" }),
        row(CAMERA, "cam-later", { status: "Planned" }),
        row(CAMERA, "cam-old", { status: "Deprecated" }),
        row(CAMERA, "cam-kept", { status: "Reserved" }),
        row("192.0.2.200", "never-seen"),
        row(SWITCH, "polled-already"),
      ]),
    });
    expect((await host(PRINTER)).planned).toEqual([{ name: "prn-lobby", type: "printer", interface: "eth0", mac: "0000.5e00.5301", status: "Active", planPath: PLAN, planName: "HQ addressing", macDiffers: false }]);
    expect((await host(CAMERA)).planned).toEqual([]);
    expect(await drawn(PRINTER)).toBeUndefined();
    expect((await hosts("?status=planned")).items.map((item: Body) => [item.address, item.offer])).toEqual([[PRINTER, "ready"]]);
    expect((await hosts("?q=prn-lobby")).total).toBe(1);

    expect((await viewer.post("/api/ai/hosts/planned").send({})).status).toBe(403);
    await take({ host: { networkId, address: PRINTER, planPath: OTHER } }, 404);
    await take({ host: { networkId, address: PRINTER, planPath: PLAN }, q: "x" }, 400);
    expect(await take({ host: { networkId, address: PRINTER, planPath: PLAN } })).toEqual({ ok: true, taken: 1 });
    expect(await drawn(PRINTER)).toMatchObject({ name: "prn-lobby", type: "printer", source: "plan", by: "from the IP plan HQ addressing" });
    expect((await audits("host.name"))[0]).toMatchObject({ target: PRINTER, detail: "prn-lobby, from the IP plan HQ addressing" });
    // Nothing was written to NerdGram's plan.
    expect(nerdgram.state.calls.filter((call) => call.url.includes("/ipplans/") && call.method !== "GET")).toEqual([]);
  });

  it("follows the plan at the next check, keeps a name already taken, and says that they differ", async () => {
    await check({ [PLAN]: plan("HQ addressing", [row(PRINTER, "prn-reception"), row(CAMERA, "cam-1")]) });
    expect(await host(PRINTER)).toMatchObject({ planDiffers: true, offer: "", identity: { name: "prn-lobby" }, planned: [{ name: "prn-reception" }] });
    expect((await host(CAMERA)).planned).toMatchObject([{ name: "cam-1" }]);
    await check({ [PLAN]: plan("HQ addressing", [row(PRINTER, "prn-lobby")]) });
    expect(await host(PRINTER)).toMatchObject({ planDiffers: false });
    expect((await host(CAMERA)).planned).toEqual([]);
    // The type can be put right, and the name stays the plan's.
    const { identity } = await host(PRINTER);
    expect((await admin.put(`/api/ai/identities/${identity.id}`).send({ decision: "accept", vendor: "Example Print", type: "printer" })).body.identity).toMatchObject({ name: "prn-lobby", vendor: "Example Print", source: "plan" });
    await forget(PRINTER);
    expect((await audits("host.forget"))[0]).toMatchObject({ target: PRINTER, detail: "prn-lobby" });
  });

  it("takes every planned name but those seen with another MAC address or named otherwise by another plan", async () => {
    await check({
      [PLAN]: plan("HQ addressing", [row(PRINTER, "prn-lobby"), row(CAMERA, "cam-1", { mac: "00:00:5e:00:53:99" }), row(NAS, "", { device: "nas-1" })]),
      [OTHER]: plan("Printers", [row(PRINTER, "copier-2")]),
    });
    expect((await hosts()).plannedNames).toEqual({ offered: 3, ready: 1, spared: 3 });
    expect(await host(CAMERA)).toMatchObject({ offer: "mac", planned: [{ macDiffers: true }] });
    const both = await host(PRINTER);
    expect(both.offer).toBe("conflict");
    expect(both.planned.map((item: Body) => [item.planName, item.name]).toSorted()).toEqual([["HQ addressing", "prn-lobby"], ["Printers", "copier-2"]]);
    expect(await take({ networkId })).toEqual({ ok: true, taken: 1 });
    expect((await host(NAS)).identity).toMatchObject({ name: "nas-1", type: "other" });
    expect((await take({ networkId }, 409)).error).toContain("No host here");
    // Each of the others can still be taken by itself.
    expect(await take({ host: { networkId, address: PRINTER, planPath: OTHER } })).toEqual({ ok: true, taken: 1 });
    expect((await host(PRINTER)).identity).toMatchObject({ name: "copier-2", planName: "Printers" });
  });

  it("asks no model about a host named by hand or in a plan, sends no planned name, and keeps every name when AI goes off", async () => {
    expect((await admin.put("/api/ai/settings").send({ provider: "ollama", url: at.url, model: "qwen4:35b-a3b", enabled: true })).status).toBe(200);
    expect((await hosts()).toAsk).toEqual({ first: 0, again: 0 });
    for (const [address, why] of [[DOOR, "named by hand"], [PRINTER, "named from an IP plan"], [CAMERA, "has a name in the IP plan HQ addressing"]] as const) {
      const refused = await admin.post("/api/ai/identify").send({ hosts: [{ networkId, address }] });
      expect(refused.status, address).toBe(409);
      expect(refused.body.error).toContain(why);
      expect((await viewer.get(`/api/ai/preview?networkId=${networkId}&address=${address}`)).text).not.toMatch(/cam-1|copier-2|prn-lobby|Door controller/);
    }
    // Named while a run was under way: the answer that comes later changes nothing.
    test.ctx.aiStore.put({ networkId, address: DOOR }, null, { cluesHash: "x", provider: "Ollama", model: "m" });
    expect((await host(DOOR)).identity).toMatchObject({ source: "person", status: "accepted", name: "Example Locks Door controller" });
    // The plan no longer names the camera, so it is a model's to look at again.
    await check({ [PLAN]: plan("HQ addressing", []), [OTHER]: plan("Printers", []) });
    expect((await hosts()).toAsk.first).toBe(1);
    expect((await admin.post("/api/ai/identify").send({ networkId })).status).toBe(202);
    await test.ctx.ai.idle();
    expect(fake.questions()).toHaveLength(1);
    expect(JSON.stringify(fake.questions())).not.toMatch(/cam-1|copier-2|nas-1/);

    expect((await admin.delete("/api/ai/identities").send()).body).toEqual({ ok: true, forgotten: 1 });
    expect((await admin.put("/api/ai/settings").send({ enabled: false })).status).toBe(200);
    expect((await hosts()).counts).toMatchObject({ accepted: 3 });
    expect(await drawn(DOOR)).toMatchObject({ by: "named by admin" });
  });

  it("offers nothing from a plan that is no longer checked", async () => {
    await check({ [PLAN]: plan("HQ addressing", [row(CAMERA, "cam-1")]) });
    expect((await host(CAMERA)).planned).toHaveLength(1);
    expect((await admin.put(`/api/nerdgram/${consumerId}`).send({ ...connection(), planCheck: false })).status).toBe(200);
    expect((await host(CAMERA)).planned).toEqual([]);
  });
});
