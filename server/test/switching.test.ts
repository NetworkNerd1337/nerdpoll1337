// IPv6 neighbors (#299), spanning tree (#300), and MLAG pairs (#301), read over
// SNMP, joined from stored data, and compared between scans. Synthetic devices only.
import { afterEach, describe, expect, it } from "vitest";
import { collectAddressTables, type InterfaceSnapshot } from "../src/discovery/collect.js";
import { addressesByMac } from "../src/discovery/endpoints.js";
import { collectSpanningTree, STP } from "../src/discovery/spanningTree.js";
import { collectRedundancy } from "../src/discovery/redundancy.js";
import { depthDevices } from "./depthLab.js";
import { setAddressTable, setSpanningTree, setVpc } from "./depthMibs.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const HOST = "203.0.113.76";
const NEXUS = { sysObjectId: "1.3.6.1.4.1.9.12.3.1.3.1812", sysDescr: "Cisco NX-OS(tm) n9000, Software (n9000-dk9), Version 9.3(10), RELEASE SOFTWARE" };
const IOS = { sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, C3750 Software (C3750-IPSERVICESK9-M), Version 15.0(2)SE11" };
const plain = (facts = IOS, spec: Partial<Parameters<typeof syntheticDevice>[0]> = {}) => syntheticDevice({ sysName: "sw1", ...facts, community: COMMUNITY, interfaces: [], ...spec });
const clientOf = (agent: FakeAgent) => fakeSnmpFactory({ [HOST]: agent })(HOST, { id: 1, name: "lab", kind: "snmp_v2c", community: COMMUNITY }, { port: 161, timeoutMs: 250, retries: 0 });
const port = (ifIndex: number, name: string, operStatus = "up") => ({ ifIndex, name, operStatus, ipv4: [] }) as unknown as InterfaceSnapshot;

describe("IPv6 neighbors", () => {
  const mac = (n: number) => `02:00:5e:00:76:${n}`;
  it("reads the hosts of the table beside ARP's, without what names none", async () => {
    const agent = plain(IOS, { arp: [{ ifIndex: 10, ip: "192.0.2.50", mac: mac(50) }] });
    setAddressTable(agent, "standard", [
      { ifIndex: 10, ip: "192.0.2.50", mac: mac(50) },
      { ifIndex: 10, ip: "2001:db8::50", mac: mac(50) },
      { ifIndex: 10, ip: "2001:db8::51", mac: mac(51), type: 2 },
      { ifIndex: 10, ip: "2001:db8::52", mac: mac(52), state: 7 },
      { ifIndex: 10, ip: "2001:db8::53", mac: mac(53), type: 5 },
      { ifIndex: 10, ip: "fe80::54", mac: mac(54) },
      { ifIndex: 10, ip: "ff02::1", mac: "33:33:00:00:00:01" },
    ]);
    expect(await collectAddressTables(clientOf(agent), [port(10, "Vlan10")])).toEqual([
      { ip: "192.0.2.50", mac: mac(50), interface: "Vlan10" },
      { ip: "2001:db8::50", mac: mac(50), interface: "Vlan10" },
    ]);
  });

  it("reads Cisco's own table where the standard one is missing, on Cisco only", async () => {
    const agent = setAddressTable(plain(), "cisco", [{ ifIndex: 10, ip: "2001:db8::50", mac: mac(50) }]);
    expect(await collectAddressTables(clientOf(agent), [port(10, "Vlan10")], { cisco: true })).toMatchObject([{ ip: "2001:db8::50" }]);
    expect(await collectAddressTables(clientOf(agent), [port(10, "Vlan10")])).toEqual([]);
  });

  it("takes ARP entries from the newer table when the older one is empty", async () => {
    const agent = setAddressTable(plain(), "standard", [{ ifIndex: 10, ip: "192.0.2.50", mac: mac(50) }]);
    expect(await collectAddressTables(clientOf(agent), [port(10, "Vlan10")])).toMatchObject([{ ip: "192.0.2.50" }]);
  });

  it("keeps a host's IPv4 address before its many IPv6 ones", () => {
    const table = ["2001:db8::1", "2001:db8::2", "2001:db8::3", "2001:db8::4", "192.0.2.50"].map((ip) => ({ ip, mac: mac(50), interface: "Vlan10" }));
    expect(addressesByMac([table]).get(mac(50))).toEqual(["192.0.2.50", "2001:db8::1", "2001:db8::2", "2001:db8::3"]);
  });
});

describe("reading spanning tree", () => {
  const ports = [port(1, "Gi1/0/1"), port(2, "Gi1/0/2"), port(3, "Gi1/0/3", "down"), port(4, "Gi1/0/4")];
  it("reads the root, the way to it, and the ports that are up and do not forward", async () => {
    const agent = setSpanningTree(plain(), { bridge: "02:00:5e:00:76:03", root: "02:00:5e:00:76:01", priority: 4097, cost: 4, rootPort: 1, ports: [{ ifIndex: 1 }, { ifIndex: 2, state: 2 }, { ifIndex: 3, state: 2 }, { ifIndex: 4, state: 6 }] });
    expect(await collectSpanningTree(clientOf(agent), ports)).toEqual({
      bridgeMac: "02:00:5e:00:76:03",
      rootMac: "02:00:5e:00:76:01",
      rootPriority: 4097,
      rootCost: 4,
      rootPort: "Gi1/0/1",
      blocked: [{ interface: "Gi1/0/2", state: "blocking" }, { interface: "Gi1/0/4", state: "broken" }],
    });
  });

  it("says nothing of a device that runs none, and keeps apart one that did not answer", async () => {
    expect(await collectSpanningTree(clientOf(plain()), ports)).toBeNull();
    expect(await collectSpanningTree(clientOf(setSpanningTree(plain(), { bridge: "02:00:5e:00:76:03", root: "00:00:00:00:00:00", priority: 0, ports: [] })), ports)).toBeNull();
    const silent = setSpanningTree(plain(), { bridge: "02:00:5e:00:76:03", root: "02:00:5e:00:76:01", ports: [{ ifIndex: 1 }] });
    silent.silentTables = [STP.portState];
    expect(await collectSpanningTree(clientOf(silent), ports)).toBeUndefined();
  });
});

describe("reading a vPC pair", () => {
  const interfaces = [{ ...port(53, "Ethernet1/53"), memberOf: "port-channel10" }, port(110, "port-channel10"), port(120, "port-channel20")];
  const neighbors = [{ localInterface: "Ethernet1/53", remoteName: "nx2.example.com(LAB0000P032)" }, { localInterface: "Ethernet1/1", remoteName: "other.example.com" }];
  const read = (agent: FakeAgent, facts = NEXUS) => collectRedundancy(clientOf(agent), facts, interfaces, "", neighbors);

  it("reads the domain, the operational role, the peer link, and the port-channels both share", async () => {
    const agent = setVpc(plain(NEXUS), { domain: 10, role: 3, peerAddress: "203.0.113.77", peerLink: 110, shared: [120], priority: 100 });
    expect(await read(agent)).toEqual({
      unanswered: [],
      items: [
        {
          kind: "mlag", interface: "port-channel10", group: 10, addresses: [], role: "", state: "Primary", priority: 100, unit: "", mode: "vPC",
          peers: [{ name: "nx2.example.com", serial: "", address: "203.0.113.77", state: "Secondary" }], ports: ["port-channel20"],
        },
      ],
    });
  });

  it("does not guess a peer, and asks only Nexus switches", async () => {
    expect((await read(setVpc(plain(NEXUS), { domain: 10, role: 5 }))).items).toMatchObject([{ state: "No peer", interface: "", peers: [], ports: [] }]);
    expect((await read(plain(NEXUS))).items).toEqual([]);
    expect((await read(setVpc(plain(IOS), { domain: 10, role: 2 }), IOS)).items).toEqual([]);
    const silent = plain(NEXUS);
    silent.silentTables = ["1.3.6.1.4.1.9.9.807.1.2.1.1.2"];
    expect((await read(silent)).unanswered).toEqual(["mlag"]);
  });
});

describe("a network with a vPC pair and a blocked uplink", () => {
  const [NX1, NX2, ACC] = ["203.0.113.76", "203.0.113.77", "203.0.113.78"];
  async function setup(change: (agents: Record<string, FakeAgent>) => void = () => undefined) {
    const lab = depthDevices(COMMUNITY);
    const agents = Object.fromEntries([NX1, NX2, ACC].map((ip) => [ip, lab[ip]!]));
    change(agents);
    test = await makeTestApp({ snmpFactory: (host, ...rest) => fakeSnmpFactory(agents)(host, ...rest) });
    const admin = await adminAgent(test);
    const credential = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id as number;
    const networkId = (await admin.post("/api/networks").send({ name: "Switching", targets: Object.keys(agents).join(", "), snmpTimeoutMs: 250, snmpCredentialIds: [credential], collectEndpoints: true })).body.network.id as number;
    const scan = async () => {
      expect((await admin.post(`/api/networks/${networkId}/scan`).send()).status).toBe(202);
      await test!.ctx.discovery.idle();
    };
    await scan();
    const ids = new Map<string, number>((await admin.get("/api/devices?pageSize=100")).body.items.map((item: { managementIp: string; id: number }) => [item.managementIp, item.id]));
    const of = async (ip: string) => (await admin.get(`/api/devices/${ids.get(ip)}`)).body;
    const changes = async (kind: string) => (await admin.get(`/api/changes?networkId=${networkId}&kind=${kind}`)).body.items.map((item: { deviceName: string; description: string }) => `${item.deviceName.split(".")[0]}: ${item.description}`).toSorted();
    const topology = async () => (await admin.get(`/api/networks/${networkId}/topology`)).body;
    return { admin, agents, networkId, scan, ids, of, changes, topology };
  }

  it("names the root and the pair, marks the blocked link at its end, and records what changes", async () => {
    const { admin, agents, scan, ids, of, changes, topology } = await setup();
    expect((await of(ACC!)).spanningTree).toEqual({
      bridgeMac: "02:00:5e:00:76:03",
      isRoot: false,
      root: { mac: "02:00:5e:00:76:01", priority: 4097, deviceId: ids.get(NX1!), name: "dp-nx1.example.com" },
      rootCost: 4,
      rootPort: "GigabitEthernet1/0/1",
      blocked: [{ interface: "GigabitEthernet1/0/2", state: "blocking" }],
    });
    expect((await of(NX1!)).spanningTree).toMatchObject({ isRoot: true, rootPort: "", blocked: [] });
    expect((await of(ACC!)).links.map((link: { localInterface: string; blocked: string[] }) => [link.localInterface, link.blocked]).toSorted()).toEqual([["GigabitEthernet1/0/1", []], ["GigabitEthernet1/0/2", ["local"]]]);
    expect((await of(NX2!)).links.find((link: { localInterface: string }) => link.localInterface === "Ethernet1/1").blocked).toEqual(["remote"]);
    expect((await of(NX1!)).redundancy).toEqual([
      {
        kind: "mlag", interface: "port-channel10", group: 10, addresses: [], role: "", state: "Primary", priority: 32667, unit: "", mode: "vPC", ports: ["port-channel20"],
        members: [{ deviceId: ids.get(NX2!), name: "dp-nx2.example.com", interface: "port-channel10", role: "", state: "Secondary" }], others: [],
      },
    ]);
    const before = await topology();
    expect(before.devices.map((item: { redundancy: string }) => item.redundancy).toSorted()).toEqual(["", "MLAG primary", "MLAG secondary"]);
    expect(before.spanningTree).toHaveLength(3);
    expect(before.links.filter((link: { blocked: string[] }) => link.blocked.length > 0)).toHaveLength(1);
    const csv = await admin.get(`/api/devices/${ids.get(ACC!)}/export.csv?table=links`);
    expect(csv.text.split("\r\n")[0]).toBe("kind,localInterface,remoteName,remoteInterface,inferred,label,members,blocked");
    // The host with only an IPv6 address has it.
    expect((await admin.get(`/api/devices/${ids.get(ACC!)}/endpoints`)).body.items).toMatchObject([{ mac: "02:00:5e:00:76:50", ips: ["2001:db8:76::50"] }, { mac: "02:00:5e:00:98:01", ips: [], virtualMachine: null }]);

    expect([...(await changes("spanning_tree_changed")), ...(await changes("redundancy_changed"))]).toEqual([]);
    Object.assign(agents, Object.fromEntries(Object.entries(depthDevices(COMMUNITY, { failover: false, gone: false, switched: true })).filter(([ip]) => ip in agents)));
    await scan();
    expect(await changes("redundancy_changed")).toEqual(["dp-nx1: MLAG domain 10: primary → secondary", "dp-nx2: MLAG domain 10: secondary → primary"]);
    expect(await changes("spanning_tree_changed")).toEqual([
      "dp-acc1: spanning tree on GigabitEthernet1/0/1: forwarding → blocking",
      "dp-acc1: spanning tree on GigabitEthernet1/0/2: blocking → forwarding",
      "dp-acc1: spanning tree root dp-nx1.example.com → dp-nx2.example.com",
      "dp-nx1: spanning tree root dp-nx1.example.com → dp-nx2.example.com",
      "dp-nx2: spanning tree root dp-nx1.example.com → dp-nx2.example.com",
    ]);

    // Not answered for: what is stored stays. Turned off: it is gone, and that is no change.
    agents[ACC!]!.silentTables = [STP.portState];
    await scan();
    expect((await of(ACC!)).spanningTree.blocked).toHaveLength(1);
    agents[ACC!]!.silentTables = [];
    agents[ACC!]!.values.delete(STP.designatedRoot);
    await scan();
    expect((await of(ACC!)).spanningTree).toBeNull();
    expect(await changes("spanning_tree_changed")).toHaveLength(5);
  });

  it("keeps two pairs with one domain number apart, and says a peer it does not hold is not polled", async () => {
    const { of } = await setup((agents) => {
      // dp-nx2 is in another pair with the same domain, and names no peer; dp-nx1's peer is a switch nobody polls.
      setVpc(agents[NX2!]!, { domain: 10, role: 4, peerAddress: "198.51.100.9", peerLink: 120 });
      for (const oid of agents[NX1!]!.values.keys()) if (/9\.9\.23\.1\.2\.1\.1\.6\./.test(oid)) agents[NX1!]!.values.set(oid, Buffer.from("elsewhere.example.com"));
    });
    expect((await of(NX1!)).redundancy).toMatchObject([{ members: [], others: [{ name: "elsewhere.example.com", state: "Secondary" }] }]);
    expect((await of(NX2!)).redundancy).toMatchObject([{ members: [], others: [{ address: "198.51.100.9" }] }]);
  });
});
