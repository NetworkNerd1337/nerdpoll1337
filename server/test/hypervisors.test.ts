// vCenter and Proxmox VE (#308): reading hosts and their virtual machines against fakeHypervisors.ts, finding them, and
// joining a host to the switch port that learned it. Synthetic data only, and no test contacts a real server.
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { httpsGet } from "../src/controllers/http.js";
import type { ControllerDevice } from "../src/controllers/model.js";
import { openController, type ControllerCredential } from "../src/controllers/open.js";
import { PROXMOX_CALLS } from "../src/controllers/proxmox.js";
import { SIGN_INS } from "../src/controllers/signIn.js";
import { VCENTER_CALLS } from "../src/controllers/vcenter.js";
import { hostLinks, type HostMac } from "../src/devices/virtualMachines.js";
import type { DeviceSnapshot } from "../src/discovery/collect.js";
import { sightingsOf } from "../src/discovery/endpoints.js";
import { makeCertificate } from "./certs.js";
import { depthDevices } from "./depthLab.js";
import { fakeControllers, type FakeControllers } from "./fakeControllers.js";
import { esxMac, LAB_GUEST_SECRET, LAB_PROXMOX_SECRET, LAB_PROXMOX_TOKEN, LAB_PROXMOX_URL, LAB_VCENTER_ID, LAB_VCENTER_PASSWORD, LAB_VCENTER_URL, LAB_VCENTER_USER, pveMac } from "./fakeHypervisors.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

type Kind = "vcenter" | "proxmox";
const CREDENTIALS: Record<Kind, { url: string; username: string; secret: string }> = {
  vcenter: { url: LAB_VCENTER_URL, username: LAB_VCENTER_USER, secret: LAB_VCENTER_PASSWORD },
  proxmox: { url: LAB_PROXMOX_URL, username: LAB_PROXMOX_TOKEN, secret: LAB_PROXMOX_SECRET },
};
const open = (fake: FakeControllers, kind: Kind, change: Partial<ControllerCredential> = {}) =>
  openController({ id: 7, name: "Lab", kind, caCertificate: "", tlsServerName: "", ...CREDENTIALS[kind], ...change } as ControllerCredential, fake, { sleep: async () => {} });
async function readAll(fake: FakeControllers, kind: Kind) {
  const api = open(fake, kind);
  const log: string[] = [];
  const devices: ControllerDevice[] = [];
  const scopes = await api.scopes();
  for (const scope of scopes) devices.push(...(await api.read(scope, { endpoints: false, log: (line) => log.push(line) })).devices);
  return { api, scopes, devices, log, of: (name: string) => devices.find((item) => item.snapshot.sysName === name)! };
}
const ports = (device: ControllerDevice) =>
  device.snapshot.interfaces.map((item) => `${item.name}|${item.operStatus}|${item.speedMbps ?? ""}|${item.mac}|${[...item.ipv4, ...item.ipv6].map((own) => `${own.address}/${own.prefix}`).join()}|${item.memberOf ?? ""}`);
const machines = (device: ControllerDevice) =>
  device.snapshot.virtualMachines!.map((item) => `${item.id.split(":").at(-1)}|${item.name}|${item.kind}|${item.status}|${item.guestOs}|${item.hostName}|${item.interfaces.map((nic) => `${nic.mac.slice(-2)} ${nic.network} ${nic.vlan} ${nic.uplink} ${nic.ips.join("+")}`.trim()).join("; ")}`);

describe("the vCenter collector", () => {
  it("reads each datacenter's hosts with their cards, addresses, and virtual machines", async () => {
    const { scopes, devices, log, of } = await readAll(fakeControllers(), "vcenter");
    expect(scopes.map((scope) => scope.name)).toEqual(["Example East", "Example West"]);
    expect(devices.map((item) => `${item.id}|${item.snapshot.sysName}|${item.site}|${item.online}`)).toEqual([
      `vcenter:${LAB_VCENTER_ID}:host-10|esx1.example.com|Example East|true`,
      `vcenter:${LAB_VCENTER_ID}:host-11|esx2.example.com|Example East|false`,
      `vcenter:${LAB_VCENTER_ID}:host-21|esx3.example.com|Example West|true`,
    ]);
    const esx1 = of("esx1.example.com");
    expect(esx1.identity).toMatchObject({ vendor: "VMware", platform: "VMware ESXi", osVersion: "8.0.2", role: "server" });
    expect(esx1.snapshot).toMatchObject({ ip: "198.51.100.41", model: "Server R650", serial: "LABESX00001", uptimeSeconds: 864000 });
    expect(ports(esx1)).toEqual([
      `vmnic0|up|10000|${esxMac(1)}||`,
      `vmnic1|up|10000|${esxMac(2)}||`,
      `vmnic2|down||${esxMac(3)}||`,
      `vmk0|up||${esxMac(1)}|198.51.100.41/27,fe80::1/64,2001:db8:97::1/64|`,
    ]);
    // A template is no machine. The distributed switch has two cards, so its machines leave by the switch.
    expect(machines(esx1)).toEqual([
      "vm-101|web-01|vm|up|Ubuntu Linux (64-bit)|web-01.example.com|21 VM Network 210 vmnic0 198.51.100.45; 22 dv-servers 30 dvs-east",
      "vm-102|db-01|vm|up|Microsoft Windows Server 2022 (64-bit)||23 dv-servers 30 dvs-east 198.51.100.46",
      "vm-103|old-app|vm|down|Ubuntu Linux (64-bit)||24 VM Network 210 vmnic0",
    ]);
    expect(of("esx3.example.com").snapshot.serial).toBe("");
    expect(log).toEqual([]);
  });

  it("signs in once, and again when the session has ended", async () => {
    const fake = fakeControllers();
    const { api } = await readAll(fake, "vcenter");
    expect(fake.hypervisors.signIns).toEqual([`${LAB_VCENTER_URL}${SIGN_INS.vcenter}`]);
    fake.hypervisors.sessionsExpire = 1;
    expect((await api.scopes()).length).toBe(2);
    expect(fake.hypervisors.signIns.length).toBe(2);
  });

  it("says why it cannot read: a wrong password, an older vCenter, and a host it may not see", async () => {
    await expect(open(fakeControllers(), "vcenter", { secret: "wrong" }).scopes()).rejects.toThrow("vcenter.example.com refused the user (HTTP 401).");
    const fake = fakeControllers();
    const older = openController({ id: 1, name: "Lab", kind: "vcenter", caCertificate: "", tlsServerName: "", ...CREDENTIALS.vcenter }, { get: fake.get, signIn: async () => ({ status: 404, headers: {}, body: "" }) });
    await expect(older.scopes()).rejects.toThrow("It needs vCenter 8.0 Update 1 or later.");
    delete fake.hypervisors.vcenter["HostSystem/host-10/summary"];
    const { devices, log } = await readAll(fake, "vcenter");
    expect(devices.length).toBe(2);
    expect(log).toEqual(["Example East: the user cannot read the host host-10."]);
  });
});

describe("the Proxmox VE collector", () => {
  it("reads each node with its bridges and bonds, its virtual machines, and its containers", async () => {
    const { scopes, of, log } = await readAll(fakeControllers(), "proxmox");
    expect(scopes.map((scope) => scope.name)).toEqual(["pve1", "pve2"]);
    const pve1 = of("pve1");
    expect(pve1).toMatchObject({ id: "proxmox:7:pve1", site: "example-lab", online: true, identity: { vendor: "Proxmox", platform: "Proxmox VE", osVersion: "9.0.3", role: "server" } });
    expect(pve1.snapshot).toMatchObject({ ip: "198.51.100.51", uptimeSeconds: 86400 });
    expect(ports(pve1)).toEqual(["bond0|up||||", "eno1|up||||bond0", "eno2|down||||bond0", "vmbr0|up|||198.51.100.51/27,2001:db8:98::51/64|", "vmbr1|up||||"]);
    expect(machines(pve1)).toEqual([
      "201|mail-01|vm|up|Linux||01 vmbr0 210 bond0 198.51.100.55; 02 vmbr1 0 vmbr1",
      "202|dns-01|container|up|debian|dns-01|03 vmbr0 0 bond0 198.51.100.56+2001:db8:98::56",
      "203|backup-01|vm|up|Windows 11 or Server 2022||04 vmbr0 0 bond0",
      "205|spare|container|down|alpine|spare|05 vmbr0 0 bond0",
    ]);
    expect(of("pve2")).toMatchObject({ online: false, snapshot: { ip: "198.51.100.52" } });
    expect(log).toEqual([]);
  });

  it("says when the token may not ask the guest agent, and still lists the machines", async () => {
    const fake = fakeControllers();
    fake.hypervisors.proxmox.refused["/nodes/pve1/qemu/201/agent/network-get-interfaces"] = 403;
    const { of, log } = await readAll(fake, "proxmox");
    expect(machines(of("pve1"))[0]).toContain("201|mail-01|vm|up");
    expect(log).toEqual(["pve1: the token may not ask the guest agent, so NerdPoll has no addresses of the virtual machines there. In Proxmox VE 9, the role PVEAuditor allows it."]);
    await expect(open(fakeControllers(), "proxmox", { secret: "wrong-secret" }).scopes()).rejects.toThrow("pve.example.com:8006 refused the API token (HTTP 401).");
  });
});

describe("the switch port a host is on", () => {
  const mac = (n: number, hostId: number, own = true, name = `nic${n}`): HostMac => ({ mac: esxMac(n), hostId, interface: name, own });
  const seen = (deviceId: number, port: string, n: number) => ({ deviceId, interface: port, mac: esxMac(n) });
  const text = (macs: HostMac[], sightings: ReturnType<typeof seen>[]) => hostLinks(macs, sightings).map((link) => `${link.switchId} ${link.switchInterface} - ${link.hostId} ${link.hostInterface}`);

  it("comes from the host's own MAC addresses, and else from those of its virtual machines", () => {
    expect(text([mac(1, 10), mac(2, 10), mac(3, 10, false)], [seen(1, "Gi1", 1), seen(1, "Gi2", 2), seen(1, "Gi3", 3)])).toEqual(["1 Gi1 - 10 nic1", "1 Gi2 - 10 nic2"]);
    expect(text([mac(1, 10), mac(3, 10, false, "bond0"), mac(4, 10, false, "bond0")], [seen(1, "Gi3", 3), seen(1, "Gi3", 4)])).toEqual(["1 Gi3 - 10 bond0"]);
  });

  it("is none for an address that two ports learned or two hosts have", () => {
    expect(text([mac(1, 10)], [seen(1, "Gi1", 1), seen(2, "Gi1", 1)])).toEqual([]);
    expect(text([mac(1, 10), mac(1, 11)], [seen(1, "Gi1", 1)])).toEqual([]);
    expect(text([mac(1, 10)], [seen(10, "Gi1", 1)])).toEqual([]);
  });

  it("is looked for on trunks and port-channels, and not toward another switch", () => {
    const entry = (n: number, name: string) => ({ mac: esxMac(n), interface: name, vlan: 1 });
    const snapshot = {
      neighbors: [{ localInterface: "Gi1/0/1" }, { localInterface: "Gi1/0/2" }],
      interfaces: [{ name: "Gi1/0/2", mac: "", memberOf: "Po1" }, { name: "Gi1/0/3", mac: "", memberOf: "Po2" }, { name: "Gi1/0/4", mac: esxMac(9), switchport: { mode: "trunk" } }],
      fdb: [entry(1, "Gi1/0/1"), entry(2, "Po1"), entry(3, "Po2"), entry(4, "Gi1/0/4"), entry(4, "Gi1/0/4"), entry(5, "Gi1/0/4"), entry(9, "Gi1/0/4")],
    } as unknown as DeviceSnapshot;
    expect(sightingsOf(snapshot, new Set([1, 2, 3, 4, 9].map(esxMac)))).toEqual([{ interface: "Po2", mac: esxMac(3) }, { interface: "Gi1/0/4", mac: esxMac(4) }]);
  });
});

describe("networks of virtualization hosts", () => {
  const ACCESS = "203.0.113.78";
  async function setup() {
    const fake = fakeControllers();
    const agents = { [ACCESS]: depthDevices("placeholder-community")[ACCESS]! };
    test = await makeTestApp({ controllerGet: fake.get, controllerSignIn: fake.signIn, snmpFactory: (host, ...rest) => fakeSnmpFactory(agents)(host, ...rest) });
    const admin = await adminAgent(test);
    const networks: Record<string, number> = {};
    for (const kind of ["vcenter", "proxmox"] as const) {
      const { secret, ...rest } = CREDENTIALS[kind];
      const created = await admin.post("/api/credentials").send({ kind, name: kind, ...rest, secrets: { secret } });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      networks[kind] = (await admin.post("/api/networks").send({ name: kind, kind, cloudCredentialId: created.body.credential.id })).body.network.id;
    }
    const community = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } })).body.credential.id as number;
    networks.switches = (await admin.post("/api/networks").send({ name: "Switches", targets: ACCESS, snmpTimeoutMs: 250, snmpCredentialIds: [community], collectEndpoints: true })).body.network.id;
    const scan = async (name: string) => {
      const { run } = (await admin.post(`/api/networks/${networks[name]}/scan`).send()).body;
      await test!.ctx.discovery.idle();
      return (await admin.get(`/api/scans/${run.id}`)).body.log as string;
    };
    const items = async (query = "") => (await admin.get(`/api/devices?pageSize=100${query}`)).body.items as { id: number; name: string; matched: { text: string } | null }[];
    const detail = async (name: string) => (await admin.get(`/api/devices/${(await items()).find((item) => item.name === name)!.id}`)).body;
    return { fake, admin, networks, scan, items, detail };
  }

  it("lists the machines on their host, finds them, and links each host to its switch port", async () => {
    const { fake, admin, networks, scan, items, detail } = await setup();
    const log = await scan("vcenter");
    expect(log).toContain("Signed in. The user can read 2 datacenters.");
    expect(log).toContain("Example East: 2 devices (2 hosts), 4 virtual machines, 1 offline.");
    expect(await scan("proxmox")).toContain("pve1: 1 device (1 host), 4 virtual machines.");
    await scan("switches");
    const known = [...Object.values(VCENTER_CALLS), ...Object.values(PROXMOX_CALLS)].map((path) => new RegExp(`^${path.replace(/\{\w+\}/g, "[^/]+")}$`));
    expect(fake.calls.map((call) => call.slice(call.indexOf("/")).split("?")[0]!).filter((path) => !known.some((pattern) => pattern.test(path)))).toEqual([]);

    const esx = await detail("esx1.example.com");
    expect(esx).toMatchObject({ virtualMachineCount: 3, virtualMachinesDown: 1 });
    const listed = (await admin.get(`/api/devices/${esx.device.id}/virtual-machines`)).body.items;
    expect(listed.map((item: { name: string }) => item.name)).toEqual(["db-01", "old-app", "web-01"]);
    expect(listed[2]).toEqual({
      id: `vcenter:${LAB_VCENTER_ID}:vm-101`,
      name: "web-01",
      kind: "vm",
      status: "up",
      guestOs: "Ubuntu Linux (64-bit)",
      hostName: "web-01.example.com",
      interfaces: [
        { name: "Network adapter 1", mac: esxMac(0x21), ips: ["198.51.100.45"], network: "VM Network", vlan: 210 },
        { name: "Network adapter 2", mac: esxMac(0x22), ips: [], network: "dv-servers", vlan: 30 },
      ],
      deviceId: null,
    });
    expect((await admin.get("/api/devices/99999/virtual-machines")).status).toBe(404);
    const csv = await admin.get(`/api/devices/${esx.device.id}/export.csv?table=virtualMachines`);
    expect(csv.headers["content-disposition"]).toContain("nerdpoll-esx1.example.com-virtual-machines.csv");
    expect(csv.text).toContain("web-01,vm,up,Ubuntu Linux (64-bit),web-01.example.com");

    // By name, MAC address in any form, and IP address.
    for (const [search, match] of [["web-01", "Virtual machine web-01"], [esxMac(0x21).replaceAll(":", "-"), `Virtual machine web-01 · ${esxMac(0x21)}`], ["198.51.100.45", "Virtual machine web-01 · 198.51.100.45"], ["dns-01", "Container dns-01"]] as const) {
      const found = (await items(`&search=${encodeURIComponent(search)}`)).find((item) => item.matched?.text.includes(match));
      expect(found, search).toBeDefined();
    }

    const access = await detail("dp-acc1.example.com");
    const joined = (body: { links: { kind: string; localInterface: string; remoteName: string; remoteInterface: string; inferred: boolean }[] }) => body.links.filter((link) => link.kind === "mac").map((link) => `${link.localInterface} > ${link.remoteName} ${link.remoteInterface} ${link.inferred}`).sort();
    expect(joined(access)).toEqual(["GigabitEthernet1/0/10 > esx1 vmnic0 true", "GigabitEthernet1/0/12 > pve1 bond0 true"]);
    expect(joined(esx)).toEqual(["vmnic0 > dp-acc1 GigabitEthernet1/0/10 true"]);
    expect(await scan("vcenter")).toContain("1 link from these hosts to switch ports, by MAC address.");

    // The endpoint on the access port is a virtual machine, and it says which.
    const endpoints = (await admin.get(`/api/devices/${access.device.id}/endpoints`)).body.items as { mac: string; virtualMachine: unknown }[];
    const pve = await detail("pve1");
    expect(endpoints.find((item) => item.mac === pveMac(1))!.virtualMachine).toEqual({ name: "mail-01", kind: "vm", hostId: pve.device.id, hostName: "pve1" });
    expect(((await admin.get("/api/endpoints")).body.items as { mac: string; virtualMachine: { name: string } | null }[]).find((item) => item.mac === pveMac(1))!.virtualMachine!.name).toBe("mail-01");

    const topology = (await admin.get(`/api/networks/${networks.vcenter}/topology`)).body;
    expect(topology.virtualMachines.map((item: { deviceId: number; name: string }) => `${item.deviceId === esx.device.id} ${item.name}`)).toEqual(["true db-01", "true old-app", "true web-01", "false lost-01"]);
    expect(topology.links.map((link: { kind: string; b: { external: { deviceId: number } } }) => [link.kind, link.b.external.deviceId])).toEqual([["mac", access.device.id]]);

    const everything = test!.ctx.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((table) => JSON.stringify(test!.ctx.db.all(`SELECT * FROM "${table.name}"`))).join("\n");
    for (const secret of [LAB_GUEST_SECRET, LAB_VCENTER_PASSWORD, LAB_PROXMOX_SECRET, "placeholder-session-"]) expect(everything).not.toContain(secret);
  }, 30_000);

  it("moves a machine with its host, and keeps what it knew of a host that is away", async () => {
    const { fake, admin, scan, detail } = await setup();
    await scan("vcenter");
    const names = async (host: string) => (await admin.get(`/api/devices/${(await detail(host)).device.id}/virtual-machines`)).body.items.map((item: { name: string }) => item.name);
    const { vcenter } = fake.hypervisors;
    const [first, ...rest] = vcenter["HostSystem/host-10/vm"] as unknown[];
    vcenter["HostSystem/host-10/vm"] = rest;
    vcenter["HostSystem/host-21/vm"] = [first];
    await scan("vcenter");
    expect(await names("esx1.example.com")).toEqual(["db-01", "old-app"]);
    expect(await names("esx3.example.com")).toEqual(["web-01"]);
    (vcenter["HostSystem/host-21/summary"] as { runtime: unknown }).runtime = { connectionState: "disconnected" };
    vcenter["HostSystem/host-21/vm"] = [];
    await scan("vcenter");
    expect((await detail("esx3.example.com")).device.status).toBe("unreachable");
    expect(await names("esx3.example.com")).toEqual(["web-01"]);
  }, 30_000);

  it("refuses a token ID that is not whole, and an address that is not HTTPS", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const status = async (body: Record<string, unknown>) => (await admin.post("/api/credentials").send({ name: "X", ...body })).status;
    expect(await status({ kind: "proxmox", url: LAB_PROXMOX_URL, username: "nerdpoll@pve", secrets: { secret: LAB_PROXMOX_SECRET } })).toBe(400);
    expect(await status({ kind: "proxmox", url: LAB_PROXMOX_URL, username: "a@pve!b=c", secrets: { secret: LAB_PROXMOX_SECRET } })).toBe(400);
    expect(await status({ kind: "vcenter", url: "http://vcenter.example.com", username: LAB_VCENTER_USER, secrets: { secret: LAB_VCENTER_PASSWORD } })).toBe(400);
    expect(await status({ kind: "vcenter", url: LAB_VCENTER_URL, username: LAB_VCENTER_USER, secrets: {} })).toBe(400);
  });

  it("trusts a private CA, or the server's own certificate alone, and nothing else", async () => {
    const ca = makeCertificate({ commonName: "Example private CA", isCa: true });
    const own = makeCertificate({ commonName: "vcenter.example.com", dnsNames: ["vcenter.example.com"], issuer: ca });
    const other = makeCertificate({ commonName: "vcenter.example.com", dnsNames: ["vcenter.example.com"], issuer: makeCertificate({ commonName: "Another CA", isCa: true }) });
    const server = createServer({ key: own.key, cert: own.cert }, (_req, res) => res.end("{}"));
    server.on("tlsClientError", () => {});
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const url = new URL(`https://127.0.0.1:${(server.address() as AddressInfo).port}/`);
      const ask = (caCertificate: string, tlsServerName = "vcenter.example.com") => httpsGet({ url, headers: {}, caCertificate, tlsServerName });
      expect((await ask(ca.cert)).status).toBe(200);
      expect((await ask(own.cert)).status).toBe(200);
      await expect(ask("")).rejects.toMatchObject({ code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" });
      await expect(ask(other.cert)).rejects.toMatchObject({ code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" });
      await expect(ask(own.cert, "other.example.com")).rejects.toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
