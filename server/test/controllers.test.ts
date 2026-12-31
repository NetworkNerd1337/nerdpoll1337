// Networks read through a controller (#305, #306): the GET-only seam and what it does with a key, the credential, the
// collectors against the fake UniFi console and Meraki dashboard of fakeControllers.ts, and a scan end to end. No test
// contacts a real controller; the transport itself talks to a TLS server of the test's own on 127.0.0.1.
import { deviceLabel } from "../src/devices/links.js";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ControllerError, controllerReader, httpsGet, type ControllerGet } from "../src/controllers/http.js";
import { MERAKI_CALLS, merakiApi, nextPage } from "../src/controllers/meraki.js";
import { ARUBA_CENTRAL_CALLS } from "../src/controllers/arubaCentral.js";
import { CATALYST_CENTER_CALLS } from "../src/controllers/catalystCenter.js";
import { PROXMOX_CALLS } from "../src/controllers/proxmox.js";
import { VCENTER_CALLS } from "../src/controllers/vcenter.js";
import { MIST_CALLS } from "../src/controllers/mist.js";
import { SIGN_INS } from "../src/controllers/signIn.js";
import { UNIFI_CALLS, unifiApi } from "../src/controllers/unifi.js";
import { makeCertificate } from "./certs.js";
import { fakeControllers, LAB_MERAKI_KEY, LAB_MERAKI_URL, LAB_UNIFI_DEVICE_SECRET, LAB_UNIFI_KEY, LAB_UNIFI_URL, merakiMac, merakiSerial, unifiMac, type FakeControllers } from "./fakeControllers.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const quiet = { endpoints: true, log: () => {} };
const reader = (fake: FakeControllers, waits: number[] = []) => ({
  unifi: controllerReader({ base: LAB_UNIFI_URL, headers: { "x-api-key": LAB_UNIFI_KEY }, transport: fake.get }),
  meraki: controllerReader({
    base: LAB_MERAKI_URL,
    headers: { authorization: `Bearer ${LAB_MERAKI_KEY}` },
    transport: fake.get,
    sleep: async (ms) => void waits.push(ms),
  }),
});
const links = (neighbors: { protocol: string; localInterface: string; remoteName: string; remoteInterface: string; remoteChassisId: string }[]) =>
  neighbors.map((item) => `${item.protocol} ${item.localInterface} > ${item.remoteName || item.remoteChassisId} ${item.remoteInterface}`);

describe("the controller seam", () => {
  const answer = (status: number, body = "{}", headers: Record<string, string> = {}) => ({ status, body, headers });
  const read = (transport: ControllerGet, waits: number[] = []) => controllerReader({ base: "https://unifi.example.com", headers: { "x-api-key": "placeholder-key-value-0001" }, transport, sleep: async (ms) => void waits.push(ms) });

  it("waits as long as it is told to, at most a minute, and gives up after six tries", async () => {
    const waits: number[] = [];
    const answers = [answer(429, "", { "retry-after": "7" }), answer(503), answer(429, "", { "retry-after": "9999" }), answer(200, '{"ok":true}')];
    expect((await read(async () => answers.shift()!, waits).get("/x")).data).toEqual({ ok: true });
    expect(waits).toEqual([7000, 2000, 60_000]);

    let asked = 0;
    await expect(read(async () => (asked++, answer(429))).get("/x")).rejects.toThrow("unifi.example.com still says to slow down (HTTP 429).");
    expect(asked).toBe(6);
  });

  it("does not follow a redirect, nor a next page on another host", async () => {
    const asked: string[] = [];
    const transport: ControllerGet = async ({ url }) => (asked.push(url.host), answer(302, "", { location: "https://elsewhere.example.net/" }));
    await expect(read(transport).get("/x")).rejects.toThrow("redirects (HTTP 302), and NerdPoll does not follow redirects");
    await expect(read(transport).follow("https://elsewhere.example.net/next")).rejects.toThrow("NerdPoll sends the key to unifi.example.com only.");
    await expect(read(transport).get("//elsewhere.example.net/x")).rejects.toThrow("pointed to another host");
    expect(asked).toEqual(["unifi.example.com"]);
  });

  it("says what went wrong without the key", async () => {
    const said = async (transport: ControllerGet) => read(transport).get("/x").then(() => "", (error: Error) => error.message);
    const failing = (code: string) => async () => Promise.reject(Object.assign(new Error("placeholder-key-value-0001"), { code }));
    const messages = [
      await said(async () => answer(401)),
      await said(async () => answer(403)),
      await said(async () => answer(500)),
      await said(async () => answer(200, "<html>")),
      await said(failing("ECONNREFUSED")),
      await said(failing("SELF_SIGNED_CERT_IN_CHAIN")),
      await said(failing("ERR_TLS_CERT_ALTNAME_INVALID")),
    ];
    expect(messages).toEqual([
      "unifi.example.com refused the API key (HTTP 401).",
      "unifi.example.com does not let the API key read this (HTTP 403).",
      "unifi.example.com answered HTTP 500.",
      "unifi.example.com did not answer in JSON. Check the address.",
      "unifi.example.com refused the connection.",
      "unifi.example.com: its certificate is not trusted (SELF_SIGNED_CERT_IN_CHAIN). Paste it, or the CA that signed it, into the credential.",
      "unifi.example.com: its certificate is for another name. Enter that name under TLS name.",
    ]);
  });

  it("checks the certificate: a self-signed one works once it is pasted, for the name that is in it", async () => {
    const made = makeCertificate({ commonName: "unifi.local", dnsNames: ["unifi.local"] });
    const seen: { method: string; key: string; servername: string }[] = [];
    const server = createServer({ key: made.key, cert: made.cert }, (req, res) => {
      seen.push({ method: req.method ?? "", key: String(req.headers["x-api-key"]), servername: String((req.socket as { servername?: string }).servername || "") });
      res.end('{"ok":true}');
    });
    server.on("tlsClientError", () => {});
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const get = (caCertificate: string, tlsServerName: string) =>
        controllerReader({ base: `https://127.0.0.1:${(server.address() as AddressInfo).port}`, headers: { "x-api-key": "placeholder-key-value-0001" }, caCertificate, tlsServerName, transport: httpsGet }).get("/x");
      await expect(get("", "")).rejects.toThrow("its certificate is not trusted");
      await expect(get("", "unifi.local")).rejects.toThrow("its certificate is not trusted");
      await expect(get(made.cert, "")).rejects.toThrow("its certificate is for another name");
      await expect(get(made.cert, "other.local")).rejects.toThrow("its certificate is for another name");
      expect(seen).toEqual([]);
      expect((await get(made.cert, "unifi.local")).data).toEqual({ ok: true });
      expect(seen).toEqual([{ method: "GET", key: "placeholder-key-value-0001", servername: "unifi.local" }]);
    } finally {
      server.close();
    }
  });

  it("lists in the guide every call it makes, and no other", () => {
    const guide = readFileSync(new URL("../../docs/controllers.md", import.meta.url), "utf8");
    const listed = [...guide.matchAll(/^\| `GET (\/[^`]+)` \|/gm)].map((match) => match[1]!);
    expect(listed.sort()).toEqual([UNIFI_CALLS, MERAKI_CALLS, MIST_CALLS, ARUBA_CENTRAL_CALLS, CATALYST_CENTER_CALLS].flatMap((calls) => Object.values(calls)).sort());
    const hosts = readFileSync(new URL("../../docs/virtualization.md", import.meta.url), "utf8");
    expect([...hosts.matchAll(/^\| `GET (\/[^`]+)` \|/gm)].map((match) => match[1]!).sort()).toEqual([VCENTER_CALLS, PROXMOX_CALLS].flatMap((calls) => Object.values(calls)).sort());
    // The sign-ins are the only POSTs, and the guides name each.
    expect([...(guide + hosts).matchAll(/one `POST` to `([^`]+)`/g)].map((match) => match[1])).toEqual(Object.values(SIGN_INS));
  });
});

describe("the UniFi collector", () => {
  const readSite = async (fake: FakeControllers, name = "Campus") => {
    const api = unifiApi(reader(fake).unifi);
    const log: string[] = [];
    const scope = (await api.scopes()).find((item) => item.name === name)!;
    const { devices, scopes } = await api.read(scope, { endpoints: true, log: (line) => log.push(line) });
    return { devices, scopes, log, of: (device: string) => devices.find((item) => item.snapshot.sysName === device)! };
  };

  it("reads each device with its ports, addresses, neighbors, and hosts", async () => {
    const fake = fakeControllers();
    const { devices, scopes, log, of } = await readSite(fake);
    expect(devices.map((item) => `${item.snapshot.sysName} ${item.identity.role} ${item.online}`)).toEqual(["ug-gw1 firewall true", "ug-sw1 switch true", "ug-ap1 wireless true", "ug-sw2 switch false", "mk-usw1 switch true"]);
    expect(scopes).toEqual(["00000000-0000-4000-8000-000000000001"]);
    expect(log).toEqual([]);

    const gateway = of("ug-gw1");
    expect(gateway).toMatchObject({ id: `unifi:${unifiMac(1)}`, site: "Campus", identity: { vendor: "Ubiquiti", platform: "UniFi", osVersion: "7.1.26" } });
    // Its LAN address, not the WAN one the console lists it by.
    expect(gateway.snapshot.ip).toBe("198.51.100.65");
    expect(gateway.snapshot.serial).toBe("02005E009001");
    expect(gateway.snapshot.interfaces.map((item) => `${item.name}|${item.alias}|${item.ipv4.map((own) => `${own.address}/${own.prefix}`).join()}`)).toEqual([
      "Port 1|Downlink to ug-sw1|",
      "Port 9|WAN|203.0.113.201/29",
      "Default||198.51.100.65/27",
      "VLAN 20|Cameras|198.51.100.97/27",
    ]);
    expect(gateway.snapshot.vlans).toEqual([{ id: 20, name: "Cameras" }]);

    const access = of("ug-sw1");
    expect(access.snapshot.interfaces.map((item) => [item.name, item.adminStatus, item.operStatus, item.speedMbps, item.memberOf ?? ""].join(" "))).toEqual([
      "Port 1 up up 1000 ",
      "Port 2 up up 1000 ",
      "Port 3 up down  ",
      "Port 4 down down  ",
      "Port 5 up up 10000 LAG 5",
      "Port 6 up up 10000 LAG 5",
      "Port 8 up up 1000 ",
      "LAG 5  up  ",
    ]);
    // Wired hosts by port. Not the wireless one, and not the access point, which is a neighbor.
    expect(access.clients).toEqual([
      { mac: "02:00:5e:00:92:01", ips: ["198.51.100.80"], interface: "Port 2", vlan: 0 },
      { mac: "02:00:5e:00:92:02", ips: ["198.51.100.100"], interface: "Port 3", vlan: 20 },
    ]);
  });

  it("names a neighbor's port even where the device gives a MAC address for it", async () => {
    const { of } = await readSite(fakeControllers());
    expect(links(of("ug-gw1").snapshot.neighbors)).toEqual(["lldp Port 1 > ug-sw1 Port 8"]);
    expect(links(of("ug-sw1").snapshot.neighbors)).toEqual([
      "lldp Port 8 > ug-gw1 Port 1",
      "lldp Port 1 > ug-ap1 eth0",
      "lldp Port 5 > mk-usw1 0/1",
      "lldp Port 2 > 02:00:5e:00:99:09 eth0",
    ]);
    expect(of("ug-sw1").snapshot.neighbors[0]!.remoteControllerId).toBe(`unifi:${unifiMac(1)}`);
    expect(of("ug-sw1").snapshot.neighbors[3]!.remoteControllerId).toBeUndefined();
  });

  it("stores what the official API says when the console refuses the port details", async () => {
    const fake = fakeControllers();
    fake.refuseDetails = true;
    const { of, log } = await readSite(fake);
    expect(log).toEqual(["Campus: the console does not give this key its port details. NerdPoll stores the ports' states, and no names, neighbors, or endpoints."]);
    expect(of("ug-sw1").snapshot).toMatchObject({ ip: "198.51.100.66", neighbors: [], interfaces: [{ name: "Port 1", operStatus: "up", speedMbps: 1000 }, { name: "Port 2", operStatus: "down", speedMbps: null }] });
    expect(["ug-gw1", "ug-sw1", "ug-ap1"].map((name) => of(name).identity.role)).toEqual(["firewall", "switch", "wireless"]);
  });

  it("does not hide a console that fails", async () => {
    const fake = fakeControllers();
    const failing: ControllerGet = async (request) => (request.url.pathname.includes("/stat/device") ? { status: 500, headers: {}, body: "" } : fake.get(request));
    const api = unifiApi(controllerReader({ base: LAB_UNIFI_URL, headers: { "x-api-key": LAB_UNIFI_KEY }, transport: failing }));
    const [site] = await api.scopes();
    await expect(api.read(site!, quiet)).rejects.toThrow(ControllerError);
  });
});

describe("the Meraki collector", () => {
  const readOrganization = async (fake: FakeControllers, only?: string[], waits: number[] = []) => {
    const api = merakiApi(reader(fake, waits).meraki);
    const log: string[] = [];
    const scope = (await api.scopes())[0]!;
    const { devices, scopes } = await api.read({ ...scope, ...(only ? { only } : {}) }, { endpoints: true, log: (line) => log.push(line) });
    return { devices, scopes, log, of: (name: string) => devices.find((item) => item.snapshot.sysName === name)! };
  };

  it("finds the next page in a Link header", () => {
    expect(nextPage('<https://api.meraki.com/api/v1/x?perPage=2>; rel=first, <https://api.meraki.com/api/v1/x?perPage=2&startingAfter=4>; rel=next')).toBe("https://api.meraki.com/api/v1/x?perPage=2&startingAfter=4");
    expect(nextPage('<https://api.meraki.com/x>; rel="prev"')).toBe("");
    expect(nextPage(undefined)).toBe("");
  });

  it("reads every page, and waits when the dashboard says to slow down", async () => {
    const fake = fakeControllers();
    fake.slowDown = 2;
    const waits: number[] = [];
    const { devices, scopes, log } = await readOrganization(fake, undefined, waits);
    expect(waits).toEqual([1000, 1000]);
    expect(devices.map((item) => `${item.snapshot.sysName} ${item.identity.role} ${item.online} ${item.site} ${item.identity.osVersion}`)).toEqual([
      "st1-mx1 firewall true Store 1 18.211",
      "st1-mx2 firewall true Store 1 18.211",
      "st1-sw1 switch true Store 1 16.8",
      "st1-ap1 wireless true Store 1 30.7",
      "st2-mx1 firewall false Store 2 ",
    ]);
    expect(scopes).toEqual(["L_900001", "N_900002"]);
    expect(log).toEqual(["Example Retail: 1 camera, sensors, or other devices that are no network devices were left out."]);
  });

  it("reads VLANs, ports, neighbors, a warm spare, and hosts", async () => {
    const { of } = await readOrganization(fakeControllers());
    const primary = of("st1-mx1").snapshot;
    expect(primary.ip).toBe("198.51.100.129");
    expect(primary.interfaces.map((item) => `${item.name} ${item.ipv4.map((own) => `${own.address}/${own.prefix}`).join()} ${item.operStatus}`)).toEqual(["wan1 203.0.113.217/32 up", "VLAN 1 198.51.100.129/27 ", "VLAN 30 198.51.100.161/27 "]);
    expect(primary.redundancy?.items).toMatchObject([{ kind: "ha", unit: "primary", mode: "warm spare", role: "", peers: [{ name: "st1-mx2", serial: merakiSerial(2) }] }]);
    // The VLANs' addresses are the primary's: a spare that has none of its own shows none.
    expect(of("st1-mx2").snapshot.interfaces.map((item) => item.name)).toEqual(["wan1"]);
    expect(of("st2-mx1").snapshot.redundancy?.items).toEqual([]);

    const access = of("st1-sw1");
    expect(access.snapshot.interfaces.map((item) => [item.name, item.adminStatus, item.operStatus, item.speedMbps, JSON.stringify(item.switchport)].join(" "))).toEqual([
      'Port 1 up up 1000 {"mode":"trunk","accessVlan":null,"nativeVlan":1,"trunkVlans":[1,30,31,32]}',
      'Port 2 up up 100 {"mode":"access","accessVlan":30,"nativeVlan":null,"trunkVlans":null}',
      'Port 3 down down  {"mode":"access","accessVlan":1,"nativeVlan":null,"trunkVlans":null}',
      'Port 8 up up 2500 {"mode":"trunk","accessVlan":null,"nativeVlan":1,"trunkVlans":null}',
    ]);
    expect(links(access.snapshot.neighbors)).toEqual(["lldp Port 1 > st1-ap1 Port 0", "lldp Port 8 > st1-mx1 Port 5", "cdp Port 2 > lobby-phone Port 1"]);
    expect(access.snapshot.neighbors[2]).toMatchObject({ remotePlatform: "Example Phone 8800", remoteIp: "198.51.100.171", remoteCapabilities: "Telephone" });
    expect(access.clients).toEqual([{ mac: "02:00:5e:00:93:01", ips: ["198.51.100.170"], interface: "Port 2", vlan: 30 }]);
  });

  it("reads one network of an organization, and names it with a slash", async () => {
    const fake = fakeControllers();
    fake.meraki[0]!.name = "Example / Retail";
    const api = merakiApi(reader(fake).meraki);
    const scopes = await api.scopes();
    const { chosen, unknown } = await api.choose(["Example / Retail / store 2", "900002", "Example / Retail / Store 9", "Nobody"], scopes);
    expect(chosen.map((item) => [item.name, item.only])).toEqual([["Example / Retail", ["N_900002"]], ["Example Labs", undefined]]);
    expect(unknown).toEqual(["Example / Retail / Store 9", "Nobody"]);
    expect((await api.choose(["Example / Retail", "Example / Retail / Store 2"], scopes)).chosen[0]!.only).toBeUndefined();

    const { devices, scopes: read } = await readOrganization(fakeControllers(), ["N_900002"]);
    expect(devices.map((item) => item.snapshot.sysName)).toEqual(["st2-mx1"]);
    expect(read).toEqual(["N_900002"]);
  });
});

// --- end to end ----------------------------------------------------------------------

async function setup(options: { snmp?: Parameters<typeof fakeSnmpFactory>[0] } = {}) {
  const fake = fakeControllers();
  test = await makeTestApp({ controllerGet: fake.get, snmpFactory: fakeSnmpFactory(options.snmp ?? {}) });
  const admin = await adminAgent(test);
  const credential = async (body: Record<string, unknown>) => {
    const created = await admin.post("/api/credentials").send(body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return created.body.credential.id as number;
  };
  const unifiId = await credential({ kind: "unifi", name: "Lab UniFi", url: "unifi.example.com", secrets: { secret: LAB_UNIFI_KEY } });
  const merakiId = await credential({ kind: "meraki", name: "Lab Meraki", secrets: { secret: LAB_MERAKI_KEY } });
  const network = async (body: Record<string, unknown>) => {
    const created = await admin.post("/api/networks").send(body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return created.body.network.id as number;
  };
  const scan = async (networkId: number) => {
    const started = await admin.post(`/api/networks/${networkId}/scan`).send();
    expect(started.status).toBe(202);
    await test!.ctx.discovery.idle();
    const run = await admin.get(`/api/scans/${started.body.run.id}`);
    return { run: run.body.run as { status: string; error: string; devicesFound: number; devicesNew: number }, log: run.body.log as string };
  };
  const list = async (networkId: number) => (await admin.get(`/api/devices?networkId=${networkId}&pageSize=200&sort=name`)).body.items as { id: number; name: string; status: string; site: string; polledVia: string }[];
  const byName = async (networkId: number, name: string) => {
    const found = (await list(networkId)).find((item) => item.name === name);
    expect(found, name).toBeTruthy();
    return (await admin.get(`/api/devices/${found!.id}`)).body;
  };
  return { fake, admin, credential, unifiId, merakiId, network, scan, list, byName };
}

const linkLines = (body: { links: { kind: string; localInterface: string; remoteName: string; remoteInterface: string; remoteDeviceId: number | null }[] }) =>
  body.links.map((entry) => `${entry.kind} ${entry.localInterface} > ${entry.remoteName} ${entry.remoteInterface}${entry.remoteDeviceId === null ? "" : " *"}`).sort();

describe("controller credentials", () => {
  it("keeps the key encrypted, never gives it back, and tests it by listing what it can read", async () => {
    const { admin, unifiId, merakiId } = await setup();
    const shown = (await admin.get(`/api/credentials/${unifiId}`)).body.credential;
    expect(shown).toMatchObject({ kind: "unifi", controller: { url: LAB_UNIFI_URL, caCertificate: "", tlsServerName: "" }, has: { secret: true } });
    const stored = test!.ctx.db.get<{ secret_enc: string }>("SELECT secret_enc FROM credentials WHERE id = ?", [unifiId])!;
    expect(stored.secret_enc).not.toContain(LAB_UNIFI_KEY);

    expect((await admin.post(`/api/credentials/${unifiId}/test`).send({})).body).toMatchObject({ ok: true, message: "Signed in to UniFi at unifi.example.com. The key can read 3 sites: Campus, Branch 12, Warehouse." });
    expect((await admin.post(`/api/credentials/${merakiId}/test`).send({})).body.message).toBe("Signed in to Meraki at api.meraki.com. The key can read 2 organizations: Example Retail, Example Labs.");
    const bad = await admin.put(`/api/credentials/${merakiId}`).send({ kind: "meraki", name: "Lab Meraki", secrets: { secret: "placeholder-wrong-key-0001" } });
    expect(bad.status).toBe(200);
    const refused = (await admin.post(`/api/credentials/${merakiId}/test`).send({})).body;
    expect(refused).toMatchObject({ ok: false, message: "Meraki: api.meraki.com refused the API key (HTTP 401)." });
    expect(JSON.stringify([shown, refused, bad.body])).not.toMatch(/placeholder-/);
  });

  it("sends a stored key to no other address", async () => {
    const { admin, unifiId, fake } = await setup();
    const moved = { kind: "unifi", name: "Lab UniFi", url: "https://elsewhere.example.net", secrets: {} };
    const refused = await admin.put(`/api/credentials/${unifiId}`).send(moved);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("Enter the API key again");
    expect((await admin.put(`/api/credentials/${unifiId}`).send({ ...moved, secrets: { secret: "placeholder-other-key-0001" } })).status).toBe(200);
    expect(fake.calls).toEqual([]);
    // The same address and a new name keep the key.
    expect((await admin.put(`/api/credentials/${unifiId}`).send({ ...moved, name: "Renamed" })).status).toBe(200);
  });

  it("refuses an address that is not one", async () => {
    const { admin } = await setup();
    const create = async (body: Record<string, unknown>) => (await admin.post("/api/credentials").send({ name: "X", secrets: { secret: LAB_UNIFI_KEY }, ...body })).status;
    for (const url of ["http://unifi.example.com", "https://unifi.example.com/network", "https://user:pass@unifi.example.com", "ftp://unifi.example.com", ""]) expect(await create({ kind: "unifi", url }), url).toBe(400);
    expect(await create({ kind: "unifi", url: "https://192.0.2.10:8443/" })).toBe(201);
    expect(await create({ kind: "meraki", name: "Y", url: "https://api.example.com" })).toBe(400);
    expect(await create({ kind: "meraki", name: "Y", url: "https://api.gov-meraki.com" })).toBe(201);
    expect(await create({ kind: "meraki", name: "Z", secrets: {} })).toBe(400);
  });
});

describe("a UniFi network", () => {
  it("stores the sites' devices, their links, and hosts, and keeps what a site it cannot read has", async () => {
    const { admin, unifiId, network, scan, list, byName, fake } = await setup();
    const id = await network({ name: "UniFi", kind: "unifi", cloudCredentialId: unifiId, collectEndpoints: true });
    const { run, log } = await scan(id);
    expect(run).toMatchObject({ status: "completed", devicesFound: 7, devicesNew: 7 });
    expect(log).toContain("Reading UniFi at unifi.example.com with Lab UniFi.");
    expect(log).toContain("Signed in. The key can read 3 sites.");
    expect(log).toContain("Campus: 5 devices (1 gateway, 3 switches, 1 access point), 1 offline.");
    expect(log).toContain("Warehouse: could not be read: unifi.example.com does not let the API key read this (HTTP 403). NerdPoll keeps what it found there before.");
    expect(log).toContain("Endpoints: 2 endpoints on the ports of UniFi devices.");
    expect(log).toContain("Done: 2 sites of 3 read, 7 devices, 7 new.");
    expect((await list(id)).map((item) => `${item.name} ${item.status} ${item.site} ${item.polledVia}`)).toEqual([
      "mk-usw1 up Campus unifi",
      "ub-gw1 up Branch 12 unifi",
      "ub-sw1 up Branch 12 unifi",
      "ug-ap1 up Campus unifi",
      "ug-gw1 up Campus unifi",
      "ug-sw1 up Campus unifi",
      "ug-sw2 unreachable Campus unifi",
    ]);

    const access = await byName(id, "ug-sw1");
    expect(access.device).toMatchObject({ controllerSite: "Campus", baseMac: unifiMac(2), role: "switch", managementIp: "198.51.100.66" });
    expect(linkLines(access)).toEqual([
      "lldp LAG 5 > mk-usw1 0/1 *",
      "lldp Port 1 > ug-ap1 eth0 *",
      "lldp Port 2 > 02:00:5e:00:99:09 eth0",
      "lldp Port 8 > ug-gw1 Port 1 *",
    ]);
    const hosts = (await admin.get(`/api/devices/${access.device.id}/endpoints`)).body.items;
    expect(hosts).toMatchObject([{ interface: "Port 2", mac: "02:00:5e:00:92:01", ips: ["198.51.100.80"] }, { interface: "Port 3", vlan: 20 }]);
    // Both sites have 198.51.100.66 and the same networks: each link stays in its own site, and nothing counts as a duplicate.
    expect(linkLines(await byName(id, "ub-sw1"))).toEqual(["lldp Port 8 > ub-gw1 Port 1 *"]);
    const subnets = (await admin.get(`/api/subnets?networkId=${id}&pageSize=100`)).body;
    expect(subnets.items.filter((item: { cidr: string }) => item.cidr === "198.51.100.64/27").map((item: { vrf: string }) => item.vrf).sort()).toEqual(["Branch 12", "Campus"]);

    // Nothing of a device's sign-in to its console is kept anywhere.
    const tables = test!.ctx.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'");
    const everything = tables.map((table) => JSON.stringify(test!.ctx.db.all(`SELECT * FROM "${table.name}"`))).join("\n") + log;
    expect(everything).not.toContain(LAB_UNIFI_DEVICE_SECRET);
    expect(everything).not.toContain(LAB_UNIFI_KEY);

    // A second scan: a device moved to the other site, one is gone, one is offline, and the other site cannot be read.
    const before = await byName(id, "ug-ap1");
    const [campus, branch] = fake.unifi as [FakeControllers["unifi"][0], FakeControllers["unifi"][0]];
    campus.devices = campus.devices.filter((item) => item.official.name !== "mk-usw1" && item.official.name !== "ug-sw2");
    campus.devices.find((item) => item.official.name === "ug-sw1")!.official.state = "OFFLINE";
    const moved = campus.devices.findIndex((item) => item.official.name === "ug-ap1");
    branch.devices.push(...campus.devices.splice(moved, 1));
    const second = await scan(id);
    expect(second.log).toContain("2 devices no longer in UniFi were removed.");
    expect((await list(id)).map((item) => `${item.name} ${item.status}`)).toEqual(["ub-gw1 up", "ub-sw1 up", "ug-ap1 up", "ug-gw1 up", "ug-sw1 unreachable"]);
    const after = await byName(id, "ug-ap1");
    expect(after.device).toMatchObject({ id: before.device.id, controllerSite: "Branch 12" });
    // Offline: what was read of it before stays.
    expect((await byName(id, "ug-sw1")).device.interfaceCount).toBe(8);

    branch.locked = true;
    const third = await scan(id);
    expect(third.log).toContain("Branch 12: could not be read");
    expect(third.log).not.toContain("removed");
    expect((await list(id)).length).toBe(5);

    campus.locked = true;
    expect((await scan(id)).run).toMatchObject({ status: "failed" });
    expect((await list(id)).length).toBe(5);
  });

  it("reads only the sites the network names, and says which it does not find", async () => {
    const { unifiId, network, scan, list } = await setup();
    const id = await network({ name: "UniFi", kind: "unifi", cloudCredentialId: unifiId, cloudScope: "branch 12\nNowhere", site: "Remote" });
    const { log } = await scan(id);
    expect(log).toContain("Nowhere: could not be read: the key sees no such site. NerdPoll keeps what it found there before.");
    expect((await list(id)).map((item) => `${item.name} ${item.site}`)).toEqual(["ub-gw1 Remote", "ub-sw1 Remote"]);
  });

  const usw = { "203.0.113.177": syntheticDevice({ sysName: "mk-usw1.example.com", sysDescr: "Linux UBNT 3.6.5", sysObjectId: "1.3.6.1.4.1.8072.3.2.10", community: COMMUNITY, interfaces: [{ ifIndex: 1, name: "0/1", ip: "203.0.113.177", mask: "255.255.255.0", mac: unifiMac(5) }] }) };

  it("links to a device NerdPoll polls itself instead of storing it twice", async () => {
    const { admin, credential, unifiId, network, scan, list, byName } = await setup({ snmp: usw });
    const snmp = await credential({ kind: "snmp_v2c", name: "v2c", secrets: { secret: COMMUNITY } });
    const hq = await network({ name: "HQ", targets: "203.0.113.177", snmpCredentialIds: [snmp] });
    await scan(hq);
    const id = await network({ name: "UniFi", kind: "unifi", cloudCredentialId: unifiId });
    for (const added of [6, 0]) {
      const { run, log } = await scan(id);
      expect(run).toMatchObject({ devicesFound: 6, devicesNew: added });
      expect(log).toContain("HQ already has mk-usw1.example.com. NerdPoll leaves it there, and links to it.");
    }
    expect((await list(id)).map((item) => item.name)).not.toContain("mk-usw1");
    const own = (await list(hq))[0]!;
    expect(own).toMatchObject({ name: "mk-usw1.example.com", polledVia: "snmp" });
    const link = (await byName(id, "ug-sw1")).links.find((entry: { localInterface: string }) => entry.localInterface === "LAG 5" || entry.localInterface === "Port 5");
    expect(link).toMatchObject({ kind: "lldp", remoteName: "mk-usw1", remoteDeviceId: own.id });
    // Its row in HQ goes with that network's scan as before.
    expect((await admin.get(`/api/devices/${own.id}`)).body.device.interfaceCount).toBe(1);
  });

  it("becomes one device with the row the controller made when NerdPoll polls it later", async () => {
    const { credential, unifiId, network, scan, list, byName } = await setup({ snmp: usw });
    const id = await network({ name: "UniFi", kind: "unifi", cloudCredentialId: unifiId });
    await scan(id);
    const before = (await byName(id, "mk-usw1")).device.id;
    const snmp = await credential({ kind: "snmp_v2c", name: "v2c", secrets: { secret: COMMUNITY } });
    const hq = await network({ name: "HQ", targets: "203.0.113.177", snmpCredentialIds: [snmp] });
    expect((await scan(hq)).run.devicesNew).toBe(0);
    expect((await list(hq)).map((item) => [item.id, item.polledVia])).toEqual([[before, "snmp"]]);
    expect((await scan(id)).log).toContain("HQ already has mk-usw1.example.com.");
    expect((await list(id)).map((item) => item.name)).not.toContain("mk-usw1");
  });
});

describe("a Meraki network", () => {
  it("stores an organization's networks as sites, with the warm spare pair", async () => {
    const { merakiId, network, scan, list, byName, fake } = await setup();
    const id = await network({ name: "Stores", kind: "meraki", cloudCredentialId: merakiId, collectEndpoints: true });
    const { run, log } = await scan(id);
    expect(run).toMatchObject({ status: "completed", devicesFound: 5 });
    expect(log).toContain("Example Retail: 5 devices (3 gateways, 1 switch, 1 access point), 1 offline.");
    expect(log).toContain("Example Labs: could not be read: api.meraki.com does not let the API key read this (HTTP 403).");
    expect((await list(id)).map((item) => `${item.name} ${item.status} ${item.site}`)).toEqual(["st1-ap1 up Store 1", "st1-mx1 up Store 1", "st1-mx2 up Store 1", "st1-sw1 up Store 1", "st2-mx1 unreachable Store 2"]);
    const access = await byName(id, "st1-sw1");
    expect(linkLines(access)).toEqual(["cdp Port 2 > lobby-phone Port 1", "lldp Port 1 > st1-ap1 Port 0 *", "lldp Port 8 > st1-mx1 Port 5 *"]);
    expect(access.device.baseMac).toBe(merakiMac(3));
    const names = (await byName(id, "st1-mx1")).device;
    expect(names).toMatchObject({ vendor: "Cisco Meraki", platform: "Meraki", model: "MX68", serial: merakiSerial(1), osVersion: "18.211" });
    // Every call was a read of the fixed list, on the credential's host.
    const known = Object.values(MERAKI_CALLS).map((path) => new RegExp(`^api\\.meraki\\.com${path.replace(/\{\w+\}/g, "[^/]+")}(\\?|$)`));
    expect(fake.calls.filter((call) => !known.some((pattern) => pattern.test(call)))).toEqual([]);
  });
});

describe("the network form's rules", () => {
  it("takes a credential of the product, and none of a polled network's settings", async () => {
    const { admin, unifiId, merakiId } = await setup();
    const post = async (body: Record<string, unknown>) => (await admin.post("/api/networks").send({ name: "N", ...body })).body.error as string | undefined;
    expect(await post({ kind: "unifi", cloudCredentialId: merakiId })).toContain("Choose a UniFi credential.");
    expect(await post({ kind: "meraki" })).toContain("Choose a Meraki credential.");
    expect(await post({ kind: "unifi", cloudCredentialId: unifiId, includeInstances: true })).toContain("Only a cloud network has virtual machines");
    expect(await post({ kind: "unifi", cloudCredentialId: unifiId, cryptoAllowed: true })).toContain("cryptoAllowed");
    const created = (await admin.post("/api/networks").send({ name: "N", kind: "unifi", cloudCredentialId: unifiId, targets: "192.0.2.1", collectEndpoints: true, cloudScope: " Campus \n\nCampus" })).body.network;
    expect(created).toMatchObject({ kind: "unifi", targets: "", cloudScope: "Campus", collectEndpoints: true });
    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.post("/api/networks").send({ name: "V", kind: "unifi", cloudCredentialId: unifiId })).status).toBe(403);
  });
});

it("calls a controller's device by its whole name, and any other by its name without the domain", () => {
  const device = { sys_name: "AP 2.5G Lobby", management_ip: "192.0.2.9" };
  expect(deviceLabel({ ...device, polled_via: "unifi" })).toBe("AP 2.5G Lobby");
  expect(deviceLabel({ ...device, sys_name: "sw1.example.com", polled_via: "snmp" })).toBe("sw1");
  expect(deviceLabel({ ...device, sys_name: "", polled_via: "meraki" })).toBe("192.0.2.9");
});
