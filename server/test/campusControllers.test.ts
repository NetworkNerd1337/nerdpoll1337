// Juniper Mist, Aruba Central, and Catalyst Center (#307): the one POST that signs in, and each collector against
// fakeCampusControllers.ts, by itself and through a scan. No test contacts a real controller.
import { once } from "node:events";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { httpsSignIn } from "../src/controllers/http.js";
import { ARUBA_CENTRAL_CALLS } from "../src/controllers/arubaCentral.js";
import { CATALYST_CENTER_CALLS } from "../src/controllers/catalystCenter.js";
import { MIST_CALLS } from "../src/controllers/mist.js";
import type { ControllerDevice } from "../src/controllers/model.js";
import { openController, type ControllerCredential } from "../src/controllers/open.js";
import { REGION_HOSTS, type ControllerKind } from "../src/controllers/products.js";
import { SIGN_INS } from "../src/controllers/signIn.js";
import { makeCertificate } from "./certs.js";
import { arubaMac, catalystMac, LAB_ARUBA_CLIENT, LAB_ARUBA_SECRET, LAB_ARUBA_URL, LAB_CAMPUS_SECRET, LAB_CATALYST_PASSWORD, LAB_CATALYST_URL, LAB_CATALYST_USER, LAB_MIST_TOKEN, LAB_MIST_URL, mistMac } from "./fakeCampusControllers.js";
import { fakeControllers, type FakeControllers } from "./fakeControllers.js";
import { adminAgent, makeTestApp, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

type Campus = "mist" | "aruba_central" | "catalyst_center";
const CREDENTIALS: Record<Campus, { url: string; username: string; secret: string }> = {
  mist: { url: LAB_MIST_URL, username: "", secret: LAB_MIST_TOKEN },
  aruba_central: { url: LAB_ARUBA_URL, username: LAB_ARUBA_CLIENT, secret: LAB_ARUBA_SECRET },
  catalyst_center: { url: LAB_CATALYST_URL, username: LAB_CATALYST_USER, secret: LAB_CATALYST_PASSWORD },
};
const open = (fake: FakeControllers, kind: Campus, change: Partial<ControllerCredential> = {}, waits: number[] = []) =>
  openController({ id: 1, name: "Lab", kind, caCertificate: "", tlsServerName: "", ...CREDENTIALS[kind], ...change } as ControllerCredential, fake, { sleep: async (ms) => void waits.push(ms) });

/** Every scope of a product, read with its hosts. */
async function readAll(fake: FakeControllers, kind: Campus, names?: string[]) {
  const api = open(fake, kind);
  const log: string[] = [];
  const devices: ControllerDevice[] = [];
  const scopes = await api.scopes();
  for (const scope of scopes.filter((item) => !names || names.includes(item.name))) devices.push(...(await api.read(scope, { endpoints: true, log: (line) => log.push(line) })).devices);
  return { api, scopes, devices, log, of: (name: string) => devices.find((item) => item.snapshot.sysName === name)! };
}
const summary = (devices: ControllerDevice[]) => devices.map((item) => `${item.snapshot.sysName}|${item.identity.role}|${item.site}|${item.online}`);
const links = (device: ControllerDevice) => device.snapshot.neighbors.map((item) => `${item.localInterface} > ${item.remoteName || item.remoteChassisId} ${item.remoteInterface}${item.remoteControllerId ? " *" : ""}`);
const ports = (device: ControllerDevice) =>
  device.snapshot.interfaces.map((item) => `${item.name}|${item.adminStatus}|${item.operStatus}|${item.speedMbps ?? ""}|${[...item.ipv4, ...item.ipv6].map((own) => `${own.address}/${own.prefix}`).join()}|${item.switchport ? `${item.switchport.mode} ${item.switchport.accessVlan ?? item.switchport.nativeVlan ?? ""} ${item.switchport.trunkVlans?.join() ?? ""}`.trim() : ""}`);

describe("signing in for a token", () => {
  it("goes to one address for each product, once for every call, and again when the token has run out", async () => {
    const fake = fakeControllers();
    const { api } = await readAll(fake, "aruba_central");
    expect(fake.campus.signIns).toEqual(["https://sso.common.cloud.hpe.com/as/token.oauth2"]);
    fake.campus.tokensExpire = 1;
    const scopes = await api.scopes();
    expect((await api.read(scopes[0]!, { endpoints: true, log: () => {} })).devices.length).toBeGreaterThan(0);
    expect(fake.campus.signIns.length).toBe(2);

    await readAll(fake, "catalyst_center");
    expect(fake.campus.signIns.slice(2)).toEqual([`${LAB_CATALYST_URL}/dna/system/api/v1/auth/token`]);
    await readAll(fake, "mist", ["Example Campus"]);
    expect(fake.campus.signIns.length).toBe(3);
    expect(Object.keys(SIGN_INS)).toEqual(["aruba_central", "catalyst_center", "vcenter"]);
  });

  it("says who was refused, without the secret, and does not try a refused token for ever", async () => {
    const fake = fakeControllers();
    const said = (kind: Campus, change: Partial<ControllerCredential> = {}) => open(fake, kind, change).scopes().then(() => "", (error: Error) => error.message);
    expect(await said("aruba_central", { secret: "placeholder-wrong-secret" })).toBe("sso.common.cloud.hpe.com refused the API client (HTTP 401).");
    expect(await said("catalyst_center", { secret: "placeholder-wrong-secret" })).toBe("catalyst.example.com refused the user (HTTP 401).");
    expect(await said("mist", { secret: "placeholder-wrong-secret" })).toBe("api.mist.com refused the API token (HTTP 401).");
    fake.campus.signIns = [];
    fake.campus.tokensExpire = 99;
    expect(await said("catalyst_center")).toBe("catalyst.example.com refused the user (HTTP 401).");
    expect(fake.campus.signIns.length).toBe(2);
    const silent = openController({ id: 1, name: "Lab", kind: "catalyst_center", caCertificate: "", tlsServerName: "", ...CREDENTIALS.catalyst_center }, { get: fake.get, signIn: async () => ({ status: 200, headers: {}, body: "{}" }) });
    await expect(silent.scopes()).rejects.toThrow("catalyst.example.com signed the user in and gave no token.");
  });

  it("sends the POST only after the certificate is checked", async () => {
    const made = makeCertificate({ commonName: "catalyst.example.com", dnsNames: ["catalyst.example.com"] });
    const seen: string[] = [];
    const server = createServer({ key: made.key, cert: made.cert }, (req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => (seen.push(`${req.method} ${req.url} ${req.headers["content-length"]} ${body}`), res.end('{"Token":"t"}')));
    });
    server.on("tlsClientError", () => {});
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const url = new URL(`https://127.0.0.1:${(server.address() as AddressInfo).port}/sign-in`);
      const post = (caCertificate: string) => httpsSignIn({ url, headers: {}, caCertificate, tlsServerName: "catalyst.example.com", body: "a=1" });
      await expect(post("")).rejects.toThrow();
      expect(seen).toEqual([]);
      expect(await post(made.cert)).toMatchObject({ status: 200, body: '{"Token":"t"}' });
      expect(seen).toEqual(["POST /sign-in 3 a=1"]);
    } finally {
      server.close();
    }
  });
});

describe("the Mist collector", () => {
  it("reads an organization's gateways, switches, and access points, with ports, addresses, neighbors, and hosts", async () => {
    const fake = fakeControllers();
    const { scopes, devices, log, of } = await readAll(fake, "mist", ["Example Campus"]);
    expect(scopes.map((scope) => scope.name)).toEqual(["Example Campus", "Example Partner"]);
    expect(summary(devices)).toEqual(["mi-gw1|firewall|Headquarters|true", "mi-sw1|switch|Headquarters|true", "Lobby 2.5G AP|wireless|Headquarters|true", "mi-sw2|switch|Depot|false"]);
    expect(log).toEqual(["Example Campus: 1 device of another kind was left out."]);

    expect(of("mi-gw1")).toMatchObject({ id: `mist:${mistMac(1)}`, noun: "gateway", identity: { vendor: "Juniper Networks", platform: "Junos", osVersion: "23.4R2.13", model: "SRX320" }, snapshot: { ip: "198.51.100.193", serial: "LABMIST0001", uptimeSeconds: 86400 } });
    expect(ports(of("mi-gw1"))).toEqual(["ge-0/0/3|up|up|1000||", "ge-0/0/0|up|up|1000||", "ge-0/0/0.0||up||203.0.113.233/29|", "irb.0||up||198.51.100.193/27,2001:db8:94::1/64|"]);
    expect(ports(of("mi-sw1"))).toEqual(["ge-0/0/1|up|up|2500||", "ge-0/0/2|up|up|1000||", "ge-0/0/3|down|down|||", "ge-0/0/47|up|up|1000||", "irb.30||up||198.51.100.194/27|"]);
    expect(links(of("mi-sw1"))).toEqual(["ge-0/0/1 > Lobby 2.5G AP eth0 *", "ge-0/0/2 > printer-1 nic1", "ge-0/0/47 > mi-gw1 ge-0/0/3 *"]);
    expect(links(of("Lobby 2.5G AP"))).toEqual(["eth0 > mi-sw1 ge-0/0/1 *"]);
    expect(ports(of("Lobby 2.5G AP"))).toEqual(["eth0||up|2500||", "eth1||down|||"]);
    // An access point is no host of the switch it is on.
    expect(of("mi-sw1").clients).toEqual([
      { mac: "02:00:5e:00:97:01", ips: ["198.51.100.200"], interface: "ge-0/0/2", vlan: 30 },
      { mac: "02:00:5e:00:97:02", ips: ["198.51.100.201"], interface: "ge-0/0/2", vlan: 30 },
    ]);
  });

  it("reads one site of an organization, and keeps the devices when the ports are refused", async () => {
    const fake = fakeControllers();
    fake.campus.mist[0]!.refusePorts = true;
    const api = open(fake, "mist");
    const { chosen, unknown } = await api.choose(["example campus / depot", "Example Campus / Nowhere", "Other"], await api.scopes());
    expect(unknown).toEqual(["Example Campus / Nowhere", "Other"]);
    const log: string[] = [];
    const read = await api.read(chosen[0]!, { endpoints: false, log: (line) => log.push(line) });
    expect(summary(read.devices)).toEqual(["mi-sw2|switch|Depot|false"]);
    expect(read.scopes).toEqual(["00000000-0000-4000-8000-00000000c002"]);
    expect(log[0]).toContain("Mist does not let this token read the ports.");
    expect(fake.calls.some((call) => call.includes("wired_clients"))).toBe(false);
  });
});

describe("the Aruba Central collector", () => {
  it("reads each site's switches, gateways, and access points, a stack as one switch", async () => {
    const fake = fakeControllers();
    const { scopes, devices, log, of } = await readAll(fake, "aruba_central");
    expect(scopes.map((scope) => scope.name)).toEqual(["Plant 1", "Plant 2", "No site"]);
    expect(summary(devices)).toEqual(["ar-sw1|switch|Plant 1|true", "ar-gw1|firewall|Plant 1|true", "ar-mc1|wireless|Plant 1|true", "ar-ap1|wireless|Plant 1|true", "ar-sw2|switch|Plant 2|false", "ar-ap2|wireless||true"]);
    expect(devices.map((item) => item.noun ?? "")).toEqual(["", "gateway", "wireless controller", "", "", ""]);
    expect(log).toEqual(["Plant 1: Central does not give the neighbors of some devices.", "Plant 2: Central does not give the ports of some devices.", "Plant 2: Central does not give the VLANs of some devices.", "No site: Central does not give the neighbors of some devices."]);

    const stack = of("ar-sw1");
    expect(stack).toMatchObject({ id: "aruba_central:LABARUBA0001", mac: arubaMac(1), identity: { vendor: "HPE", platform: "ArubaOS-CX", osVersion: "FL.10.13.1000" }, snapshot: { uptimeSeconds: 7200, ip: "198.51.100.210" } });
    expect(of("ar-sw2").identity.platform).toBe("HPE ProCurve");
    expect(ports(stack)).toEqual([
      "1/1/1|up|up|2500||trunk 20 10,20",
      "1/1/2|up|up|1000||access 10",
      "2/1/1|down|down|||",
      "2/1/48|up|up|10000||",
      "lag1||up|||",
      "VLAN 10||up||198.51.100.210/28|",
    ]);
    expect(stack.snapshot.vlans).toEqual([{ id: 10, name: "Users" }, { id: 20, name: "Management" }]);
    expect(links(stack)).toEqual(["1/1/1 > ar-ap1 eth0 *", "1/1/2 > lobby-tv port-1", "2/1/48 > ar-gw1 GE0/0/1 *"]);
    expect(stack.snapshot.neighbors[1]!.remoteChassisId).toBe("02:00:5e:00:99:08");
    // A neighbor on another member of the stack is the stack. A wireless client is no neighbor.
    expect(links(of("ar-ap1"))).toEqual(["eth0 > ar-sw1 1/1/1 *"]);
    expect(links(of("ar-gw1"))).toEqual(["GE0/0/1 > ar-sw1 2/1/48 *"]);
    expect(ports(of("ar-gw1"))).toEqual(["GE0/0/1|up|up|1000||", "VLAN 10|up|up||198.51.100.209/28|"]);
    expect(stack.clients).toEqual([{ mac: "02:00:5e:00:97:12", ips: ["198.51.100.220"], interface: "1/1/2", vlan: 10 }]);
    // The account's lists are read once, however many sites there are.
    expect(fake.calls.filter((call) => call.includes("/v1/aps?")).length).toBe(1);
  });
});

describe("the Catalyst Center collector", () => {
  it("reads the inventory with ports and the topology's links, each device in its site", async () => {
    const fake = fakeControllers();
    const { scopes, devices, log, of } = await readAll(fake, "catalyst_center");
    expect(scopes.map((scope) => scope.name)).toEqual(["Campus East/Building A", "Campus East/Building A/Floor 2", "No site"]);
    expect(summary(devices)).toEqual([
      "cc-core1.example.com|switch|Campus East/Building A|true",
      "cc-acc1|switch|Campus East/Building A|true",
      "cc-wlc1|wireless|Campus East/Building A|true",
      "cc-ap1|wireless|Campus East/Building A/Floor 2|true",
      "cc-rtr1|router||false",
    ]);
    expect(devices.map((item) => item.noun ?? "")).toEqual(["", "", "wireless controller", "", "router"]);
    expect(log).toEqual([]);
    const access = of("cc-acc1");
    expect(access).toMatchObject({ mac: catalystMac(2), identity: { vendor: "Cisco", platform: "Cisco IOS-XE", osVersion: "17.12.4", model: "C9300-48U" }, snapshot: { serial: "LABCATC0002", ip: "203.0.113.250" } });
    // A trunk says no more than that it is one, so no VLANs are shown for it.
    expect(ports(access)).toEqual(["GigabitEthernet1/0/1|up|up|1000||access 30", "GigabitEthernet1/0/2|up|up|1000||access 40", "GigabitEthernet1/0/3|down|down|||", "TenGigabitEthernet1/1/1|up|up|10000||"]);
    expect(links(access)).toEqual(["TenGigabitEthernet1/1/1 > cc-core1.example.com TwentyFiveGigE1/0/1 *", "GigabitEthernet1/0/1 > cc-ap1 GigabitEthernet0 *", "GigabitEthernet1/0/3 > unmanaged-sw "]);
    // The cloud is no neighbor, and neither is an access point over the air.
    expect(links(of("cc-core1.example.com"))).toEqual(["TwentyFiveGigE1/0/1 > cc-acc1 TenGigabitEthernet1/1/1 *"]);
    expect(links(of("cc-wlc1"))).toEqual([]);
    expect(of("cc-ap1").mac).toBe(catalystMac(68));
    expect(access.clients).toEqual([{ mac: "02:00:5e:00:97:21", ips: ["203.0.113.246", "2001:db8:97::21"], interface: "GigabitEthernet1/0/2", vlan: 40 }]);
  });

  it("finds each device's site also when an area does not say what is below it, and does without on an older release", async () => {
    const fake = fakeControllers();
    const asked = () => fake.calls.filter((call) => call.includes("assignedToSite")).length;
    await readAll(fake, "catalyst_center");
    expect(asked()).toBe(2);
    fake.campus.catalyst.includesBelow = false;
    fake.calls.length = 0;
    expect((await readAll(fake, "catalyst_center")).of("cc-ap1").site).toBe("Campus East/Building A/Floor 2");
    expect(asked()).toBe(4);

    fake.campus.catalyst.sites = null;
    fake.campus.catalyst.clients = null;
    const { scopes, devices, log } = await readAll(fake, "catalyst_center");
    expect(scopes.map((scope) => scope.name)).toEqual(["No site"]);
    expect(devices.length).toBe(5);
    expect(log).toEqual([expect.stringContaining("does not say which site a device is in"), "No site: Catalyst Center does not give the wired hosts. It needs release 2.3.7 or later."]);
  });

  it("takes a site, or an area above it", async () => {
    const api = open(fakeControllers(), "catalyst_center");
    const scopes = await api.scopes();
    const names = async (...lines: string[]) => (await api.choose(lines, scopes)).chosen.map((scope) => scope.name);
    expect(await names("global/campus east")).toEqual(["Campus East/Building A", "Campus East/Building A/Floor 2"]);
    expect(await names("Campus East/Building A/Floor 2")).toEqual(["Campus East/Building A/Floor 2"]);
    expect((await api.choose(["Campus Ea"], scopes)).unknown).toEqual(["Campus Ea"]);
  });
});

describe("credentials and networks of the three", () => {
  it("stores what is read, only by the listed calls, and no secret", async () => {
    const fake = fakeControllers();
    test = await makeTestApp({ controllerGet: fake.get, controllerSignIn: fake.signIn });
    const admin = await adminAgent(test);
    const calls: Record<Campus, Record<string, string>> = { mist: MIST_CALLS, aruba_central: ARUBA_CENTRAL_CALLS, catalyst_center: CATALYST_CENTER_CALLS };
    const tested = { mist: "Signed in to Juniper Mist at api.mist.com. The token can read 2 organizations: Example Campus, Example Partner.", aruba_central: "Signed in to Aruba Central at us5.api.central.arubanetworks.com. The client can read 3 sites: Plant 1, Plant 2, No site.", catalyst_center: "Signed in to Catalyst Center at catalyst.example.com. The user can read 3 sites: Campus East/Building A, Campus East/Building A/Floor 2, No site." };
    const logged = { mist: ["Example Campus: 4 devices (1 gateway, 2 switches, 1 access point), 1 offline.", "Example Partner: could not be read: api.mist.com does not let the API token read this (HTTP 403).", "Endpoints: 2 endpoints"], aruba_central: ["Plant 1: 4 devices (1 switch, 1 gateway, 1 wireless controller, 1 access point).", "Done: 3 sites of 3 read, 6 devices, 6 new."], catalyst_center: ["Campus East/Building A: 3 devices (2 switches, 1 wireless controller).", "Done: 3 sites of 3 read, 5 devices, 5 new."] };
    let logs = "";
    for (const kind of ["mist", "aruba_central", "catalyst_center"] as const) {
      const { url, username, secret } = CREDENTIALS[kind];
      const created = await admin.post("/api/credentials").send({ kind, name: kind, url, ...(username ? { username } : {}), secrets: { secret } });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body.credential).toMatchObject({ kind, username, controller: { url }, has: { secret: true } });
      const id = created.body.credential.id as number;
      expect((await admin.post(`/api/credentials/${id}/test`).send({})).body).toMatchObject({ ok: true, message: tested[kind] });
      const moved = await admin.put(`/api/credentials/${id}`).send({ kind, name: kind, url: kind === "catalyst_center" ? "https://elsewhere.example.net" : `https://${REGION_HOSTS[kind][1]}`, ...(username ? { username } : {}), secrets: {} });
      expect(moved.status).toBe(400);
      expect(moved.body.error).toMatch(/Enter the (API token|client secret|password) again/);

      const network = (await admin.post("/api/networks").send({ name: kind, kind, cloudCredentialId: id, collectEndpoints: true })).body.network;
      fake.calls.length = 0;
      const { run } = (await admin.post(`/api/networks/${network.id}/scan`).send()).body;
      await test.ctx.discovery.idle();
      const log = (await admin.get(`/api/scans/${run.id}`)).body.log as string;
      for (const line of logged[kind]) expect(log).toContain(line);
      logs += log;
      const known = Object.values(calls[kind]).map((path) => new RegExp(`^${path.replace(/\{\w+\}/g, "[^/]+")}$`));
      expect(fake.calls.map((call) => call.slice(call.indexOf("/")).split("?")[0]!).filter((path) => !known.some((pattern) => pattern.test(path)))).toEqual([]);
    }
    const devices = (await admin.get("/api/devices?pageSize=200&sort=name")).body.items as { id: number; name: string; polledVia: string; site: string }[];
    expect(devices.length).toBe(15);
    const linked = async (name: string) => (await admin.get(`/api/devices/${devices.find((item) => item.name === name)!.id}`)).body.links as { remoteDeviceId: number | null; remoteName: string }[];
    expect((await linked("mi-sw1")).filter((item) => item.remoteDeviceId !== null).map((item) => item.remoteName).sort()).toEqual(["Lobby 2.5G AP", "mi-gw1"]);
    expect((await linked("ar-sw1")).filter((item) => item.remoteDeviceId !== null).length).toBe(2);
    expect((await linked("cc-acc1")).filter((item) => item.remoteDeviceId !== null).length).toBe(2);

    const tables = test.ctx.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'");
    const everything = tables.map((table) => JSON.stringify(test!.ctx.db.all(`SELECT * FROM "${table.name}"`))).join("\n") + logs;
    for (const secret of [LAB_CAMPUS_SECRET, LAB_MIST_TOKEN, LAB_ARUBA_SECRET, LAB_CATALYST_PASSWORD, "placeholder-token-"]) expect(everything).not.toContain(secret);

    // A site that no longer has a device, and so is no longer listed, is read in full too: what was in it is gone.
    fake.campus.aruba.switches = fake.campus.aruba.switches.filter((item) => item.siteName !== "Plant 2");
    const aruba = (await admin.get("/api/networks")).body.items.find((item: { kind: ControllerKind }) => item.kind === "aruba_central");
    await admin.post(`/api/networks/${aruba.id}/scan`).send();
    await test.ctx.discovery.idle();
    expect((await admin.get(`/api/devices?networkId=${aruba.id}&pageSize=200`)).body.items.map((item: { name: string }) => item.name)).not.toContain("ar-sw2");
  }, 30_000);

  it("refuses a region, a client ID, or a user name that cannot be one", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const status = async (body: Record<string, unknown>) => (await admin.post("/api/credentials").send({ name: "X", ...body })).status;
    expect(await status({ kind: "mist", url: "https://api.example.com", secrets: { secret: LAB_MIST_TOKEN } })).toBe(400);
    expect(await status({ kind: "aruba_central", url: LAB_ARUBA_URL, username: "has a space", secrets: { secret: LAB_ARUBA_SECRET } })).toBe(400);
    expect(await status({ kind: "aruba_central", url: LAB_ARUBA_URL, username: LAB_ARUBA_CLIENT, secrets: {} })).toBe(400);
    expect(await status({ kind: "catalyst_center", url: LAB_CATALYST_URL, username: "a:b", secrets: { secret: "placeholder" } })).toBe(400);
    expect(await status({ kind: "catalyst_center", url: "http://catalyst.example.com", username: "a", secrets: { secret: "placeholder" } })).toBe(400);
  });
});
