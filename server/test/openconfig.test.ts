// gNMI polling with OpenConfig (#156). The mapping from what four device families answer to the neutral model, then
// scans through the gNMI seam against fake devices on 127.0.0.1 (fakeGnmi.ts): off, fallback, prefer, a network that
// mixes SNMP and gNMI devices joined by LLDP, paths a device does not serve, and that only Capabilities and Get go out.
// Synthetic devices only: documentation addresses, example.com names, placeholder credentials.
import { afterEach, describe, expect, it } from "vitest";
import { redirectGnmiFactory, type GnmiCapabilities, type GnmiUpdate } from "../src/discovery/gnmi.js";
import { addressTableOf, componentsOf, forwardingOf, instancesOf, interfacesOf, lldpNeighborsOf, mergeUpdates, OPENCONFIG_PATHS, snapshotFromGnmi, stripPrefixes, vrrpOf } from "../src/discovery/openconfig.js";
import { startFakeGnmi, type FakeGnmi } from "./fakeGnmi.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp } from "./helpers.js";
import { ARISTA_DEPTH, ARISTA_LEAF, CISCO_XR, JUNIPER_MX, NOKIA_SRL, type OpenConfigDevice } from "./openconfigFixtures.js";

/** What a Get of every path answers, as the seam hands it over: one update per table key. */
function updatesOf(device: OpenConfigDevice): GnmiUpdate[] {
  return Object.entries(device.paths).map(([path, value]) => ({ path, value }));
}
const capabilitiesOf = (device: OpenConfigDevice): GnmiCapabilities => ({ version: "0.10.0", encodings: device.encodings as GnmiCapabilities["encodings"], models: device.models, tls: true });
const read = (device: OpenConfigDevice, ip = "192.0.2.31") => snapshotFromGnmi(ip, mergeUpdates(updatesOf(device)), capabilitiesOf(device));

describe("the OpenConfig tree", () => {
  it("strips YANG module prefixes from keys, never from values", () => {
    expect(stripPrefixes({ "openconfig-interfaces:interface": [{ name: "Ethernet1", state: { "oper-status": "UP", "openconfig-if-ethernet:mac": "00:1c:73:00:00:01" } }] })).toEqual({
      interface: [{ name: "Ethernet1", state: { "oper-status": "UP", mac: "00:1c:73:00:00:01" } }],
    });
  });

  it("merges keyed updates into list entries, and one update per subtree, into the same shape", () => {
    const perEntry = mergeUpdates([
      { path: "/interfaces/interface[name=ge-0/0/0]/config", value: { description: "uplink" } },
      { path: "/interfaces/interface[name=ge-0/0/0]/state", value: { "oper-status": "UP" } },
      { path: "/interfaces/interface[name=ge-0/0/1]/state", value: { "oper-status": "DOWN" } },
    ]);
    const whole = mergeUpdates([
      {
        path: "/interfaces",
        value: {
          "openconfig-interfaces:interface": [
            { name: "ge-0/0/0", config: { description: "uplink" }, state: { "oper-status": "UP" } },
            { name: "ge-0/0/1", state: { "oper-status": "DOWN" } },
          ],
        },
      },
    ]);
    expect(perEntry).toEqual(whole);
    expect(interfacesOf(perEntry).map((item) => [item.name, item.alias, item.operStatus])).toEqual([
      ["ge-0/0/0", "uplink", "up"],
      ["ge-0/0/1", "", "down"],
    ]);
  });

  it("leaves out names that would reach a prototype, in a value, a path, or a key", () => {
    const names = ["__proto__", "constructor", "prototype", "openconfig-system:__proto__"];
    const updates = names.flatMap((name) => [
      { path: "/system/state", value: JSON.parse(`{"${name}": {"polluted": "yes", "prototype": {"polluted": "yes"}}, "hostname": "leaf1.example.com"}`) as unknown },
      { path: `/${name}`, value: { polluted: "yes" } },
      { path: `/${name}/prototype`, value: { polluted: "yes" } },
    ]);
    try {
      const tree = mergeUpdates([...updates, ...updates]);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(JSON.stringify(tree)).toBe('{"system":{"state":{"hostname":"leaf1.example.com"}}}');
    } finally {
      delete (Object.prototype as Record<string, unknown>).polluted;
    }
  });
});

describe("OpenConfig from four device families", () => {
  it("reads an Arista switch: system, interfaces, switch ports, a LAG, a VRF, BGP, LLDP, and hardware", () => {
    const { snapshot, identity } = read(ARISTA_LEAF);
    expect(identity).toEqual({ vendor: "Arista", platform: "Arista EOS", osVersion: "4.32.1F", role: "switch" });
    expect(snapshot).toMatchObject({ ip: "192.0.2.31", sysName: "leaf1.example.com", sysDescr: "Arista EOS 4.32.1F", model: "DCS-7050SX3-48YC8", serial: "LAB0000A031", sysObjectId: "" });
    expect(snapshot.uptimeSeconds).toBeGreaterThan(3 * 86_400 - 60);
    expect(snapshot.uptimeSeconds).toBeLessThan(3 * 86_400 + 60);
    const at = (name: string) => snapshot.interfaces.find((item) => item.name === name)!;
    expect(at("Ethernet1")).toMatchObject({ ifIndex: 1, alias: "to spine1", mtu: 9214, speedMbps: 100000, type: 6, mac: "00:1c:73:00:00:01", adminStatus: "up", operStatus: "up" });
    expect(at("Ethernet1").ipv4).toEqual([{ address: "192.0.2.130", prefix: 31 }]);
    expect(at("Ethernet2").switchport).toEqual({ mode: "access", accessVlan: 10, nativeVlan: null, trunkVlans: [] });
    expect(at("Ethernet2").speedMbps).toBe(1000);
    expect([at("Ethernet3").memberOf, at("Ethernet4").memberOf]).toEqual(["Port-Channel10", "Port-Channel10"]);
    expect(at("Ethernet4")).toMatchObject({ adminStatus: "down", operStatus: "down" });
    expect(at("Port-Channel10")).toMatchObject({ type: 161, switchport: { mode: "trunk", nativeVlan: 1, trunkVlans: [10, 20, 30, 31, 32] } });
    expect(at("Management1")).toMatchObject({ vrf: "MGMT", ipv4: [{ address: "198.51.100.31", prefix: 24 }] });
    expect(at("Loopback0")).toMatchObject({ type: 24, ipv6: [{ address: "2001:db8::31", prefix: 128 }] });
    expect(at("Ethernet1").vrf).toBeUndefined();
    expect(snapshot.vlans).toEqual([
      { id: 10, name: "USERS" },
      { id: 20, name: "VOICE" },
    ]);
    expect(snapshot.neighbors).toEqual([
      {
        protocol: "lldp",
        source: "gnmi",
        localInterface: "Ethernet1",
        remoteName: "spine1.example.com",
        remoteInterface: "Ethernet1",
        remotePlatform: "Arista Networks EOS version 4.32.1F running on an Arista DCS-7280",
        remoteIp: "192.0.2.1",
        remoteChassisId: "00:1c:73:aa:00:01",
        remoteCapabilities: "Bridge, Router",
      },
    ]);
    expect(snapshot.routingPeers.map((peer) => [peer.protocol, peer.remoteAddress, peer.localAddress, peer.remoteAs, peer.state, peer.up, peer.localId, peer.vrf, peer.source])).toEqual([
      ["bgp", "192.0.2.131", "192.0.2.130", 65001, "Established", true, "192.0.2.31", "", "gnmi"],
      ["bgp", "2001:db8::1", "", 65001, "Active", false, "192.0.2.31", "", "gnmi"],
    ]);
    // The software image is a component in OpenConfig, not hardware.
    expect(snapshot.components!.map((item) => [item.class, item.name, item.model, item.serial, item.parent, item.fru])).toEqual([
      ["chassis", "Chassis", "DCS-7050SX3-48YC8", "LAB0000A031", 0, null],
      ["powerSupply", "PowerSupply1", "PWR-500AC-F", "LAB0000P031", 1, true],
    ]);
  });

  it("reads a Cisco IOS XR router answered one entry per update: a subinterface in a VRF, OSPF, and BGP in the VRF", () => {
    const { snapshot, identity } = read(CISCO_XR, "198.51.100.32");
    expect(identity).toMatchObject({ vendor: "Cisco", platform: "Cisco IOS-XR", osVersion: "7.11.2", role: "router" });
    expect(snapshot).toMatchObject({ sysName: "core1.example.com", model: "NCS-5501-SE", serial: "LAB0000C032" });
    expect(snapshot.interfaces.map((item) => [item.name, item.ipv4.map((entry) => `${entry.address}/${entry.prefix}`).join(), item.vrf ?? ""])).toEqual([
      ["GigabitEthernet0/0/0/0", "198.51.100.1/30", ""],
      ["GigabitEthernet0/0/0/0.100", "203.0.113.1/30", "CUST-A"],
      ["MgmtEth0/RP0/CPU0/0", "198.51.100.32/24", ""],
    ]);
    // No ifindex in the answer: each interface still gets a number of its own.
    expect(new Set(snapshot.interfaces.map((item) => item.ifIndex)).size).toBe(3);
    expect(snapshot.interfaces.find((item) => item.name === "GigabitEthernet0/0/0/0.100")).toMatchObject({ alias: "customer A", type: 136 });
    expect(snapshot.neighbors.map((item) => [item.localInterface, item.remoteName, item.remoteInterface, item.remoteIp])).toEqual([["GigabitEthernet0/0/0/0", "dist1", "Ethernet49", ""]]);
    expect(snapshot.routingPeers.map((peer) => [peer.protocol, peer.remoteAddress, peer.remoteId, peer.localInterface, peer.state, peer.up, peer.vrf])).toEqual([
      ["ospf", "198.51.100.2", "192.0.2.10", "GigabitEthernet0/0/0/0", "Full", true, ""],
      ["bgp", "203.0.113.2", "", "", "Idle", false, "CUST-A"],
    ]);
  });

  it("reads a Juniper router answered one container per update, with no hardware", () => {
    const { snapshot, identity } = read(JUNIPER_MX, "198.51.100.33");
    expect(identity).toMatchObject({ vendor: "Juniper", platform: "Junos", osVersion: "23.4R1.10" });
    expect(snapshot.sysName).toBe("edge1");
    expect(snapshot.interfaces.map((item) => [item.ifIndex, item.name, item.alias, item.ipv4[0]?.address])).toEqual([
      [513, "ge-0/0/0", "to core1", "198.51.100.5"],
      [1, "fxp0", "", "198.51.100.33"],
    ]);
    expect(snapshot.neighbors.map((item) => [item.localInterface, item.remoteName, item.remoteInterface, item.remoteIp])).toEqual([["ge-0/0/0", "core1.example.com", "GigabitEthernet0/0/0/0", "198.51.100.32"]]);
    expect(snapshot.routingPeers.map((peer) => [peer.protocol, peer.remoteAddress, peer.remoteAs, peer.up])).toEqual([["bgp", "198.51.100.6", 64500, true]]);
    expect(snapshot.components).toEqual([]);
    expect(snapshot.model).toBe("");
  });

  it("reads a Nokia SR Linux switch", () => {
    const { snapshot, identity } = read(NOKIA_SRL, "198.51.100.34");
    expect(identity).toMatchObject({ vendor: "Nokia", platform: "Nokia SR Linux", osVersion: "v24.10.1", role: "switch" });
    expect(snapshot).toMatchObject({ sysName: "leaf2", model: "7220 IXR-D2L", serial: "LAB0000N034" });
    expect(snapshot.interfaces[0]).toMatchObject({ name: "ethernet-1/1", mac: "1a:2b:3c:00:00:01", speedMbps: 25000 });
    expect(lldpNeighborsOf(mergeUpdates(updatesOf(NOKIA_SRL)))[0]).toMatchObject({ remoteName: "spine1.example.com", remoteInterface: "Ethernet2" });
  });

  it("keeps what it cannot place out, without failing: unknown types, odd values, an empty tree", () => {
    const tree = mergeUpdates([
      { path: "/interfaces/interface[name=x1]/state", value: { "oper-status": "TESTING", mtu: "not a number", type: "iana-if-type:someNewType" } },
      { path: "/components/component[name=fan9]/state", value: { type: "openconfig-platform-types:FAN", "serial-no": "LAB0000F009" } },
      { path: "/network-instances/network-instance[name=default]/vlans/vlan[vlan-id=5000]/config", value: { name: "too high" } },
    ]);
    expect(interfacesOf(tree)[0]).toMatchObject({ name: "x1", operStatus: "testing", mtu: null, type: null });
    expect(componentsOf(tree).components.map((item) => item.class)).toEqual(["fan"]);
    expect(instancesOf(tree).vlans).toEqual([]);
    const empty = snapshotFromGnmi("192.0.2.99", {}, null);
    expect(empty.snapshot).toMatchObject({ sysName: "", interfaces: [], neighbors: [], routingPeers: [], sysDescr: "Read over gNMI" });
    expect(empty.identity.platform).toBe("");
  });
});

// --- scans over the seam ---------------------------------------------------------------------------------------

const GNMI_USER = "gnmi-reader";
const GNMI_PASSWORD = "placeholder-gnmi-pass";
const COMMUNITY = "placeholder-community";

let test: TestApp | undefined;
const servers: FakeGnmi[] = [];
afterEach(async () => {
  await test?.close();
  test = undefined;
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

/** Start a fake gNMI device for each address, then the app with the seam pointing each address's port 9339 at it. */
async function setup(gnmi: Record<string, OpenConfigDevice & { username?: string; password?: string }>, agents: Record<string, FakeAgent> = {}) {
  const table: Record<string, Record<number, number>> = {};
  const fakes: Record<string, FakeGnmi> = {};
  for (const [address, device] of Object.entries(gnmi)) {
    const fake = await startFakeGnmi({ username: device.username ?? GNMI_USER, password: device.password ?? GNMI_PASSWORD, ...device }, "plaintext");
    servers.push(fake);
    fakes[address] = fake;
    table[address] = { 9339: fake.port };
  }
  const calls: string[] = [];
  test = await makeTestApp({ gnmiFactory: redirectGnmiFactory(table), snmpFactory: fakeSnmpFactory(agents, calls) });
  const admin = await adminAgent(test);
  const gnmiCredential = await admin.post("/api/credentials").send({ kind: "gnmi", name: "Lab gNMI", username: GNMI_USER, secrets: { secret: GNMI_PASSWORD }, plaintext: true });
  expect(gnmiCredential.status, JSON.stringify(gnmiCredential.body)).toBe(201);
  const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
  return { admin, fakes, calls, gnmiId: gnmiCredential.body.credential.id as number, snmpId: snmp.body.credential.id as number };
}

async function scan(admin: Awaited<ReturnType<typeof setup>>["admin"], body: Record<string, unknown>) {
  const created = await admin.post("/api/networks").send({ name: "Fabric", snmpTimeoutMs: 250, ...body });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const networkId = created.body.network.id as number;
  const started = await admin.post(`/api/networks/${networkId}/scan`).send();
  await test!.ctx.discovery.idle();
  const run = await admin.get(`/api/scans/${started.body.run.id}`);
  return { networkId, run: run.body.run, log: run.body.log as string, network: created.body.network };
}

type Detail = { device: Record<string, unknown>; interfaces: Record<string, unknown>[]; neighbors: Record<string, unknown>[]; routingPeers: Record<string, unknown>[] };
async function devices(admin: Awaited<ReturnType<typeof setup>>["admin"]): Promise<(name: string) => Detail> {
  const list = (await admin.get("/api/devices")).body.items as { id: number; name: string }[];
  const detail = new Map<string, Detail>();
  for (const item of list) detail.set(item.name, (await admin.get(`/api/devices/${item.id}`)).body as Detail);
  return (name) => {
    const found = detail.get(name);
    expect(found, `device ${name} among ${[...detail.keys()].join(", ")}`).toBeTruthy();
    return found!;
  };
}

const spine = (agentName = "spine1.example.com") =>
  syntheticDevice({
    sysName: agentName,
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7280",
    sysDescr: "Arista Networks EOS version 4.32.1F running on an Arista DCS-7280",
    community: COMMUNITY,
    interfaces: [
      { ifIndex: 1, name: "Ethernet1", ip: "192.0.2.131", mask: "255.255.255.254" },
      { ifIndex: 2, name: "Ethernet2" },
      { ifIndex: 99, name: "Loopback0", ip: "192.0.2.1", mask: "255.255.255.255" },
    ],
    lldp: [
      { localPort: 1, remoteName: "leaf1.example.com", remotePort: "Ethernet1", remoteIp: "192.0.2.31" },
      { localPort: 2, remoteName: "leaf2", remotePort: "ethernet-1/1", remoteIp: "198.51.100.34" },
    ],
    bgp: [{ remote: "192.0.2.130", as: 65031, state: 6, local: "192.0.2.131" }],
  });

describe("hosts, VRRP, and IS-IS in OpenConfig (#304)", () => {
  const tree = mergeUpdates(updatesOf(ARISTA_DEPTH));

  it("reads the learned MAC addresses, and the ARP and IPv6 neighbor tables without link-local addresses", () => {
    expect(forwardingOf(tree, interfacesOf(tree))).toEqual([
      { mac: "02:00:5e:00:87:50", interface: "Ethernet5", vlan: 10 },
      { mac: "02:00:5e:00:87:51", interface: "Ethernet6", vlan: 10 },
      { mac: "02:00:5e:00:87:e5", interface: "Ethernet1", vlan: 10 },
    ]);
    expect(addressTableOf(tree)).toEqual([
      { ip: "192.0.2.229", mac: "02:00:5e:00:87:e5", interface: "Ethernet1" },
      { ip: "203.0.113.89", mac: "02:00:5e:00:87:50", interface: "Vlan10" },
      { ip: "2001:db8:87::51", mac: "02:00:5e:00:87:51", interface: "Vlan10" },
    ]);
  });

  it("reads a VRRP group without saying who is the master, which OpenConfig does not", () => {
    expect(vrrpOf(tree)).toEqual([{ kind: "vrrp", interface: "Vlan10", group: 10, addresses: ["203.0.113.92"], role: "", state: "", priority: 120, unit: "", mode: "", peers: [] }]);
    expect(interfacesOf(tree).find((item) => item.name === "Vlan10")!.ipv4).toEqual([{ address: "203.0.113.87", prefix: 28 }]);
  });

  it("reads one IS-IS neighbor for the two levels of a circuit, with the level that is up", () => {
    expect(instancesOf(tree).peers).toEqual([
      { protocol: "isis", source: "gnmi", localInterface: "Ethernet1", localAddress: "", remoteAddress: "192.0.2.229", remoteId: "1980.5110.0229", localId: "1980.5110.0087", remoteAs: null, state: "Up", up: true, vrf: "" },
    ]);
  });

  it("collects hosts only when asked, and keeps what is stored when the device does not answer for its instances", () => {
    const depth = (reads?: { arp: boolean; fdb: boolean }, from = tree) => snapshotFromGnmi("203.0.113.87", from, capabilitiesOf(ARISTA_DEPTH), reads).snapshot;
    expect(depth().fdb).toBeUndefined();
    expect(depth().arp).toEqual([]);
    expect(depth({ arp: true, fdb: true }).fdb).toHaveLength(3);
    const { ["network-instances"]: _gone, ...rest } = tree;
    expect(depth({ arp: true, fdb: true }, rest).fdb).toBeUndefined();
  });
});

describe("gNMI network settings", () => {
  it("validates the mode, port, and credentials, and keeps them when a script leaves them out", async () => {
    const { admin, gnmiId, snmpId } = await setup({});
    const base = { name: "Fabric", targets: "192.0.2.31", snmpCredentialIds: [snmpId] };
    const noCredential = await admin.post("/api/networks").send({ ...base, gnmiMode: "fallback" });
    expect(noCredential.status).toBe(400);
    expect(noCredential.body.error).toBe("gnmiCredentialIds: Choose a gNMI credential, or turn gNMI off.");
    const wrongKind = await admin.post("/api/networks").send({ ...base, gnmiMode: "prefer", gnmiCredentialIds: [snmpId] });
    expect(wrongKind.body.error).toBe("gnmiCredentialIds: Choose gNMI credentials only.");
    const badPort = await admin.post("/api/networks").send({ ...base, gnmiMode: "prefer", gnmiCredentialIds: [gnmiId], gnmiPort: 70000 });
    expect(badPort.status).toBe(400);
    const badMode = await admin.post("/api/networks").send({ ...base, gnmiMode: "always", gnmiCredentialIds: [gnmiId] });
    expect(badMode.status).toBe(400);
    // gNMI alone is enough: no SNMP credential is needed.
    const gnmiOnly = await admin.post("/api/networks").send({ name: "gNMI only", targets: "192.0.2.31", gnmiMode: "prefer", gnmiCredentialIds: [gnmiId], gnmiPort: 57400 });
    expect(gnmiOnly.status, JSON.stringify(gnmiOnly.body)).toBe(201);
    expect(gnmiOnly.body.network).toMatchObject({ gnmiMode: "prefer", gnmiPort: 57400, gnmiCredentialIds: [gnmiId], snmpCredentialIds: [] });
    const fresh = await admin.post("/api/networks").send(base);
    expect(fresh.body.network).toMatchObject({ gnmiMode: "off", gnmiPort: 9339, gnmiCredentialIds: [] });
    // A script written before #156 does not send the gNMI fields: an update keeps them.
    const id = gnmiOnly.body.network.id as number;
    const updated = await admin.put(`/api/networks/${id}`).send({ name: "gNMI only", targets: "192.0.2.31/32", snmpCredentialIds: [snmpId] });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.network).toMatchObject({ gnmiMode: "prefer", gnmiPort: 57400, gnmiCredentialIds: [gnmiId], targets: "192.0.2.31/32" });
    const off = await admin.put(`/api/networks/${id}`).send({ name: "gNMI only", targets: "192.0.2.31", snmpCredentialIds: [snmpId], gnmiMode: "off" });
    expect(off.body.network.gnmiMode).toBe("off");
    expect((await admin.get(`/api/networks/${id}`)).body.network.gnmiMode).toBe("off");
  });

  it("says which networks use a gNMI credential, and refuses to delete one in use", async () => {
    const { admin, gnmiId } = await setup({});
    const made = await admin.post("/api/networks").send({ name: "gNMI only", targets: "192.0.2.31", gnmiMode: "prefer", gnmiCredentialIds: [gnmiId] });
    const id = made.body.network.id as number;
    expect((await admin.get(`/api/credentials/${gnmiId}`)).body.credential.usedBy).toEqual([{ id, name: "gNMI only" }]);
    const refused = await admin.delete(`/api/credentials/${gnmiId}`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe("Remove this credential from gNMI only first.");
    await admin.delete(`/api/networks/${id}`);
    expect((await admin.delete(`/api/credentials/${gnmiId}`)).status).toBe(200);
  });

  it("refuses gNMI on a cloud network", async () => {
    const { admin, gnmiId } = await setup({});
    const aws = await admin.post("/api/credentials").send({ kind: "aws", name: "Lab AWS", username: "AKIAEXAMPLEEXAMPLE00", secrets: { secret: "placeholder-aws-secret" } });
    const refused = await admin
      .post("/api/networks")
      .send({ name: "Cloud", kind: "aws", cloudCredentialId: aws.body.credential.id, cloudScope: "us-east-1", gnmiMode: "prefer", gnmiCredentialIds: [gnmiId] });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("gnmiMode: A cloud network is read through its provider's API, not over gNMI.");
  });
});

describe("scans over gNMI", () => {
  it("off: never dials gNMI, even with a credential chosen", async () => {
    const { admin, fakes, gnmiId, snmpId } = await setup({ "192.0.2.31": ARISTA_LEAF });
    const { run } = await scan(admin, { targets: "192.0.2.31", snmpCredentialIds: [snmpId], gnmiCredentialIds: [gnmiId] });
    expect(run.status).toBe("completed");
    expect(run.devicesFound).toBe(0);
    expect(fakes["192.0.2.31"]!.calls).toEqual([]);
  });

  it("prefer: reads each device over gNMI with Capabilities and one Get per path, in JSON_IETF, and stores it read by gNMI", async () => {
    const { admin, fakes, gnmiId } = await setup({ "192.0.2.31": ARISTA_LEAF, "198.51.100.32": CISCO_XR });
    const { run, log } = await scan(admin, { targets: "192.0.2.31\n198.51.100.32", gnmiMode: "prefer", gnmiCredentialIds: [gnmiId] });
    expect(run.status, log).toBe("completed");
    expect(run.devicesFound).toBe(2);
    expect(log).toContain("gNMI on port 9339 first (1 gNMI credential)");
    expect(log).toContain("192.0.2.31: leaf1.example.com, Arista EOS, over gNMI, 7 interfaces, 1 neighbor, 2 routing neighbors (new).");
    for (const fake of Object.values(fakes)) {
      expect(fake.calls.map((call) => call.method)).toEqual(["Capabilities", "Get", "Get", "Get", "Get", "Get"]);
      expect(fake.calls.filter((call) => call.method === "Get").map((call) => call.paths)).toEqual(OPENCONFIG_PATHS.map((path) => [path]));
      expect(new Set(fake.calls.filter((call) => call.method === "Get").map((call) => call.encoding))).toEqual(new Set(["JSON_IETF"]));
      expect(new Set(fake.calls.map((call) => call.username))).toEqual(new Set([GNMI_USER]));
    }
    const detail = await devices(admin);
    expect(detail("leaf1.example.com").device).toMatchObject({ polledVia: "gnmi", platform: "Arista EOS", vendor: "Arista", osVersion: "4.32.1F", model: "DCS-7050SX3-48YC8", serial: "LAB0000A031", role: "switch", gnmiCredentialName: "Lab gNMI", snmpCredentialName: "" });
    expect(detail("core1.example.com").device).toMatchObject({ polledVia: "gnmi", platform: "Cisco IOS-XR", role: "router" });
    const port = detail("leaf1.example.com").interfaces.find((item) => item.name === "Port-Channel10");
    expect(port?.switchport).toMatchObject({ mode: "trunk", nativeVlan: 1, trunkVlans: [10, 20, 30, 31, 32] });
    expect(detail("leaf1.example.com").routingPeers.map((peer) => peer.source)).toEqual(["gnmi", "gnmi"]);
    // A device read over gNMI keeps the credential that answered, for the next scan to try first.
    expect(test!.ctx.db.get<{ gnmi_credential_id: number }>("SELECT gnmi_credential_id FROM devices WHERE management_ip = '192.0.2.31'")?.gnmi_credential_id).toBe(gnmiId);
  });

  it("stores a switch's hosts with their addresses, its VRRP group, and its IS-IS neighbor (#304)", async () => {
    const { admin, gnmiId } = await setup({ "203.0.113.87": ARISTA_DEPTH });
    const { run, log } = await scan(admin, { targets: "203.0.113.87", gnmiMode: "prefer", gnmiCredentialIds: [gnmiId], collectEndpoints: true });
    expect(run.devicesFound, log).toBe(1);
    const id = (await admin.get("/api/devices")).body.items[0].id as number;
    const hosts = (await admin.get(`/api/devices/${id}/endpoints`)).body.items as { interface: string; vlan: number; mac: string; ips: string[] }[];
    // Not the router behind Ethernet1, which has an LLDP neighbor.
    expect(hosts.map((host) => [host.interface, host.vlan, host.mac, host.ips])).toEqual([
      ["Ethernet5", 10, "02:00:5e:00:87:50", ["203.0.113.89"]],
      ["Ethernet6", 10, "02:00:5e:00:87:51", ["2001:db8:87::51"]],
    ]);
    const detail = (await admin.get(`/api/devices/${id}`)).body;
    expect(detail.redundancy).toMatchObject([{ kind: "vrrp", group: 10, interface: "Vlan10", addresses: ["203.0.113.92"], role: "", priority: 120 }]);
    expect(detail.routingPeers).toMatchObject([{ protocol: "isis", state: "Up", remoteAddress: "192.0.2.229" }]);
  });

  it("asks a device that offers only JSON in JSON", async () => {
    const { admin, fakes, gnmiId } = await setup({ "198.51.100.33": JUNIPER_MX });
    const { run, log } = await scan(admin, { targets: "198.51.100.33", gnmiMode: "prefer", gnmiCredentialIds: [gnmiId] });
    expect(run.devicesFound, log).toBe(1);
    expect(new Set(fakes["198.51.100.33"]!.calls.filter((call) => call.method === "Get").map((call) => call.encoding))).toEqual(new Set(["JSON"]));
    // Juniper's fixture has no /components: the scan log names the path, and the rest is stored.
    expect(log).toContain("198.51.100.33: over gNMI, no answer for /components; read the rest.");
    expect((await devices(admin))("edge1").device).toMatchObject({ polledVia: "gnmi", platform: "Junos" });
  });

  it("refuses a device that offers no JSON encoding, and one that serves none of the paths", async () => {
    const { admin, gnmiId } = await setup({
      "192.0.2.41": { ...ARISTA_LEAF, encodings: ["PROTO", "ASCII"] },
      "192.0.2.42": { ...ARISTA_LEAF, paths: { "/openconfig-other/state": { x: 1 } } },
    });
    const { run, log } = await scan(admin, { targets: "192.0.2.41\n192.0.2.42", gnmiMode: "prefer", gnmiCredentialIds: [gnmiId] });
    expect(run.devicesFound).toBe(0);
    expect(log).toContain("192.0.2.41: gNMI answered with Lab gNMI, but offers neither JSON_IETF nor JSON (PROTO, ASCII), so NerdPoll cannot read it.");
    expect(log).toContain("192.0.2.42: gNMI answered with Lab gNMI, but none of the OpenConfig paths NerdPoll reads (/system/state, /interfaces, /lldp, /network-instances, /components).");
  });

  it("names a wrong password in the scan log, and tries the next credential", async () => {
    const { admin, gnmiId } = await setup({ "192.0.2.31": ARISTA_LEAF });
    const wrong = await admin.post("/api/credentials").send({ kind: "gnmi", name: "Old gNMI", username: GNMI_USER, secrets: { secret: "placeholder-old-pass" }, plaintext: true });
    const { run, log } = await scan(admin, { targets: "192.0.2.31", gnmiMode: "prefer", gnmiCredentialIds: [wrong.body.credential.id, gnmiId] });
    expect(run.devicesFound, log).toBe(1);
    expect(log).toMatch(/192\.0\.2\.31: gNMI with Old gNMI failed: 192\.0\.2\.31:9339 refused the user name or password/);
    expect(log).not.toContain("placeholder-old-pass");
  });

  it("prefer: a device that does not answer gNMI is read over SNMP", async () => {
    const { admin, fakes, gnmiId, snmpId } = await setup({ "192.0.2.31": ARISTA_LEAF }, { "192.0.2.1": spine() });
    const { run, log } = await scan(admin, { targets: "192.0.2.1\n192.0.2.31", snmpCredentialIds: [snmpId], gnmiMode: "prefer", gnmiCredentialIds: [gnmiId] });
    expect(run.devicesFound, log).toBe(2);
    expect(log).toContain("192.0.2.1: Nothing answers gNMI at 192.0.2.1:9339: the connection was refused.");
    const detail = await devices(admin);
    expect(detail("spine1.example.com").device).toMatchObject({ polledVia: "snmp", gnmiCredentialName: "" });
    expect(detail("leaf1.example.com").device).toMatchObject({ polledVia: "gnmi", gnmiCredentialName: "Lab gNMI" });
    expect(fakes["192.0.2.31"]!.calls.length).toBe(6);
  });

  it("fallback: SNMP first; gNMI only for the device SNMP does not answer, and quietly where nothing listens", async () => {
    const { admin, fakes, gnmiId, snmpId, calls } = await setup({ "192.0.2.31": ARISTA_LEAF }, { "192.0.2.1": spine() });
    const { run, log } = await scan(admin, { targets: "192.0.2.1\n192.0.2.31\n192.0.2.77", snmpCredentialIds: [snmpId], gnmiMode: "fallback", gnmiCredentialIds: [gnmiId] });
    expect(run.devicesFound, log).toBe(2);
    expect(log).toContain("gNMI on port 9339 when SNMP does not answer (1 gNMI credential)");
    expect(log).not.toContain("192.0.2.1: Nothing answers gNMI");
    expect(log).not.toContain("192.0.2.77: Nothing answers gNMI");
    expect(calls.some((call) => call.includes("192.0.2.31"))).toBe(true);
    const detail = await devices(admin);
    expect(detail("spine1.example.com").device.polledVia).toBe("snmp");
    expect(detail("leaf1.example.com").device.polledVia).toBe("gnmi");
    expect(fakes["192.0.2.31"]!.calls[0]?.method).toBe("Capabilities");
  });

  it("joins gNMI and SNMP devices by LLDP into one network for consumers", async () => {
    const { admin, gnmiId, snmpId } = await setup({ "192.0.2.31": ARISTA_LEAF, "198.51.100.34": NOKIA_SRL }, { "192.0.2.1": spine() });
    const { networkId, log } = await scan(admin, { targets: "192.0.2.1\n192.0.2.31\n198.51.100.34", snmpCredentialIds: [snmpId], gnmiMode: "fallback", gnmiCredentialIds: [gnmiId] });
    const topology = (await admin.get(`/api/networks/${networkId}/topology`)).body;
    const devices = topology.devices as { id: number; name: string; polledVia: string }[];
    expect(devices.map((device) => device.name).sort(), log).toEqual(["leaf1.example.com", "leaf2", "spine1.example.com"]);
    const id = (name: string) => devices.find((device) => device.name === name)!.id;
    expect(devices.find((device) => device.name === "leaf2")!.polledVia).toBe("gnmi");
    type Link = { a: { deviceId: number; interface: string }; b: { deviceId: number | null; interface: string } };
    const links = (topology.links as Link[]).map((link) => [`${link.a.deviceId}:${link.a.interface}`, `${link.b.deviceId}:${link.b.interface}`].sort().join(" — "));
    expect(links).toContain([`${id("leaf1.example.com")}:Ethernet1`, `${id("spine1.example.com")}:Ethernet1`].sort().join(" — "));
    expect(links).toContain([`${id("leaf2")}:ethernet-1/1`, `${id("spine1.example.com")}:Ethernet2`].sort().join(" — "));
  });

  it("only Capabilities and Get ever reach a device: no Set, no Subscribe", async () => {
    const { admin, fakes, gnmiId, snmpId } = await setup({ "192.0.2.31": ARISTA_LEAF, "198.51.100.32": CISCO_XR, "198.51.100.33": JUNIPER_MX });
    await scan(admin, { targets: "192.0.2.31\n198.51.100.32\n198.51.100.33", snmpCredentialIds: [snmpId], gnmiMode: "prefer", gnmiCredentialIds: [gnmiId] });
    const methods = new Set(Object.values(fakes).flatMap((fake) => fake.calls.map((call) => call.method)));
    expect(methods).toEqual(new Set(["Capabilities", "Get"]));
  });

  it("a device that answers both is read by whichever the mode puts first, and stays one device", async () => {
    const { admin, fakes, gnmiId, snmpId } = await setup({ "192.0.2.31": ARISTA_LEAF }, { "192.0.2.31": spine("leaf1.example.com") });
    const first = await scan(admin, { targets: "192.0.2.31", snmpCredentialIds: [snmpId], gnmiMode: "fallback", gnmiCredentialIds: [gnmiId] });
    expect(first.run.devicesFound, first.log).toBe(1);
    // SNMP answers, so gNMI is never dialled.
    expect(fakes["192.0.2.31"]!.calls).toEqual([]);
    const before = (await devices(admin))("leaf1.example.com").device;
    expect(before).toMatchObject({ polledVia: "snmp", snmpCredentialName: "Lab", gnmiCredentialName: "" });

    const prefer = await admin.put(`/api/networks/${first.networkId}`).send({ name: "Fabric", targets: "192.0.2.31", snmpCredentialIds: [snmpId], gnmiMode: "prefer" });
    expect(prefer.status, JSON.stringify(prefer.body)).toBe(200);
    const again = await admin.post(`/api/networks/${first.networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    const run = (await admin.get(`/api/scans/${again.body.run.id}`)).body;
    expect(run.run, run.log).toMatchObject({ devicesFound: 1, devicesNew: 0 });
    expect(run.log).toContain("192.0.2.31: leaf1.example.com, Arista EOS, over gNMI, 7 interfaces");
    const after = (await devices(admin))("leaf1.example.com").device;
    expect(after).toMatchObject({ id: before.id, polledVia: "gnmi", gnmiCredentialName: "Lab gNMI", snmpCredentialName: "" });
    expect((await admin.get("/api/devices")).body.items).toHaveLength(1);
  });

  it("scans a device again over gNMI without duplicating it", async () => {
    const { admin, gnmiId } = await setup({ "192.0.2.31": ARISTA_LEAF });
    const { networkId } = await scan(admin, { targets: "192.0.2.31", gnmiMode: "prefer", gnmiCredentialIds: [gnmiId] });
    const again = await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    const run = (await admin.get(`/api/scans/${again.body.run.id}`)).body.run;
    expect(run).toMatchObject({ devicesFound: 1, devicesNew: 0 });
    expect((await admin.get("/api/devices")).body.items).toHaveLength(1);
  });
});
