// What controllers, redundant gateways, firewall pairs, and EIGRP and IS-IS
// routers answer (#295 to #297), set on a synthetic agent. Documentation
// addresses and made-up serial numbers only.
import { OID } from "../src/discovery/collect.js";
import { STP } from "../src/discovery/spanningTree.js";
import type { FakeAgent } from "./helpers.js";
import { v6Bytes } from "./helpers.js";

const E = "1.3.6.1.4.1";
const text = (value: string) => Buffer.from(value);
const arcs = (value: string) => [...Buffer.from(value)].join(".");
const inetBytes = (address: string) => (address.includes(":") ? v6Bytes(address) : Buffer.from(address.split(".").map(Number)));
const macBytes = (mac: string) => Buffer.from(mac.replace(/:/g, ""), "hex");
/** A firewall pair's MIB objects, for a test to set one at a time. */
export const FORTI = `${E}.12356.101.13`;
export const PAN = `${E}.25461.2.1.2.1`;
export const CFW = `${E}.9.9.147.1.2.1.1.1`;
export const CHECKPOINT = `${E}.2620.1.5`;
export const SOPHOS = `${E}.2604.5.1.4`;

export type LabAccessPoint = { mac: string; name: string; model: string; serial: string; ip: string; ethernetMac?: string; version?: string; location?: string; up?: boolean };

/** The columns each controller's table has. Absent ones are not in its MIB. */
const AP_TABLES = {
  cisco: { base: `${E}.14179.2.2.1.1`, name: 3, location: 4, status: 6, version: 8, model: 16, serial: 17, ip: 19, ethernetMac: 33 },
  aruba: { base: `${E}.14823.2.2.1.5.2.1.4.1`, name: 3, location: 14, status: 19, version: 34, model: 13, serial: 6, ip: 2, ethernetMac: 0 },
  instant: { base: `${E}.14823.2.3.3.1.2.1.1`, name: 2, location: 0, status: 11, version: 0, model: 6, serial: 4, ip: 3, ethernetMac: 0 },
};
export const accessPointTable = (kind: keyof typeof AP_TABLES) => `${AP_TABLES[kind].base}.${AP_TABLES[kind].name}`;

export function setAccessPoints(agent: FakeAgent, kind: keyof typeof AP_TABLES, items: LabAccessPoint[]): FakeAgent {
  const table = AP_TABLES[kind];
  for (const oid of agent.values.keys()) if (oid.startsWith(`${table.base}.`)) agent.values.delete(oid);
  for (const item of items) {
    const index = [...macBytes(item.mac)].join(".");
    const set = (column: number, value: Buffer | string | number) => column > 0 && agent.values.set(`${table.base}.${column}.${index}`, value);
    set(table.name, text(item.name));
    set(table.model, text(item.model));
    set(table.serial, text(item.serial));
    set(table.ip, item.ip);
    set(table.status, item.up === false ? 2 : 1);
    set(table.version, text(item.version ?? ""));
    set(table.location, text(item.location ?? ""));
    if (item.ethernetMac) set(table.ethernetMac, macBytes(item.ethernetMac));
  }
  return agent;
}

/** state: 5 standby, 6 active, 3 listen. */
export function setHsrp(agent: FakeAgent, group: { ifIndex: number; group: number; address: string; state: number; priority?: number; active?: string; standby?: string }): FakeAgent {
  const at = (column: number) => `${E}.9.9.106.1.2.1.1.${column}.${group.ifIndex}.${group.group}`;
  agent.values.set(at(3), group.priority ?? 100);
  agent.values.set(at(11), group.address);
  agent.values.set(at(13), group.active ?? "0.0.0.0");
  agent.values.set(at(14), group.standby ?? "0.0.0.0");
  agent.values.set(at(15), group.state);
  return agent;
}

/** state: 2 backup, 3 master. Version 3 keeps the address in the index. withoutAddresses is an agent such as Junos', which leaves that table out. */
export function setVrrp(agent: FakeAgent, version: 2 | 3, group: { ifIndex: number; group: number; addresses: string[]; state: number; priority?: number; master: string; withoutAddresses?: boolean }): FakeAgent {
  if (version === 2) {
    const at = (column: number) => `1.3.6.1.2.1.68.1.3.1.${column}.${group.ifIndex}.${group.group}`;
    agent.values.set(at(3), group.state);
    agent.values.set(at(5), group.priority ?? 100);
    agent.values.set(at(7), group.master);
    if (!group.withoutAddresses) for (const address of group.addresses) agent.values.set(`1.3.6.1.2.1.68.1.4.1.2.${group.ifIndex}.${group.group}.${address}`, 1);
    return agent;
  }
  const type = group.addresses[0]?.includes(":") ? 2 : 1;
  const at = (column: number) => `1.3.6.1.2.1.207.1.1.1.1.${column}.${group.ifIndex}.${group.group}.${type}`;
  agent.values.set(at(3), inetBytes(group.master));
  agent.values.set(at(6), group.state);
  agent.values.set(at(7), group.priority ?? 100);
  if (!group.withoutAddresses) {
    for (const address of group.addresses) {
      const bytes = [...inetBytes(address)];
      agent.values.set(`1.3.6.1.2.1.207.1.1.2.1.2.${group.ifIndex}.${group.group}.${type}.${bytes.length}.${bytes.join(".")}`, 1);
    }
  }
  return agent;
}

/** A FortiGate cluster as one of its units lists it. mode: 3 active-passive, 2 active-active, 1 standalone. */
export function setFortiHa(agent: FakeAgent, units: { serial: string; name: string }[], primary: string, mode = 3): FakeAgent {
  agent.values.set(`${FORTI}.1.1.0`, mode);
  agent.values.set(`${FORTI}.1.3.0`, 128);
  units.forEach((unit, i) => {
    agent.values.set(`${FORTI}.2.1.1.2.${i + 1}`, text(unit.serial));
    agent.values.set(`${FORTI}.2.1.1.11.${i + 1}`, text(unit.name));
    agent.values.set(`${FORTI}.2.1.1.16.${i + 1}`, text(primary));
  });
  return agent;
}

/** An ASA's or FTD's failover: 9 active, 10 standby. */
export function setCiscoFailover(agent: FakeAgent, unit: "primary" | "secondary", states: { primary: number; secondary: number }): FakeAgent {
  agent.values.set(`${CFW}.2.6`, text(`Primary unit${unit === "primary" ? " (this device)" : ""}`));
  agent.values.set(`${CFW}.2.7`, text(`Secondary unit${unit === "secondary" ? " (this device)" : ""}`));
  agent.values.set(`${CFW}.3.6`, states.primary);
  agent.values.set(`${CFW}.3.7`, states.secondary);
  return agent;
}

export function setEigrp(agent: FakeAgent, peers: { as: number; ifIndex: number; address: string; vpn?: number }[], options: { vrfs?: Record<number, string>; routerId?: string } = {}): FakeAgent {
  for (const [vpn, name] of Object.entries(options.vrfs ?? { 0: "default" })) agent.values.set(`${OID.cEigrpVpnName}.${vpn}`, text(name));
  peers.forEach((peer, handle) => {
    const index = `${peer.vpn ?? 0}.${peer.as}.${handle}`;
    agent.values.set(`${OID.cEigrpPeerAddr}.${index}`, inetBytes(peer.address));
    agent.values.set(`${OID.cEigrpPeerIfIndex}.${index}`, peer.ifIndex);
    if (options.routerId) agent.values.set(`${OID.cEigrpAsRouterId}.${peer.vpn ?? 0}.${peer.as}`, inetBytes(options.routerId));
  });
  return agent;
}

/** Each adjacency is a circuit on an interface, at one level or both. state 3 is up. */
export function setIsis(agent: FakeAgent, mib: "standard" | "cisco", systemId: string, adjacencies: { ifIndex: number; systemId: string; addresses?: string[]; state?: number; levels?: number }[]): FakeAgent {
  const oids =
    mib === "standard"
      ? { own: OID.isisSysID, circuit: OID.isisCircIfIndex, state: OID.isisISAdjState, neighbor: OID.isisISAdjNeighSysID, address: OID.isisISAdjIPAddress }
      : { own: OID.ciiSysID, circuit: OID.ciiCircIfIndex, state: OID.ciiISAdjState, neighbor: OID.ciiISAdjNeighSysID, address: OID.ciiISAdjIPAddress };
  const id = (value: string) => Buffer.from(value.replaceAll(".", ""), "hex");
  agent.values.set(oids.own, id(systemId));
  adjacencies.forEach((item, i) => {
    const circuit = i + 1;
    agent.values.set(`${oids.circuit}.${circuit}`, item.ifIndex);
    for (let level = 1; level <= (item.levels ?? 1); level += 1) {
      agent.values.set(`${oids.state}.${circuit}.${level}`, item.state ?? 3);
      agent.values.set(`${oids.neighbor}.${circuit}.${level}`, id(item.systemId));
      (item.addresses ?? []).forEach((address, n) => agent.values.set(`${oids.address}.${circuit}.${level}.${n + 1}`, inetBytes(address)));
    }
  });
  return agent;
}

/** CISCO-VRF-MIB: the VRFs by index, each with the ifIndexes in it. */
export function setCiscoVrfs(agent: FakeAgent, vrfs: Record<number, { name: string; ifIndexes: number[] }>): FakeAgent {
  for (const [index, vrf] of Object.entries(vrfs)) {
    agent.values.set(`${OID.cvVrfName}.${index}`, text(vrf.name));
    for (const ifIndex of vrf.ifIndexes) agent.values.set(`${OID.cvVrfInterfaceType}.${index}.${ifIndex}`, 1);
  }
  return agent;
}

/** The draft MPLS-VPN-MIB: the VRF's name is in the index, with its length in front. */
export function setDraftVrf(agent: FakeAgent, name: string, ifIndex: number): FakeAgent {
  agent.values.set(`${OID.mplsVpnInterfaceLabelEdgeType}.${name.length}.${arcs(name)}.${ifIndex}`, 1);
  return agent;
}

/** cbgpPeer3Table: state 6 is established. */
export function setBgpPeer3(agent: FakeAgent, peers: { vrfId: number; vrf: string; remote: string; as: number; state?: number; local?: string }[]): FakeAgent {
  for (const peer of peers) {
    const bytes = [...inetBytes(peer.remote)];
    const index = `${peer.vrfId}.${peer.remote.includes(":") ? 2 : 1}.${bytes.length}.${bytes.join(".")}`;
    agent.values.set(`${OID.cbgpPeer3VrfName}.${index}`, text(peer.vrf));
    agent.values.set(`${OID.cbgpPeer3State}.${index}`, peer.state ?? 6);
    agent.values.set(`${OID.cbgpPeer3RemoteAs}.${index}`, peer.as);
    if (peer.local) agent.values.set(`${OID.cbgpPeer3LocalAddr}.${index}`, inetBytes(peer.local));
  }
  return agent;
}

/** IPv6 neighbors (#299), in IP-MIB or on older IOS in Cisco's own. type 3 is dynamic; state 1 reachable, 5 invalid, 7 incomplete. */
export function setAddressTable(agent: FakeAgent, mib: "standard" | "cisco", entries: { ifIndex: number; ip: string; mac: string; type?: number; state?: number }[]): FakeAgent {
  const oids =
    mib === "standard"
      ? { mac: OID.ipNetToPhysicalPhysAddress, type: OID.ipNetToPhysicalType, state: OID.ipNetToPhysicalState }
      : { mac: OID.cInetNetToMediaPhysAddress, type: OID.cInetNetToMediaType, state: OID.cInetNetToMediaState };
  for (const entry of entries) {
    const bytes = [...inetBytes(entry.ip)];
    const index = `${entry.ifIndex}.${bytes.length === 16 ? 2 : 1}.${bytes.length}.${bytes.join(".")}`;
    agent.values.set(`${oids.mac}.${index}`, macBytes(entry.mac));
    agent.values.set(`${oids.type}.${index}`, entry.type ?? 3);
    agent.values.set(`${oids.state}.${index}`, entry.state ?? 1);
  }
  return agent;
}

/** A switch's spanning tree (#300). Its bridge ports are numbered from 301. states: 2 blocking, 5 forwarding, 6 broken. */
export function setSpanningTree(agent: FakeAgent, tree: { bridge: string; root: string; priority?: number; cost?: number; rootPort?: number; ports: { ifIndex: number; state?: number }[] }): FakeAgent {
  const bridgePort = (ifIndex: number) => 301 + tree.ports.findIndex((port) => port.ifIndex === ifIndex);
  agent.values.set(STP.bridgeAddress, macBytes(tree.bridge));
  const priority = Buffer.alloc(2);
  priority.writeUInt16BE(tree.priority ?? 32769);
  agent.values.set(STP.designatedRoot, Buffer.concat([priority, macBytes(tree.root)]));
  agent.values.set(STP.rootCost, tree.cost ?? 0);
  agent.values.set(STP.rootPort, tree.rootPort === undefined ? 0 : bridgePort(tree.rootPort));
  for (const port of tree.ports) {
    agent.values.set(`${STP.basePortIfIndex}.${bridgePort(port.ifIndex)}`, port.ifIndex);
    agent.values.set(`${STP.portState}.${bridgePort(port.ifIndex)}`, port.state ?? 5);
  }
  return agent;
}

/** A vPC domain (#301). role: 1 primary that is an operational secondary, 2 primary, 3 secondary that is an operational primary, 4 secondary, 5 no peer. */
export function setVpc(agent: FakeAgent, vpc: { domain: number; role: number; peerAddress?: string; peerLink?: number; shared?: number[]; priority?: number }): FakeAgent {
  const base = `${E}.9.9.807.1`;
  agent.values.set(`${base}.2.1.1.2.${vpc.domain}`, vpc.role);
  agent.values.set(`${base}.2.1.1.10.${vpc.domain}`, vpc.priority ?? 32667);
  if (vpc.peerAddress) agent.values.set(`${base}.1.1.1.3.${vpc.domain}`, inetBytes(vpc.peerAddress));
  if (vpc.peerLink) agent.values.set(`${base}.4.1.1.2.${vpc.domain}`, vpc.peerLink);
  (vpc.shared ?? []).forEach((ifIndex, i) => agent.values.set(`${base}.4.2.1.3.${vpc.domain}.${20 + i}`, ifIndex));
  return agent;
}

/**
 * OSPF inside VRFs as IOS and NX-OS show it (#335): CISCO-CONTEXT-MAPPING-MIB names each SNMPv3 context's VRF, and
 * OSPF-MIB in that context has its neighbors. A context with no `neighbors` is one the user may not read.
 */
export function setContextOspf(agent: FakeAgent, contexts: { context: string; vrf: string; routerId?: string; neighbors?: { address: string; routerId: string; state?: number }[] }[]): FakeAgent {
  const bytes = (address: string) => Buffer.from(address.split(".").map(Number));
  agent.contextViews ??= new Map();
  for (const item of contexts) {
    agent.values.set(`1.3.6.1.4.1.9.9.468.1.1.1.2.${[item.context.length, ...Buffer.from(item.context)].join(".")}`, Buffer.from(item.vrf));
    if (!item.neighbors) continue;
    const view = new Map<string, Buffer | number>([["1.3.6.1.2.1.14.1.1.0", bytes(item.routerId ?? "192.0.2.1")]]);
    for (const neighbor of item.neighbors) {
      view.set(`1.3.6.1.2.1.14.10.1.1.${neighbor.address}.0`, bytes(neighbor.address));
      view.set(`1.3.6.1.2.1.14.10.1.3.${neighbor.address}.0`, bytes(neighbor.routerId));
      view.set(`1.3.6.1.2.1.14.10.1.6.${neighbor.address}.0`, neighbor.state ?? 8);
    }
    agent.contextViews.set(item.context, view);
  }
  return agent;
}
