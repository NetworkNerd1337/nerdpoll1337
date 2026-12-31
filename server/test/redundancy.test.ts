// Redundancy (#296): HSRP and VRRP groups and firewall pairs, read over SNMP,
// joined to their other members from stored data, and compared between scans.
// Synthetic devices only.
import { afterEach, describe, expect, it } from "vitest";
import { redundancyText, type RedundancyRow } from "../src/devices/redundancy.js";
import { collectRedundancy } from "../src/discovery/redundancy.js";
import { eventsFromChanges } from "../src/webhooks/events.js";
import { CHECKPOINT, PAN, setCiscoFailover, setFortiHa, setHsrp, setVrrp, SOPHOS } from "./depthMibs.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const HOST = "192.0.2.81";
const IOS = { sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, C3750 Software (C3750-IPSERVICESK9-M), Version 15.0(2)SE11" };
const JUNOS = { sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.29", sysDescr: "Juniper Networks, Inc. mx240 internet router, kernel JUNOS 21.4R3" };
const FORTIGATE = { sysObjectId: "1.3.6.1.4.1.12356.101.1.1000", sysDescr: "" };
const ASA = { sysObjectId: "1.3.6.1.4.1.9.1.2114", sysDescr: "Cisco Adaptive Security Appliance Version 9.16(4)" };
const PALO = { sysObjectId: "1.3.6.1.4.1.25461.2.3.38", sysDescr: "Palo Alto Networks PA-3200 series firewall" };
const GAIA = { sysObjectId: "1.3.6.1.4.1.2620.1.6.123.1.62", sysDescr: "Linux fw 3.10.0" };
const SFOS = { sysObjectId: "1.3.6.1.4.1.2604.5", sysDescr: "" };

type Facts = { sysObjectId: string; sysDescr: string };
const device = (sysName: string, facts: Facts, interfaces: Parameters<typeof syntheticDevice>[0]["interfaces"], serial?: string) => syntheticDevice({ sysName, ...facts, community: COMMUNITY, interfaces, ...(serial ? { serial, model: "LAB" } : {}) });
const read = async (agent: FakeAgent, facts: Facts, serial = "") => {
  const client = fakeSnmpFactory({ [HOST]: agent })(HOST, { id: 1, name: "lab", kind: "snmp_v2c", community: COMMUNITY }, { port: 161, timeoutMs: 250, retries: 0 });
  return collectRedundancy(client, facts, [{ ifIndex: 10, name: "Vlan10", ipv4: [{ address: "198.51.100.2" }] }], serial);
};

describe("reading gateway groups", () => {
  it("reads HSRP: the group, the shared address, the role, and who has the other one", async () => {
    const agent = setHsrp(device("r1", IOS, []), { ifIndex: 10, group: 10, address: "198.51.100.1", state: 5, priority: 90, active: "198.51.100.3", standby: "198.51.100.2" });
    expect(await read(agent, IOS)).toEqual({
      unanswered: [],
      items: [{ kind: "hsrp", interface: "Vlan10", group: 10, addresses: ["198.51.100.1"], role: "standby", state: "Standby", priority: 90, unit: "", mode: "", peers: [{ name: "", serial: "", address: "198.51.100.3", state: "Active" }] }],
    });
  });

  it("reads VRRP versions 2 and 3, over IPv4 and IPv6, and a group both MIBs list once", async () => {
    const agent = device("r1", JUNOS, []);
    setVrrp(agent, 2, { ifIndex: 10, group: 20, addresses: ["198.51.100.1"], state: 3, priority: 200, master: "198.51.100.2" });
    setVrrp(agent, 3, { ifIndex: 10, group: 20, addresses: ["198.51.100.1"], state: 3, priority: 200, master: "198.51.100.2" });
    setVrrp(agent, 3, { ifIndex: 10, group: 21, addresses: ["2001:db8:10::1"], state: 2, priority: 90, master: "2001:db8:10::3" });
    const { items } = await read(agent, JUNOS);
    expect(items.map((item) => [item.kind, item.group, item.addresses, item.role, item.state, item.priority, item.peers.map((peer) => peer.address)])).toEqual([
      ["vrrp", 20, ["198.51.100.1"], "active", "Master", 200, []],
      ["vrrp", 21, ["2001:db8:10::1"], "standby", "Backup", 90, ["2001:db8:10::3"]],
    ]);
  });

  it("says which kinds a device did not answer for", async () => {
    const agent = device("r1", IOS, []);
    agent.silentTables = ["1.3.6.1.4.1.9.9.106.1.2.1.1.15"];
    expect(await read(agent, IOS)).toEqual({ items: [], unanswered: ["hsrp"] });
  });
});

describe("reading firewall pairs", () => {
  it("reads a FortiGate's place in its cluster by serial number, and nothing from a standalone one", async () => {
    const units = [{ serial: "FGLAB0000001", name: "fw-a" }, { serial: "FGLAB0000002", name: "fw-b" }];
    const pairOf = async (serial: string, mode = 3) => (await read(setFortiHa(device("fw", FORTIGATE, []), units, "FGLAB0000001", mode), FORTIGATE, serial)).items;
    expect(await pairOf("FGLAB0000001")).toMatchObject([{ kind: "ha", role: "active", state: "Primary", mode: "active-passive", priority: 128, peers: [{ name: "fw-b", serial: "FGLAB0000002", state: "Secondary" }] }]);
    expect(await pairOf("FGLAB0000002")).toMatchObject([{ role: "standby", state: "Secondary", peers: [{ name: "fw-a", state: "Primary" }] }]);
    expect(await pairOf("FGLAB0000002", 2)).toMatchObject([{ role: "active", state: "Secondary", mode: "active-active" }]);
    expect(await pairOf("FGLAB0000001", 1)).toEqual([]);
  });

  it("reads Palo Alto's state and its peer's, which has no name", async () => {
    const agent = device("fw", PALO, []);
    const set = (own: string, peer: string, mode: string) => [own, peer, mode].forEach((value, i) => agent.values.set(`${PAN}.${11 + i}.0`, Buffer.from(value)));
    set("passive", "active", "Active-Passive");
    expect((await read(agent, PALO)).items).toMatchObject([{ role: "standby", state: "passive", mode: "active-passive", peers: [{ name: "", serial: "", state: "active" }] }]);
    set("non-functional", "active", "active-passive");
    expect((await read(agent, PALO)).items).toMatchObject([{ role: "", state: "non-functional" }]);
    set("disabled", "unknown", "disabled");
    expect((await read(agent, PALO)).items).toEqual([]);
  });

  it("reads which unit of an ASA pair a device is, and does not guess when the device does not say", async () => {
    const failover = setCiscoFailover(device("fw", ASA, []), "secondary", { primary: 9, secondary: 10 });
    expect((await read(failover, ASA)).items).toMatchObject([{ unit: "secondary", role: "standby", state: "Standby", mode: "active-standby", peers: [{ state: "Active" }] }]);
    failover.values.set("1.3.6.1.4.1.9.9.147.1.2.1.1.1.2.7", Buffer.from(""));
    expect((await read(failover, ASA)).items).toMatchObject([{ unit: "", role: "", state: "Member" }]);
    // Down (3) and no such unit: there is no failover.
    expect((await read(setCiscoFailover(device("fw", ASA, []), "primary", { primary: 3, secondary: 3 }), ASA)).items).toEqual([]);
    // A router is not asked for a firewall's objects.
    expect((await read(setCiscoFailover(device("r", IOS, []), "primary", { primary: 9, secondary: 10 }), IOS)).items).toEqual([]);
  });

  it("reads Check Point's state with the shared addresses, and Sophos' with the peer's serial number", async () => {
    const gaia = device("fw", GAIA, []);
    gaia.values.set(`${CHECKPOINT}.5.0`, Buffer.from("yes"));
    gaia.values.set(`${CHECKPOINT}.6.0`, Buffer.from("active"));
    gaia.values.set(`${CHECKPOINT}.15.1.3.1.0`, "198.51.100.1");
    expect((await read(gaia, GAIA)).items).toMatchObject([{ role: "active", state: "active", mode: "ClusterXL", addresses: ["198.51.100.1"] }]);
    const sfos = device("fw", SFOS, []);
    sfos.values.set(`${SOPHOS}.1.0`, 1);
    sfos.values.set(`${SOPHOS}.3.0`, Buffer.from("SFLAB0000002"));
    sfos.values.set(`${SOPHOS}.4.0`, 1);
    sfos.values.set(`${SOPHOS}.5.0`, 3);
    sfos.values.set(`${SOPHOS}.6.0`, Buffer.from("Active-Passive"));
    expect((await read(sfos, SFOS)).items).toMatchObject([{ role: "standby", state: "Auxiliary", mode: "active-passive", peers: [{ serial: "SFLAB0000002", state: "Primary" }] }]);
  });
});

describe("a device's redundancy in a few words", () => {
  const row = (kind: RedundancyRow["kind"], role: RedundancyRow["role"], state = "") => ({ kind, role, state }) as RedundancyRow;
  it("says one role once, and counts when they differ", () => {
    expect(redundancyText([])).toBe("");
    expect(redundancyText([row("ha", "active")])).toBe("HA active");
    expect(redundancyText([row("ha", "", "non-functional")])).toBe("HA non-functional");
    expect(redundancyText([row("hsrp", "standby"), row("hsrp", "standby")])).toBe("HSRP standby");
    expect(redundancyText([row("hsrp", "active"), row("hsrp", "standby"), row("vrrp", "active")])).toBe("HSRP active in 1 of 2 groups, VRRP active");
  });
});

describe("a network with redundant gateways and firewalls", () => {
  const vlan = (ip: string) => [{ ifIndex: 1, name: "Loopback0", ip, mask: "255.255.255.255" }];
  async function setup(agents: Record<string, FakeAgent>) {
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
    const admin = await adminAgent(test);
    const credential = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id as number;
    const networkId = (await admin.post("/api/networks").send({ name: "Core", targets: Object.keys(agents).join(", "), snmpTimeoutMs: 250, snmpCredentialIds: [credential] })).body.network.id as number;
    const scan = async () => {
      const started = await admin.post(`/api/networks/${networkId}/scan`).send();
      expect(started.status, JSON.stringify(started.body)).toBe(202);
      await test!.ctx.discovery.idle();
    };
    await scan();
    const ids = new Map<string, number>((await admin.get("/api/devices?pageSize=100")).body.items.map((item: { managementIp: string; id: number }) => [item.managementIp, item.id]));
    const of = async (ip: string) => (await admin.get(`/api/devices/${ids.get(ip)}`)).body.redundancy;
    const changes = async () => (await admin.get(`/api/changes?networkId=${networkId}&kind=redundancy_changed`)).body.items.map((item: { deviceName: string; subject: string; before: string; after: string }) => [item.deviceName, item.subject, item.before, item.after]);
    return { admin, networkId, scan, ids, of, changes };
  }
  const gateway = (name: string, loopback: string, ip: string, facts = IOS) => device(name, facts, [...vlan(loopback), { ifIndex: 10, name: "Vlan10", ip, mask: "255.255.255.0" }]);
  const [A, B] = ["192.0.2.81", "192.0.2.82"];

  it("joins an HSRP group's members, says who is active in every output, and records a failover once per device", async () => {
    const a = setHsrp(gateway("gw-a.example.com", A!, "198.51.100.2"), { ifIndex: 10, group: 10, address: "198.51.100.1", state: 6, priority: 110, active: "198.51.100.2", standby: "198.51.100.3" });
    const b = setHsrp(gateway("gw-b.example.com", B!, "198.51.100.3"), { ifIndex: 10, group: 10, address: "198.51.100.1", state: 5, active: "198.51.100.2", standby: "198.51.100.3" });
    const { admin, networkId, scan, ids, of, changes } = await setup({ [A!]: a, [B!]: b });
    expect(await of(A!)).toEqual([
      { kind: "hsrp", interface: "Vlan10", group: 10, addresses: ["198.51.100.1"], role: "active", state: "Active", priority: 110, unit: "", mode: "", ports: [], members: [{ deviceId: ids.get(B!), name: "gw-b.example.com", interface: "Vlan10", role: "standby", state: "Standby" }], others: [] },
    ]);
    const topology = (await admin.get(`/api/networks/${networkId}/topology`)).body;
    expect(topology.devices.map((item: { name: string; redundancy: string }) => [item.name, item.redundancy])).toEqual([["gw-a.example.com", "HSRP active"], ["gw-b.example.com", "HSRP standby"]]);
    expect(topology.redundancyGroups).toHaveLength(1);
    expect(topology.redundancyGroups[0].members).toHaveLength(2);
    const csv = await admin.get(`/api/devices/${ids.get(A!)}/export.csv?table=redundancy`);
    expect(csv.text.split("\r\n")[1]).toBe("hsrp,Vlan10,10,198.51.100.1,active,Active,110,,,gw-b.example.com,");
    // NerdGram's schema has no field for it: the platform line says it.
    const { buildNetworkJson } = await import("../src/consumers/networkJson.js");
    expect(buildNetworkJson(test!.ctx.devices.forNetwork(networkId)).devices.map((item) => item.platform)).toEqual(["Cisco IOS, HSRP active", "Cisco IOS, HSRP standby"]);

    expect(await changes()).toEqual([]);
    setHsrp(a, { ifIndex: 10, group: 10, address: "198.51.100.1", state: 5, active: "198.51.100.3", standby: "198.51.100.2" });
    setHsrp(b, { ifIndex: 10, group: 10, address: "198.51.100.1", state: 6, active: "198.51.100.3", standby: "198.51.100.2" });
    await scan();
    const failover = await changes();
    expect(failover.toSorted()).toEqual([
      ["gw-a.example.com", "HSRP group 10 on Vlan10 (198.51.100.1)", "active", "standby"],
      ["gw-b.example.com", "HSRP group 10 on Vlan10 (198.51.100.1)", "standby", "active"],
    ]);
    // Not answered for: what is stored stays, and nothing changed.
    a.silentTables = ["1.3.6.1.4.1.9.9.106.1.2.1.1.15"];
    await scan();
    expect(await of(A!)).toMatchObject([{ role: "standby" }]);
    expect(await changes()).toHaveLength(2);
  });

  it("joins VRRP members by their subnet when an agent leaves the shared address out, and keeps other groups apart", async () => {
    const a = setVrrp(gateway("gw-a", A!, "198.51.100.2", JUNOS), 2, { ifIndex: 10, group: 7, addresses: ["198.51.100.1"], state: 3, master: "198.51.100.2" });
    const b = setVrrp(gateway("gw-b", B!, "198.51.100.3", JUNOS), 3, { ifIndex: 10, group: 7, addresses: ["198.51.100.1"], state: 2, master: "198.51.100.2", withoutAddresses: true });
    // The same group number for another address, in another subnet.
    const c = setVrrp(gateway("gw-c", "192.0.2.83", "203.0.113.2", JUNOS), 2, { ifIndex: 10, group: 7, addresses: ["203.0.113.1"], state: 3, master: "203.0.113.2" });
    const { of } = await setup({ [A!]: a, [B!]: b, "192.0.2.83": c });
    expect(await of(B!)).toMatchObject([{ kind: "vrrp", role: "standby", addresses: ["198.51.100.1"], members: [{ name: "gw-a", role: "active" }], others: [] }]);
    expect(await of("192.0.2.83")).toMatchObject([{ role: "active", members: [] }]);
  });

  it("names a member NerdPoll does not poll by what the device says of it", async () => {
    const a = setHsrp(gateway("gw-a", A!, "198.51.100.2"), { ifIndex: 10, group: 10, address: "198.51.100.1", state: 6, active: "198.51.100.2", standby: "198.51.100.3" });
    const { of } = await setup({ [A!]: a });
    expect(await of(A!)).toMatchObject([{ members: [], others: [{ address: "198.51.100.3", state: "Standby" }] }]);
  });

  it("joins a FortiGate pair by serial number, and an ASA pair by its units", async () => {
    const units = [{ serial: "FGLAB0000001", name: "fw-a" }, { serial: "FGLAB0000002", name: "fw-b" }];
    const forti = (ip: string, serial: string, name: string) => setFortiHa(device(name, FORTIGATE, vlan(ip), serial), units, "FGLAB0000001");
    const asa = (ip: string, unit: "primary" | "secondary") => setCiscoFailover(device("asa.example.com", ASA, vlan(ip), unit === "primary" ? "ASALAB00001" : "ASALAB00002"), unit, { primary: 9, secondary: 10 });
    const agents = { [A!]: forti(A!, "FGLAB0000001", "fw-a"), [B!]: forti(B!, "FGLAB0000002", "fw-b"), "192.0.2.84": asa("192.0.2.84", "primary"), "192.0.2.85": asa("192.0.2.85", "secondary") };
    const { of, scan, changes } = await setup(agents);
    expect(await of(A!)).toMatchObject([{ role: "active", members: [{ name: "fw-b", role: "standby" }], others: [] }]);
    expect(await of("192.0.2.85")).toMatchObject([{ role: "standby", unit: "secondary", members: [{ role: "active" }], others: [] }]);
    // An ASA pair's addresses move with the active role: the same address, the same role, the other unit.
    for (const [ip, unit] of [["192.0.2.84", "secondary"], ["192.0.2.85", "primary"]] as const) setCiscoFailover(agents[ip]!, unit, { primary: 10, secondary: 9 });
    await scan();
    expect((await changes()).toSorted()).toEqual([
      ["asa.example.com", "HA pair", "active (primary unit)", "active (secondary unit)"],
      ["asa.example.com", "HA pair", "standby (secondary unit)", "standby (primary unit)"],
    ]);
  });

  it("leaves a shared gateway address out of the duplicate addresses", async () => {
    // Some agents list the shared address on the interface of every member.
    const both = (name: string, ip: string, own: string, state: number) => setHsrp(device(name, IOS, [...vlan(ip), { ifIndex: 10, name: "Vlan10", ip: own, mask: "255.255.255.0" }, { ifIndex: 11, name: "Vlan11", ip: "198.51.100.1", mask: "255.255.255.0" }]), { ifIndex: 10, group: 10, address: "198.51.100.1", state });
    const { admin } = await setup({ [A!]: both("gw-a", A!, "198.51.100.2", 6), [B!]: both("gw-b", B!, "198.51.100.3", 5) });
    expect((await admin.get("/api/subnets/duplicates")).body.items ?? []).toEqual([]);
  });
});

it("is a webhook event of its own", () => {
  const [event] = eventsFromChanges([{ kind: "redundancy_changed", deviceId: 4, otherDeviceId: null, deviceName: "fw-a", subject: "HA pair", before: "standby", after: "active" }], () => HOST);
  expect(event).toMatchObject({ event: "redundancy.changed", text: "fw-a: HA pair: standby → active", subject: "HA pair", before: "standby", after: "active" });
});
