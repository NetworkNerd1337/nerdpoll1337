import { canonicalInterface } from "../devices/links.js";
import { underAny } from "../mibs/platforms.js";
import { identify } from "../mibs/vendors.js";
import { bytesToIpv6 } from "./ip.js";
import type { SnmpClient } from "./snmp.js";
import { addressCell, cell, numberCell, readColumn, readColumns, scalars } from "./tables.js";

/**
 * Redundancy (#296): the gateway addresses a device shares with others (HSRP
 * and VRRP), the high-availability pair a firewall is in, and the pair of
 * switches that act as one for a port-channel (MLAG, #301; Cisco calls it
 * vPC). Read only with GET and walks, from the standard MIBs and the vendors'
 * own objects.
 */
export const REDUNDANCY_KINDS = ["hsrp", "vrrp", "ha", "mlag"] as const;
export type RedundancyKind = (typeof REDUNDANCY_KINDS)[number];

/** Another member, as far as this device names it. */
export type RedundancyPeer = { name: string; serial: string; address: string; state: string };

export type RedundancySnapshot = {
  kind: RedundancyKind;
  /** The interface the group is on; "" for a firewall pair. An MLAG pair's is its peer link. */
  interface: string;
  /** The HSRP group, VRRP virtual router ID, or MLAG domain; null for a firewall pair. */
  group: number | null;
  /** The shared addresses. A firewall pair has them only where the device lists them (Check Point). */
  addresses: string[];
  /** Whether this device carries the traffic. "" when it does neither, does not say, or is in an MLAG pair, where both do. */
  role: "active" | "standby" | "";
  /** The state in the protocol's or the vendor's own words. */
  state: string;
  priority: number | null;
  /** Which unit of an ASA or FTD pair this is. It keeps its place in a failover, while its addresses move. */
  unit: "" | "primary" | "secondary";
  /** How a firewall pair shares its work, such as active-passive. */
  mode: string;
  peers: RedundancyPeer[];
  /** The port-channels an MLAG pair shares. */
  ports?: string[];
};

/** What a poll read. A kind the device did not answer for is in `unanswered`: what is stored of it stays. */
export type RedundancyRead = { items: RedundancySnapshot[]; unanswered: RedundancyKind[] };

const E = "1.3.6.1.4.1";
/** CISCO-HSRP-MIB cHsrpGrpTable, index ifIndex.group. */
const HSRP = `${E}.9.9.106.1.2.1.1`;
/** VRRP-MIB (RFC 2787): vrrpOperTable, index ifIndex.vrId, and vrrpAssoIpAddrTable, which adds the address. */
const VRRP = "1.3.6.1.2.1.68.1.3.1";
const VRRP_ADDRESSES = "1.3.6.1.2.1.68.1.4.1.2";
/** VRRPV3-MIB (RFC 6527): vrrpv3OperationsTable, index ifIndex.vrId.addrType, and vrrpv3AssociatedIpAddrTable, which adds the address. */
const VRRP3 = "1.3.6.1.2.1.207.1.1.1.1";
const VRRP3_ADDRESSES = "1.3.6.1.2.1.207.1.1.2.1.2";

const HSRP_STATES = ["", "Initial", "Learn", "Listen", "Speak", "Standby", "Active"];
const VRRP_STATES = ["", "Initialize", "Backup", "Master"];

const peer = (facts: Partial<RedundancyPeer>): RedundancyPeer => ({ name: "", serial: "", address: "", state: "", ...facts });

type Interfaces = { ifIndex: number; name: string; ipv4: { address: string }[]; ipv6?: { address: string }[]; memberOf?: string }[];
type Neighbors = { localInterface: string; remoteName: string }[];

function nameOf(interfaces: Interfaces, ifIndex: number): string {
  return interfaces.find((item) => item.ifIndex === ifIndex)?.name ?? `ifIndex ${ifIndex}`;
}

async function hsrp(client: SnmpClient, interfaces: Interfaces): Promise<RedundancySnapshot[] | null> {
  const states = await readColumn(client, `${HSRP}.15`);
  if (!states?.size) return states && [];
  const read = await readColumns(client, { priority: `${HSRP}.3`, address: `${HSRP}.11`, active: `${HSRP}.13`, standby: `${HSRP}.14` });
  return [...states].flatMap(([index, value]) => {
    const [ifIndex, group] = index.split(".").map(Number);
    const state = numberCell(value) ?? 0;
    if (ifIndex === undefined || group === undefined) return [];
    const role = state === 6 ? "active" : state === 5 ? "standby" : "";
    const address = addressCell(read.address.get(index));
    const [active, standby] = [addressCell(read.active.get(index)), addressCell(read.standby.get(index))];
    const peers = [...(role !== "active" && active ? [peer({ address: active, state: "Active" })] : []), ...(role !== "standby" && standby ? [peer({ address: standby, state: "Standby" })] : [])];
    return [{ kind: "hsrp" as const, interface: nameOf(interfaces, ifIndex), group, addresses: address ? [address] : [], role, state: HSRP_STATES[state] ?? "", priority: numberCell(read.priority.get(index)), unit: "" as const, mode: "", peers }];
  });
}

/** An address at the end of a table index, with or without its length in front. */
function addressAt(parts: number[], at: number): string {
  let bytes = parts.slice(at);
  if (bytes.length === (bytes[0] ?? -1) + 1) bytes = bytes.slice(1);
  if (bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) return "";
  return bytes.length === 4 ? bytes.join(".") : bytes.length === 16 ? bytesToIpv6(bytes) : "";
}

/** The shared addresses by the index of their group, whose length is `arcs`. */
function addressesByGroup(rows: Iterable<string>, arcs: number): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const index of rows) {
    const parts = index.split(".").map(Number);
    const key = parts.slice(0, arcs).join(".");
    const address = addressAt(parts, arcs);
    if (address) out.set(key, [...(out.get(key) ?? []), address]);
  }
  return out;
}

async function vrrp(client: SnmpClient, interfaces: Interfaces): Promise<RedundancySnapshot[] | null> {
  const [v2, v3] = await Promise.all([readColumn(client, `${VRRP}.3`), readColumn(client, `${VRRP3}.6`)]);
  const out: RedundancySnapshot[] = [];
  const add = (ifIndex: number, group: number, state: number, priority: number | null, master: string, addresses: string[]) => {
    const item = interfaces.find((entry) => entry.ifIndex === ifIndex);
    const own = new Set([...(item?.ipv4 ?? []), ...(item?.ipv6 ?? [])].map((entry) => entry.address));
    const role = state === 3 ? "active" : state === 2 ? "standby" : "";
    // An agent with both MIBs lists an IPv4 group in each.
    if (out.some((entry) => entry.interface === nameOf(interfaces, ifIndex) && entry.group === group && (entry.addresses.length === 0 || addresses.length === 0 || entry.addresses.some((address) => addresses.includes(address))))) return;
    out.push({
      kind: "vrrp",
      interface: nameOf(interfaces, ifIndex),
      group,
      addresses,
      role,
      state: VRRP_STATES[state] ?? "",
      priority,
      unit: "",
      mode: "",
      peers: role !== "active" && master && !own.has(master) ? [peer({ address: master, state: "Master" })] : [],
    });
  };
  if (v3?.size) {
    const read = await readColumns(client, { master: `${VRRP3}.3`, priority: `${VRRP3}.7`, addresses: VRRP3_ADDRESSES });
    const shared = addressesByGroup(read.addresses.keys(), 3);
    for (const [index, value] of v3) {
      const [ifIndex, group] = index.split(".").map(Number);
      if (ifIndex !== undefined && group !== undefined) add(ifIndex, group, numberCell(value) ?? 0, numberCell(read.priority.get(index)), addressCell(read.master.get(index)), shared.get(index) ?? []);
    }
  }
  if (v2?.size) {
    const read = await readColumns(client, { master: `${VRRP}.7`, priority: `${VRRP}.5`, addresses: VRRP_ADDRESSES });
    const shared = addressesByGroup(read.addresses.keys(), 2);
    for (const [index, value] of v2) {
      const [ifIndex, group] = index.split(".").map(Number);
      if (ifIndex !== undefined && group !== undefined) add(ifIndex, group, numberCell(value) ?? 0, numberCell(read.priority.get(index)), addressCell(read.master.get(index)), shared.get(index) ?? []);
    }
  }
  return out.length === 0 && (v2 === null || v3 === null) ? null : out;
}

const pair = (facts: Partial<RedundancySnapshot>): RedundancySnapshot => ({ kind: "ha", interface: "", group: null, addresses: [], role: "", state: "", priority: null, unit: "", mode: "", peers: [], ...facts });

type PairSource = {
  mib: string;
  oid: readonly string[];
  /** Only the devices on these platforms are asked. */
  platforms?: readonly string[];
  read: (client: SnmpClient, serial: string) => Promise<RedundancySnapshot[] | null>;
};

/** FORTINET-FORTIGATE-MIB fgHighAvailability. fgHaSystemMode: standalone(1), activeActive(2), activePassive(3). */
const FORTI = `${E}.12356.101.13`;
async function fortigate(client: SnmpClient, serial: string): Promise<RedundancySnapshot[] | null> {
  const own = await scalars(client, { mode: `${FORTI}.1.1.0`, priority: `${FORTI}.1.3.0` });
  if (!own) return null;
  const mode = numberCell(own.mode);
  if (mode !== 2 && mode !== 3) return [];
  const stats = `${FORTI}.2.1.1`;
  const read = await readColumns(client, { serial: `${stats}.2`, name: `${stats}.11`, primary: `${stats}.16` }, 64);
  const primary = [...read.primary.values()].map((value) => cell(value, 64)).find((text) => text !== "") ?? "";
  const peers = [...read.serial].map(([index, value]) => peer({ serial: cell(value, 64), name: cell(read.name.get(index)) })).filter((item) => item.serial !== "" && item.serial !== serial);
  // Every unit of an active-active cluster carries traffic; the primary hands it out.
  const lead = primary === "" || serial === "" ? "" : primary === serial ? "Primary" : "Secondary";
  return [
    pair({
      mode: mode === 2 ? "active-active" : "active-passive",
      role: mode === 2 ? "active" : lead === "Primary" ? "active" : lead === "Secondary" ? "standby" : "",
      state: lead || "Member",
      priority: numberCell(own.priority),
      peers: peers.map((item) => ({ ...item, state: primary === "" ? "" : item.serial === primary ? "Primary" : "Secondary" })),
    }),
  ];
}

/** PAN-COMMON-MIB: panSysHAState, panSysHAPeerState, and panSysHAMode, as text. It does not say who the peer is. */
const PAN = `${E}.25461.2.1.2.1`;
async function paloAlto(client: SnmpClient): Promise<RedundancySnapshot[] | null> {
  const own = await scalars(client, { state: `${PAN}.11.0`, peer: `${PAN}.12.0`, mode: `${PAN}.13.0` });
  if (!own) return null;
  const mode = cell(own.mode).toLowerCase();
  if (!/^active-(?:passive|active)$/.test(mode)) return [];
  const state = cell(own.state);
  const other = cell(own.peer);
  return [pair({ mode, state, role: /^active/i.test(state) ? "active" : /^passive$/i.test(state) ? "standby" : "", peers: other && !/^unknown$/i.test(other) ? [peer({ state: other })] : [] })];
}

/** CISCO-FIREWALL-MIB cfwHardwareStatusTable: the primary unit is 6, the secondary 7; a unit is active(9) or standby(10). */
const CFW = `${E}.9.9.147.1.2.1.1.1`;
async function ciscoFirewall(client: SnmpClient): Promise<RedundancySnapshot[] | null> {
  const states = await readColumn(client, `${CFW}.3`, 32);
  if (!states) return null;
  const [primary, secondary] = [numberCell(states.get("6")), numberCell(states.get("7"))];
  // Without failover, both units are down or not there.
  if (![primary, secondary].some((state) => state === 9 || state === 10)) return [];
  const { information } = await readColumns(client, { information: `${CFW}.2` }, 32);
  const isThis = (index: string) => /this (?:device|unit)/i.test(cell(information.get(index)));
  const unit = isThis("6") ? "primary" : isThis("7") ? "secondary" : "";
  const roleOf = (state: number | null) => (state === 9 ? "active" : state === 10 ? "standby" : "");
  const words = (state: number | null) => ({ active: "Active", standby: "Standby", "": "Failed" })[roleOf(state)];
  if (!unit) return [pair({ mode: "active-standby", state: "Member" })];
  const [own, other] = unit === "primary" ? [primary, secondary] : [secondary, primary];
  return [pair({ mode: "active-standby", unit, role: roleOf(own), state: words(own), peers: [peer({ state: words(other) })] })];
}

/** CHECKPOINT-MIB ha: haStarted, haState, and haClusterIpTable, the addresses the members share. */
const CHECKPOINT = `${E}.2620.1.5`;
async function checkPoint(client: SnmpClient): Promise<RedundancySnapshot[] | null> {
  const own = await scalars(client, { started: `${CHECKPOINT}.5.0`, state: `${CHECKPOINT}.6.0` });
  if (!own) return null;
  if (!/^yes$/i.test(cell(own.started))) return [];
  const state = cell(own.state);
  const { addresses } = await readColumns(client, { addresses: `${CHECKPOINT}.15.1.3` }, 500);
  const shared = [...new Set([...addresses.values()].map(addressCell).filter(Boolean))];
  return [pair({ mode: "ClusterXL", state, role: /^active/i.test(state) ? "active" : /^standby/i.test(state) ? "standby" : "", addresses: shared })];
}

/** SFOS-FIREWALL-MIB sfosXGHAStats. HaState: auxiliary(1), standAlone(2), primary(3), faulty(4), ready(5). */
const SOPHOS = `${E}.2604.5.1.4`;
const SOPHOS_STATES = ["", "Auxiliary", "Standalone", "Primary", "Faulty", "Ready"];
async function sophos(client: SnmpClient): Promise<RedundancySnapshot[] | null> {
  const own = await scalars(client, { status: `${SOPHOS}.1.0`, peer: `${SOPHOS}.3.0`, state: `${SOPHOS}.4.0`, other: `${SOPHOS}.5.0`, mode: `${SOPHOS}.6.0` });
  if (!own) return null;
  if (numberCell(own.status) !== 1) return [];
  const state = numberCell(own.state) ?? 0;
  const mode = cell(own.mode).toLowerCase();
  const serial = cell(own.peer, 64);
  const other = SOPHOS_STATES[numberCell(own.other) ?? 0] ?? "";
  return [
    pair({
      mode: /^\d*$/.test(mode) ? "" : mode,
      state: SOPHOS_STATES[state] ?? "",
      role: state === 3 ? "active" : state === 1 ? "standby" : "",
      peers: serial || other ? [peer({ serial, state: other })] : [],
    }),
  ];
}

export const PAIR_SOURCES: readonly PairSource[] = [
  { mib: "FORTINET-FORTIGATE-MIB", oid: [`${E}.12356.101.1`, `${E}.12356.15`], read: fortigate },
  { mib: "PAN-COMMON-MIB", oid: [`${E}.25461.2`], read: paloAlto },
  { mib: "CISCO-FIREWALL-MIB", oid: [`${E}.9`], platforms: ["Cisco ASA", "Cisco FTD"], read: ciscoFirewall },
  { mib: "CHECKPOINT-MIB", oid: [`${E}.2620`], read: checkPoint },
  { mib: "SFOS-FIREWALL-MIB", oid: [`${E}.2604.5`], read: sophos },
];

/** CISCO-VPC-MIB, index the vPC domain: cVpcRoleTable, the peer's keep-alive address, the peer link, and cVpcStatusHostLinkTable (domain.vPC). */
const VPC = `${E}.9.9.807.1`;
/** cVpcRoleStatus: what the device is now, whatever it was set up as. A primary that yielded its role is an operational secondary. */
const VPC_ROLES: Record<number, string> = { 1: "Secondary", 2: "Primary", 3: "Primary", 4: "Secondary", 5: "No peer" };

/** The switch CDP or LLDP sees at the far end of an MLAG pair's peer link, or "" when it sees none, or several. */
export function peerLinkNeighbor(interfaces: { name: string; memberOf?: string }[], neighbors: Neighbors, peerLink: string): string {
  if (!peerLink) return "";
  const ends = new Set([peerLink, ...interfaces.filter((item) => item.memberOf === peerLink).map((item) => item.name)].map(canonicalInterface));
  const names = new Set(neighbors.filter((item) => ends.has(canonicalInterface(item.localInterface))).map((item) => item.remoteName.replace(/\(.*\)$/, "").trim()).filter(Boolean));
  return names.size === 1 ? [...names][0]! : "";
}

async function vpc(client: SnmpClient, interfaces: Interfaces, neighbors: Neighbors): Promise<RedundancySnapshot[] | null> {
  const roles = await readColumn(client, `${VPC}.2.1.1.2`, 64);
  if (!roles?.size) return roles && [];
  const read = await readColumns(client, { address: `${VPC}.1.1.1.3`, priority: `${VPC}.2.1.1.10`, peerLink: `${VPC}.4.1.1.2`, shared: `${VPC}.4.2.1.3` });
  return [...roles].flatMap(([index, value]) => {
    const domain = Number(index);
    if (!Number.isInteger(domain) || domain === 0) return [];
    const linkIndex = numberCell(read.peerLink.get(index)) ?? 0;
    const peerLink = linkIndex > 0 ? nameOf(interfaces, linkIndex) : "";
    const state = VPC_ROLES[numberCell(value) ?? 0] ?? "";
    const name = peerLinkNeighbor(interfaces, neighbors, peerLink);
    const address = addressCell(read.address.get(index));
    const ports = [...read.shared].filter(([key]) => key.startsWith(`${index}.`)).map(([, port]) => numberCell(port) ?? 0).filter((port) => port > 0).map((port) => nameOf(interfaces, port));
    return [
      {
        kind: "mlag" as const,
        interface: peerLink,
        group: domain,
        addresses: [],
        role: "" as const,
        state,
        priority: numberCell(read.priority.get(index)),
        unit: "" as const,
        mode: "vPC",
        peers: name || address ? [peer({ name, address, state: state === "Primary" ? "Secondary" : state === "Secondary" ? "Primary" : "" })] : [],
        ports: [...new Set(ports)],
      },
    ];
  });
}

/** Everything a device says about its redundancy. `serial` is its own serial number, which tells it from its peers; its neighbors name the peer of an MLAG pair. */
export async function collectRedundancy(client: SnmpClient, system: { sysObjectId: string; sysDescr: string }, interfaces: Interfaces, serial: string, neighbors: Neighbors = []): Promise<RedundancyRead> {
  const { platform } = identify(system.sysObjectId, system.sysDescr);
  const source = PAIR_SOURCES.find((item) => underAny(system.sysObjectId, item.oid) && (!item.platforms || item.platforms.includes(platform)));
  const answers = await Promise.all([underAny(system.sysObjectId, [`${E}.9`]) ? hsrp(client, interfaces) : [], vrrp(client, interfaces), source ? source.read(client, serial) : [], platform === "Cisco NX-OS" ? vpc(client, interfaces, neighbors) : []]);
  const read = REDUNDANCY_KINDS.map((kind, i): [RedundancyKind, RedundancySnapshot[] | null] => [kind, answers[i] ?? null]);
  return { items: read.flatMap(([, items]) => items ?? []), unanswered: read.filter(([, items]) => items === null).map(([kind]) => kind) };
}
