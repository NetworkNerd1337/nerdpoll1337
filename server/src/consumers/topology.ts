import type { Identified, IdentifiedHosts } from "../ai/names.js";
import { addressesOf, deriveLinks } from "../devices/links.js";
import type { AccessPointSnapshot } from "../discovery/accessPoints.js";
import { publicAccessPoint } from "../devices/accessPoints.js";
import type { PublicVirtualMachine } from "../devices/virtualMachines.js";
import { redundancyGroups, redundancyTexts, type RedundancyGroup } from "../devices/redundancy.js";
import { spanningTrees, type DeviceSpanningTree } from "../devices/spanningTree.js";
import { modelOf, publicComponent, withoutStale, type DeviceStore, type NetworkData, type PublicComponent } from "../devices/store.js";
import { storedSwitchport } from "../discovery/vlans.js";
import type { NetworkRow } from "../networks/store.js";
import { nowIso } from "../db/database.js";
import type { NerdgramLink } from "./store.js";

/**
 * NerdPoll's own topology document (#72): one or more networks' devices,
 * interfaces, links, routing peers, and VLANs, for any app that is not
 * NerdGram. Built from stored data only, with the same link rules as the
 * device page and NerdGram's diagrams (deriveLinks), so the three never
 * disagree about what a link is. The format is documented field by field in
 * docs/api.md#topology; a change that removes or renames a field needs a new
 * schemaVersion.
 */

export const TOPOLOGY_FORMAT = "nerdpoll.topology";
export const TOPOLOGY_SCHEMA_VERSION = 1;

type Address = { address: string; prefix: number };

export type TopologyDevice = {
  id: number;
  networkId: number | null;
  name: string;
  managementIp: string;
  hostname: string;
  vendor: string;
  platform: string;
  osVersion: string;
  model: string;
  serial: string;
  role: string;
  site: string;
  status: string;
  polledVia: string;
  cloudResourceId: string;
  cloudAccount: string;
  cloudRegion: string;
  firstSeenAt: string;
  lastSeenAt: string;
  staleSince: string | null;
  /** What it does in its gateway groups and firewall pair (#296), such as "HA active"; "" for none. Added in schema version 1. */
  redundancy: string;
  /**
   * The diagrams NerdGram holds that draw the device's network (#138), so a reader can link to the drawing: each
   * with connection, path, and url. Added in schema version 1: a reader that does not know it ignores it.
   */
  nerdgram?: NerdgramLink[];
};

export type TopologyInterface = {
  deviceId: number;
  name: string;
  description: string;
  speedMbps: number | null;
  mac: string;
  adminStatus: string;
  operStatus: string;
  ipv4: Address[];
  ipv6: Address[];
  vrf: string;
  memberOf: string;
  switchport: ReturnType<typeof storedSwitchport>;
};

/**
 * An end that is not a device in this document: a neighbor NerdPoll did not poll, a device in a network left out, or a
 * host a switch learned on a port. identified is what a person accepted from AI identification (#238), not polled.
 * Added in schema version 1, and there only when it says something.
 */
export type TopologyExternal = { name: string; platform: string; role: string; address: string; deviceId: number | null; identified?: Identified };

export type TopologyLink = {
  kind: string;
  inferred: boolean;
  label: string;
  a: { deviceId: number; interface: string };
  b: { deviceId: number | null; interface: string; external: TopologyExternal | null };
  members: { a: string; b: string }[];
  /** The ends whose switch blocks the link by spanning tree (#300): "a", "b", or both. Added in schema version 1. */
  blocked: ("a" | "b")[];
};

export type TopologyPeer = {
  deviceId: number;
  protocol: string;
  source: string;
  localInterface: string;
  localAddress: string;
  remoteAddress: string;
  remoteId: string;
  localId: string;
  remoteAs: number | null;
  state: string;
  up: boolean;
  vrf: string;
  knownDeviceId: number | null;
};

/** One piece of a device's hardware, from ENTITY-MIB (#132). */
export type TopologyComponent = PublicComponent & { deviceId: number };

export type TopologyVirtualMachine = Omit<PublicVirtualMachine, "deviceId"> & { deviceId: number; knownDeviceId: number | null };

export type TopologyEndpoint = { deviceId: number; interface: string; vlan: number; mac: string; ips: string[]; firstSeenAt: string; lastSeenAt: string };

export type Topology = {
  format: typeof TOPOLOGY_FORMAT;
  schemaVersion: typeof TOPOLOGY_SCHEMA_VERSION;
  generatedAt: string;
  /** nerdgram: as on each device (#138), the network's diagrams in NerdGram. */
  networks: { id: number; name: string; kind: string; nerdgram?: NerdgramLink[] }[];
  devices: TopologyDevice[];
  interfaces: TopologyInterface[];
  links: TopologyLink[];
  routingPeers: TopologyPeer[];
  vlans: { deviceId: number; id: number; name: string }[];
  /** Each device's hardware (#132). Added in schema version 1: a reader that does not know it ignores it. */
  components: TopologyComponent[];
  /** Gateway groups, firewall pairs (#296), and MLAG pairs (#301): who is in each, and who carries the traffic. Added in schema version 1. */
  redundancyGroups: RedundancyGroup[];
  /** Each switch's root bridge, and its ports that do not forward (#300). Added in schema version 1. */
  spanningTree: (DeviceSpanningTree & { deviceId: number })[];
  /** The access points each wireless controller manages (#295); deviceId is the controller. Added in schema version 1. */
  accessPoints: (AccessPointSnapshot & { deviceId: number })[];
  /** The virtual machines and containers of each hypervisor host (#308); deviceId is the host, and knownDeviceId the machine as a device of its own. Added in schema version 1. */
  virtualMachines: TopologyVirtualMachine[];
  /** Only with endpoints=true. */
  endpoints?: TopologyEndpoint[];
  /** How many stale devices omitStale left out. */
  leftOutStale: number;
};

/** nerdgram gives the diagrams NerdGram holds that draw a network (#138); with it, networks and devices list them. */
/** identified gives what hosts nobody polls were accepted as (#238); with it, they are named, and drawn on the port they are known on. */
export type TopologyOptions = { omitStale?: boolean; endpoints?: boolean; identified?: IdentifiedHosts; nerdgram?: (networkId: number) => NerdgramLink[] };

/** One network, or several as one document: devices in both of two networks' links end on real devices, hybrid links included. */
export function buildTopology(devices: DeviceStore, networks: NetworkRow[], options: TopologyOptions = {}): Topology {
  const all: NetworkData = networks.length === 1 ? devices.forNetwork(networks[0]!.id) : devices.forNetworks(networks.map((network) => network.id));
  const { data, left } = options.omitStale ? withoutStale(all) : { data: all, left: 0 };
  const kept = new Set(data.devices.map((row) => row.id));

  const networkOf = new Map(data.devices.map((row) => [row.id, row.network_id]));
  const accepted = (deviceId: number, address: string) => options.identified?.at(networkOf.get(deviceId) ?? null, address);
  const links: TopologyLink[] = deriveLinks(data).map((link) => {
    const end = link.b.external;
    // A device of another network is polled there: it needs no name.
    const identified = end && end.deviceId === undefined ? accepted(link.a.deviceId, end.ip) : undefined;
    return {
      kind: link.kind,
      inferred: link.inferred,
      label: link.label,
      a: { deviceId: link.a.deviceId, interface: link.a.interface },
      b: {
        deviceId: link.b.deviceId,
        interface: link.b.interface,
        external: end ? { name: end.label, platform: end.platform, role: end.role, address: end.ip, deviceId: end.deviceId ?? null, ...(identified ? { identified } : {}) } : null,
      },
      members: (link.members ?? []).map((pair) => ({ a: pair.a, b: pair.b })),
      blocked: link.blocked ?? [],
    };
  });

  const linked = new Set(links.map((link) => link.b.external?.address && `${networkOf.get(link.a.deviceId)} ${link.b.external.address}`));
  for (const host of options.identified?.placed(networks.map((network) => network.id)) ?? []) {
    if (!kept.has(host.deviceId) || linked.has(`${host.networkId} ${host.address}`)) continue;
    links.push({
      kind: "port",
      // A switch learned it there; what sits between them, such as a small switch or a phone, is not known.
      inferred: true,
      label: "",
      a: { deviceId: host.deviceId, interface: host.interface },
      b: { deviceId: null, interface: "", external: { name: "", platform: "", role: "", address: host.address, deviceId: null, identified: host.identified } },
      members: [],
      blocked: [],
    });
  }

  const redundancy = redundancyTexts(data.redundancy);
  const known = devices.knownPeerDevices(data.routingPeers);
  // Each network's links are read once, however many devices it has.
  const linksOf = new Map<number, NerdgramLink[]>();
  const nerdgram = options.nerdgram;
  const networkLinks = (networkId: number | null): NerdgramLink[] => {
    if (networkId === null || !nerdgram) return [];
    let found = linksOf.get(networkId);
    if (!found) linksOf.set(networkId, (found = nerdgram(networkId)));
    return found;
  };
  const topology: Topology = {
    format: TOPOLOGY_FORMAT,
    schemaVersion: TOPOLOGY_SCHEMA_VERSION,
    generatedAt: nowIso(),
    networks: networks.map((network) => ({ id: network.id, name: network.name, kind: network.kind, ...(nerdgram ? { nerdgram: networkLinks(network.id) } : {}) })),
    devices: data.devices.map((row) => ({
      id: row.id,
      networkId: row.network_id,
      name: row.sys_name || row.management_ip || row.cloud_resource_id,
      managementIp: row.management_ip,
      hostname: row.hostname,
      vendor: row.vendor,
      platform: row.platform,
      osVersion: row.os_version,
      model: modelOf(row),
      serial: row.serial,
      role: row.role,
      site: row.site,
      status: row.status,
      polledVia: row.polled_via ?? "snmp",
      cloudResourceId: row.cloud_resource_id ?? "",
      cloudAccount: row.cloud_account ?? "",
      cloudRegion: row.cloud_region ?? "",
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
      staleSince: row.stale_since ?? null,
      redundancy: redundancy.get(row.id) ?? "",
      ...(nerdgram ? { nerdgram: networkLinks(row.network_id) } : {}),
    })),
    interfaces: data.interfaces.map((item) => {
      const addresses = addressesOf(item);
      return {
        deviceId: item.device_id,
        name: item.name,
        description: item.alias,
        speedMbps: item.speed_mbps,
        mac: item.mac,
        adminStatus: item.admin_status,
        operStatus: item.oper_status,
        ipv4: addresses.filter((entry) => !entry.address.includes(":")),
        ipv6: addresses.filter((entry) => entry.address.includes(":")),
        vrf: item.vrf ?? "",
        memberOf: item.member_of ?? "",
        switchport: storedSwitchport(item),
      };
    }),
    links,
    routingPeers: data.routingPeers.map((peer) => {
      const other = known.get(peer.id) ?? null;
      return {
        deviceId: peer.device_id,
        protocol: peer.protocol,
        source: peer.source,
        localInterface: peer.local_interface,
        localAddress: peer.local_address,
        remoteAddress: peer.remote_address,
        remoteId: peer.remote_id,
        localId: peer.local_id,
        remoteAs: peer.remote_as,
        state: peer.state,
        up: peer.up === 1,
        vrf: peer.vrf,
        // A stale device left out is not named: the document holds no device with that id.
        knownDeviceId: other !== null && options.omitStale && !kept.has(other) && devices.byId(other)?.stale_since ? null : other,
      };
    }),
    vlans: (data.vlans ?? []).map((row) => ({ deviceId: row.device_id, id: row.vlan_id, name: row.name })),
    components: devices.componentsOf(data.devices.map((row) => row.id)).map((row) => ({ deviceId: row.device_id, ...publicComponent(row) })),
    redundancyGroups: redundancyGroups(data),
    spanningTree: [...spanningTrees(data.devices, data.spanningTree)].map(([deviceId, tree]) => ({ deviceId, ...tree })),
    accessPoints: (data.accessPoints ?? []).map((row) => ({ deviceId: row.device_id, ...publicAccessPoint(row) })),
    virtualMachines: (data.virtualMachines ?? []).map(({ device_id: host, deviceId, ...item }) => ({ deviceId: host, ...item, knownDeviceId: deviceId })),
    leftOutStale: left,
  };
  if (options.endpoints) topology.endpoints = devices.endpointsOf(data.devices.map((row) => row.id));
  return topology;
}
