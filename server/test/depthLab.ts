// The lab's devices for #294 to #301: a pair of gateways that share an HSRP
// address and speak EIGRP and IS-IS, a FortiGate pair, two wireless
// controllers, three Cisco products that are neither switch nor router, and a
// vPC pair with an access switch that spanning tree blocks to one of them.
// Documentation addresses and made-up serial numbers only.
import { setAccessPoints, setAddressTable, setBgpPeer3, setCiscoVrfs, setContextOspf, setEigrp, setFortiHa, setHsrp, setIsis, setSpanningTree, setVpc } from "./depthMibs.js";
import { esxMac, pveMac } from "./fakeHypervisors.js";
import { syntheticDevice, type FakeAgent } from "./helpers.js";

export type DepthState = {
  /** The other gateway and the other firewall are active. */
  failover: boolean;
  /** ap-attic has left the Cisco controller, and the gateways' EIGRP adjacency is down. */
  gone: boolean;
  /** The other vPC switch is the primary and the root, and the access switch blocks its other uplink. */
  switched: boolean;
};

const SUBNET = "255.255.255.224";
const CISCO = "1.3.6.1.4.1.9";

export function depthDevices(community: string, state: DepthState = { failover: false, gone: false, switched: false }): Record<string, FakeAgent> {
  type Spec = Parameters<typeof syntheticDevice>[0];
  const agents: Record<string, FakeAgent> = {};
  const add = (last: number, name: string, port: string, spec: Omit<Spec, "sysName" | "community">) => {
    const ip = `203.0.113.${last}`;
    const interfaces = [{ ifIndex: 10, name: port, ip, mask: SUBNET }, ...spec.interfaces];
    return (agents[ip] = syntheticDevice({ ...spec, sysName: `${name}.example.com`, community, interfaces }));
  };

  const active = state.failover ? 2 : 1;
  for (const n of [1, 2]) {
    const agent = add(64 + n, `dp-gw${n}`, "Vlan10", {
      sysObjectId: `${CISCO}.1.2494`,
      sysDescr: "Cisco IOS Software [Cupertino], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4a, RELEASE SOFTWARE (fc3)",
      model: "C9500-24Y4C",
      serial: `LAB0000P00${n}`,
      interfaces:
        n === 1
          ? [
              { ifIndex: 1, name: "GigabitEthernet1/0/1" },
              { ifIndex: 2, name: "GigabitEthernet1/0/2", ip: "198.51.100.105", mask: "255.255.255.252" },
              { ifIndex: 11, name: "GigabitEthernet1/0/11" },
            ]
          : [],
      // A switch port with ap-lobby on it, which says nothing of itself but its MAC address.
      lldp: n === 1 ? [{ localPort: 11, remoteName: "", remotePort: "Gi0", chassisMac: "02:00:5e:00:71:01" }] : [],
    });
    setHsrp(agent, { ifIndex: 10, group: 10, address: "203.0.113.67", state: n === active ? 6 : 5, priority: n === 1 ? 110 : 100, active: `203.0.113.${64 + active}`, standby: `203.0.113.${67 - active}` });
    if (!state.gone) setEigrp(agent, [{ as: 100, ifIndex: 10, address: `203.0.113.${67 - n}` }]);
  }
  const gateway = agents["203.0.113.65"]!;
  // IOS-XE before 16.x has the VRF of an interface in Cisco's own MIB only, and so has the VRF of a BGP session.
  setCiscoVrfs(gateway, { 1: { name: "GUEST", ifIndexes: [2] } });
  setBgpPeer3(gateway, [{ vrfId: 1, vrf: "GUEST", remote: "198.51.100.106", as: 64510 }]);
  // Read with SNMPv3, the VRF's OSPF neighbor is in a context of its own. The lab's SNMP v2c credential does not see it.
  setContextOspf(gateway, [{ context: "guest-ctx", vrf: "GUEST", routerId: "198.51.100.105", neighbors: [{ address: "198.51.100.106", routerId: "192.0.2.106" }] }]);
  setIsis(gateway, "cisco", "2030.0113.0065", [{ ifIndex: 1, systemId: "2030.0113.0068" }]);

  const router = add(68, "dp-rtr1", "ge-0/0/0", {
    sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.21",
    sysDescr: "Juniper Networks, Inc. mx240 internet router, kernel JUNOS 21.4R3.15",
    interfaces: [{ ifIndex: 1, name: "ge-0/0/1" }],
  });
  setIsis(router, "standard", "2030.0113.0068", [{ ifIndex: 1, systemId: "2030.0113.0065" }]);

  const units = [{ serial: "LAB0000P003", name: "dp-fw1" }, { serial: "LAB0000P004", name: "dp-fw2" }];
  units.forEach((unit, i) => {
    const agent = add(69 + i, unit.name, "port1", { sysObjectId: "1.3.6.1.4.1.12356.101.1.644", sysDescr: "", interfaces: [] });
    agent.values.set("1.3.6.1.4.1.12356.101.4.1.1.0", Buffer.from("v7.4.3,build2573,240201 (GA.F)"));
    agent.values.set("1.3.6.1.4.1.12356.100.1.1.1.0", Buffer.from(unit.serial));
    setFortiHa(agent, units, units[state.failover ? 1 : 0]!.serial);
  });

  const lobby = { mac: "02:00:5e:00:71:10", ethernetMac: "02:00:5e:00:71:01", name: "ap-lobby", model: "C9120AXI-B", serial: "LAB0000P011", ip: "203.0.113.90", version: "17.9.4.27", location: "Lobby" };
  const attic = { mac: "02:00:5e:00:71:20", ethernetMac: "02:00:5e:00:71:02", name: "ap-attic", model: "C9130AXI-B", serial: "LAB0000P012", ip: "203.0.113.91", version: "17.9.4.27", location: "Attic", up: false };
  setAccessPoints(add(71, "dp-wlc1", "management", { sysObjectId: `${CISCO}.1.2530`, sysDescr: "Cisco IOS Software [Cupertino], C9800 Software (C9800_IOSXE-K9), Version 17.9.4a, RELEASE SOFTWARE (fc3)", interfaces: [] }), "cisco", state.gone ? [lobby] : [lobby, attic]);
  setAccessPoints(add(72, "dp-mc1", "vlan 1", { sysObjectId: "1.3.6.1.4.1.14823.1.1.45", sysDescr: "ArubaOS (MODEL: Aruba7205), Version 8.10.0.6", interfaces: [] }), "aruba", [
    { mac: "02:00:5e:00:72:10", name: "ap-yard", model: "515", serial: "LAB0000P021", ip: "203.0.113.92", version: "8.10.0.6", location: "Yard" },
  ]);

  add(73, "dp-ftd1", "Management0/0", { sysObjectId: `${CISCO}.1.2406`, sysDescr: "Cisco Firepower Threat Defense, Version 7.4.1.1 (Build 12), ASA Version 9.20(2)201", interfaces: [] });
  add(74, "dp-mds1", "mgmt0", { sysObjectId: `${CISCO}.12.3.1.3.375`, sysDescr: "Cisco SAN-OS(tm) m9100, Software (m9100-s2ek9-mz), Version 3.3(2), RELEASE SOFTWARE", interfaces: [] });
  add(75, "dp-ise1", "GigabitEthernet0", { sysObjectId: `${CISCO}.1.2139`, sysDescr: "", interfaces: [] });

  const NXOS = "Cisco NX-OS(tm) n9000, Software (n9000-dk9), Version 9.3(10), RELEASE SOFTWARE";
  const bridge = (n: number) => `02:00:5e:00:76:0${n}`;
  const lead = state.switched ? 2 : 1;
  for (const n of [1, 2]) {
    const other = 3 - n;
    const agent = add(75 + n, `dp-nx${n}`, "mgmt0", {
      sysObjectId: `${CISCO}.12.3.1.3.1812`,
      sysDescr: NXOS,
      model: "N9K-C93180YC-FX",
      serial: `LAB0000P03${n}`,
      interfaces: [
        { ifIndex: 1, name: "Ethernet1/1" },
        { ifIndex: 53, name: "Ethernet1/53" },
        { ifIndex: 54, name: "Ethernet1/54" },
        { ifIndex: 110, name: "port-channel10", type: 161 },
        { ifIndex: 120, name: "port-channel20", type: 161 },
        { ifIndex: 210, name: "Vlan210", ipv6: `2001:db8:76::${n}/64` },
      ],
      bundles: [{ ifIndex: 110, members: [53, 54] }],
      cdp: [
        ...[53, 54].map((port) => ({ ifIndex: port, remoteName: `dp-nx${other}.example.com(LAB0000P03${other})`, remotePort: `Ethernet1/${port}`, remoteIp: `203.0.113.${75 + other}`, platform: "N9K-C93180YC-FX" })),
        { ifIndex: 1, remoteName: "dp-acc1.example.com", remotePort: `GigabitEthernet1/0/${n}`, remoteIp: "203.0.113.78", platform: "cisco C9300-24T" },
      ],
    });
    setVpc(agent, { domain: 10, role: n === lead ? (n === 1 ? 2 : 3) : n === 1 ? 1 : 4, peerAddress: `203.0.113.${75 + other}`, peerLink: 110, shared: [120] });
    setSpanningTree(agent, { bridge: bridge(n), root: bridge(lead), priority: 4097, ...(n === lead ? {} : { cost: 1, rootPort: 110 }), ports: [{ ifIndex: 110 }, { ifIndex: 1 }] });
    // A host with only an IPv6 address, which the ARP table cannot name.
    if (n === 1) setAddressTable(agent, "standard", [{ ifIndex: 210, ip: "2001:db8:76::50", mac: "02:00:5e:00:76:50" }]);
  }
  const access = add(78, "dp-acc1", "Vlan1", {
    sysObjectId: `${CISCO}.1.2494`,
    sysDescr: "Cisco IOS Software [Cupertino], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4a, RELEASE SOFTWARE (fc3)",
    model: "C9300-24T",
    serial: "LAB0000P033",
    interfaces: [
      { ifIndex: 1, name: "GigabitEthernet1/0/1" },
      { ifIndex: 2, name: "GigabitEthernet1/0/2" },
      { ifIndex: 5, name: "GigabitEthernet1/0/5" },
      { ifIndex: 10, name: "GigabitEthernet1/0/10" },
      { ifIndex: 12, name: "GigabitEthernet1/0/12" },
    ],
    vlans: { mib: "cisco", list: [{ id: 210, name: "STAFF" }], ports: [{ ifIndex: 5, access: 210 }, { ifIndex: 10, trunk: [210] }, { ifIndex: 12, access: 210 }] },
    // Hypervisors of fakeHypervisors.ts (#308): an ESXi host on a trunk, and a Proxmox VE node on an access port.
    fdb: {
      mib: "cisco",
      entries: [
        { ifIndex: 5, mac: "02:00:5e:00:76:50", vlan: 210 },
        { ifIndex: 10, mac: esxMac(1), vlan: 210 },
        { ifIndex: 10, mac: esxMac(0x21), vlan: 210 },
        { ifIndex: 12, mac: pveMac(1), vlan: 210 },
      ],
    },
    cdp: [1, 2].map((n) => ({ ifIndex: n, remoteName: `dp-nx${n}.example.com`, remotePort: "Ethernet1/1", remoteIp: `203.0.113.${75 + n}`, platform: "N9K-C93180YC-FX" })),
  });
  setSpanningTree(access, { bridge: bridge(3), root: bridge(lead), priority: 4097, cost: 4, rootPort: lead, ports: [{ ifIndex: 1, state: lead === 1 ? 5 : 2 }, { ifIndex: 2, state: lead === 1 ? 2 : 5 }, { ifIndex: 5 }] });
  return agents;
}
