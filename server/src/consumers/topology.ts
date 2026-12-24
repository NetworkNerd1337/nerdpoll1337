import { addressesOf, deriveLinks } from "../devices/links.js";
import { publicComponent, withoutStale, type DeviceStore, type NetworkData, type PublicComponent } from "../devices/store.js";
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

/** An end that is not a device in this document: a neighbor NerdPoll did not poll, or a device in a network left out. */
export type TopologyExternal = { name: string; platform: string; role: string; address: string; deviceId: number | null };

export type TopologyLink = {
  kind: string;
  inferred: boolean;
  label: string;
  a: { deviceId: number; interface: string };
  b: { deviceId: number | null; interface: string; external: TopologyExternal | null };
  members: { a: string; b: string }[];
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
  /** Only with endpoints=true. */
  endpoints?: TopologyEndpoint[];
  /** How many stale devices omitStale left out. */
  leftOutStale: number;
};

/** nerdgram gives the diagrams NerdGram holds that draw a network (#138); with it, networks and devices list them. */
export type TopologyOptions = { omitStale?: boolean; endpoints?: boolean; nerdgram?: (networkId: number) => NerdgramLink[] };

/** One network, or several as one document: devices in both of two networks' links end on real devices, hybrid links included. */
export function buildTopology(devices: DeviceStore, networks: NetworkRow[], options: TopologyOptions = {}): Topology {
  const all: NetworkData = networks.length === 1 ? devices.forNetwork(networks[0]!.id) : devices.forNetworks(networks.map((network) => network.id));
  const { data, left } = options.omitStale ? withoutStale(all) : { data: all, left: 0 };
  const kept = new Set(data.devices.map((row) => row.id));

  const links: TopologyLink[] = deriveLinks(data).map((link) => {
    const end = link.b.external;
    return {
      kind: link.kind,
      inferred: link.inferred,
      label: link.label,
      a: { deviceId: link.a.deviceId, interface: link.a.interface },
      b: {
        deviceId: link.b.deviceId,
        interface: link.b.interface,
        external: end ? { name: end.label, platform: end.platform, role: end.role, address: end.ip, deviceId: end.deviceId ?? null } : null,
      },
      members: (link.members ?? []).map((pair) => ({ a: pair.a, b: pair.b })),
    };
  });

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
      model: row.model,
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
    leftOutStale: left,
  };
  if (options.endpoints) topology.endpoints = devices.endpointsOf(data.devices.map((row) => row.id));
  return topology;
}
