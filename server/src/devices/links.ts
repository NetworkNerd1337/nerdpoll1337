import { isController, isHypervisor } from "../controllers/products.js";
import { roleFromCapabilities } from "../mibs/vendors.js";
import { PROTOCOL_NAME } from "../discovery/collect.js";
import { inSubnet, ipFamily, isLocalOnly, subnetOf } from "../discovery/ip.js";
import { accessPointFinder } from "./accessPoints.js";
import type { HybridJoin } from "./hybrid.js";
import { isCloudProvider } from "./providers.js";
import { blockedPorts } from "./spanningTree.js";
import type { HostLink } from "./virtualMachines.js";
import type { DeviceRow, InterfaceRow, NetworkData, RoutingPeerRow } from "./store.js";

/** A device of its own, read from itself (SNMP, SSH, or gNMI) or through its controller, not a cloud provider's resource. */
export const isPolled = (device: Pick<DeviceRow, "polled_via">): boolean => !isCloudProvider(device.polled_via);

/**
 * Links between devices, worked out from the neutral model. Consumers draw
 * them; the device page lists them. In order of trust:
 *
 *   cloud      a link a cloud provider states: an attachment, a peering, a
 *              VPN tunnel, a Direct Connect virtual interface. Drawn solid.
 *   cdp, lldp  a neighbor the device reported. Drawn solid. Neighbors on the
 *              member ports of a port-channel (LAG) make one link between the
 *              two bundles, labeled with its member count, not one per port.
 *   ipsec      an IPsec tunnel a device lists (#334), up, to the one device of the
 *              network that holds its far address. Drawn solid.
 *   ospf, bgp, a routing adjacency that is up, between interfaces that share a
 *   eigrp,     subnet. Drawn dashed (inferred): the adjacency is real, but a
 *   isis       switch NerdPoll does not see may sit between the two ends.
 *              A cloud router's BGP peer links only to a device NerdPoll
 *              knows: its tunnel or attachment already links to the far end.
 *   mac        a hypervisor host whose MAC address, or that of one of its
 *              virtual machines, only one switch port learned (#308). Drawn
 *              dashed: an unmanaged switch may sit in between.
 *   subnet     the only two polled devices with an address in a point-to-point
 *              subnet (IPv4 /29 to /31, IPv6 /112 to /127). Drawn dashed.
 *
 * VRFs: two interfaces are compatible unless both are in VRFs and the names
 * differ. A VRF name means something only on its own device, and a provider
 * edge's VRF interface facing a customer router's default table is the most
 * common VRF link there is, so an interface in no VRF is compatible with any.
 * A subnet joins two interfaces only when each is compatible with the other
 * and with no other interface in it, and never two with the same address. A
 * routing peer ends on the device that holds its address in a compatible VRF;
 * when several do, only one in the peer's own VRF counts. A cloud interface's
 * VRF is its VPC or VNet.
 *
 * A pair of devices already joined by a more trusted link gets no weaker one.
 *
 * Hybrid joins (hybrid.ts) end a cloud link, or a BGP session, on a polled
 * device. When the far end is in another network it is drawn at this network's
 * edge, as an external device that names the real one. A hybrid BGP link is
 * drawn beside the tunnel it runs over when it ends on other interfaces (a
 * router's tunnel interface rather than its outside one); between the same two
 * interfaces, the tunnel's link stands for both.
 */

export type LinkKind = "cloud" | "cdp" | "lldp" | "ipsec" | "ospf" | "bgp" | "eigrp" | "isis" | "mac" | "subnet";

/** A far end outside the network. deviceId is set when it is a device NerdPoll holds in another network. */
export type ExternalEnd = { key: string; label: string; platform: string; role: string; ip: string; deviceId?: number };

export type DerivedLink = {
  kind: LinkKind;
  a: { deviceId: number; interface: string };
  b: { deviceId: number | null; interface: string; external?: ExternalEnd };
  label: string;
  inferred: boolean;
  /** For a port-channel link: the member ports at each end, in a's and b's order. */
  members?: { a: string; b: string }[];
  /** The ends whose switch blocks the link by spanning tree (#300), so nothing passes over it. */
  blocked?: ("a" | "b")[];
};

export const SUBNET_PREFIX = { 4: { min: 29, max: 31 }, 6: { min: 112, max: 127 } } as const;

const PREFIXES: [RegExp, string][] = [
  // Comware abbreviates these as HGE, FGE, and WGE.
  [/^(hundredgig(abit)?e(thernet)?|hge|hu)(?=\d)/, "hundredgige"],
  [/^(fortygig(abit)?e(thernet)?|fge|fo)(?=\d)/, "fortygige"],
  [/^(twenty-?fivegig(abit)?e(thernet)?|twe|wge)(?=\d)/, "twentyfivegige"],
  // VRP abbreviates GigabitEthernet as GE and XGigabitEthernet (10G) as XGE.
  [/^(ten-?gig(abit)?e(thernet)?|xgigabitethernet|xge|te)(?=\d)/, "tengige"],
  [/^(gigabitethernet|gige|gi|ge)(?=\d)/, "gige"],
  [/^(fastethernet|fa)(?=\d)/, "fastethernet"],
  [/^(ethernet|eth|et)(?=\d)/, "ethernet"],
  [/^(port-channel|portchannel|po)(?=\d)/, "port-channel"],
  [/^(bridge-aggregation|bagg)(?=\d)/, "bridge-aggregation"],
  [/^(route-aggregation|ragg)(?=\d)/, "route-aggregation"],
  [/^(vlan-?interface|vlan|vl)(?=\d)/, "vlan"],
  [/^(loopback|lo)(?=\d)/, "loopback"],
  [/^(tunnel|tu)(?=\d)/, "tunnel"],
  [/^(m-gigabitethernet|mge)(?=\d)/, "m-gige"],
  [/^(management|mgmt|ma)(?=\d)/, "mgmt"],
];

/** A comparison key for interface names: GigabitEthernet1/0/1, Gi1/0/1, and gi1/0/1 match. */
export function canonicalInterface(name: string): string {
  let lower = name.trim().toLowerCase().replace(/\s+/g, "");
  for (const [pattern, replacement] of PREFIXES) {
    if (pattern.test(lower)) {
      lower = lower.replace(pattern, replacement);
      break;
    }
  }
  return lower;
}

/** A device name from CDP or LLDP: drop a serial in parentheses and the domain. */
export function shortName(name: string): string {
  const trimmed = name.trim().replace(/\(.*\)$/, "").trim();
  if (/^[\d.]+$/.test(trimmed) || trimmed.includes(":")) return trimmed;
  return trimmed.split(".")[0] ?? trimmed;
}

/**
 * What a device that is no cloud resource is called: its name without the domain, or its address. A controller's device
 * keeps its whole name: a person typed it there, and its dots are no domain ("AP 2.5G Lobby"). A hypervisor's host has a
 * host name there, as any server does.
 */
export const deviceLabel = (device: Pick<DeviceRow, "sys_name" | "management_ip" | "polled_via">): string =>
  (namedByHand(device) ? device.sys_name : shortName(device.sys_name)) || device.management_ip;

const namedByHand = (device: Pick<DeviceRow, "polled_via">): boolean => isController(device.polled_via) && !isHypervisor(device.polled_via);

type Address = { address: string; prefix: number };

/** Whether two interfaces' VRFs can be the two ends of a link: unless both are named and differ. "" is the default table. */
export function vrfCompatible(a: string, b: string): boolean {
  return !a || !b || a === b;
}

export function addressesOf(item: InterfaceRow): Address[] {
  const parse = (text: string | undefined) => {
    try {
      return (JSON.parse(text || "[]") as Address[]).filter((entry) => entry && typeof entry.address === "string");
    } catch {
      return [];
    }
  };
  return [...parse(item.ipv4), ...parse(item.ipv6)];
}

/** Hypervisor hosts on switch ports (#308), with the rows of the ends in other networks. */
export type HostLinkData = { links: HostLink[]; devices: DeviceRow[] };

/** The hybrid joins that touch one network, with the device rows of their far ends. */
export type HybridLinkData = { joins: HybridJoin[]; devices: DeviceRow[] };

/** The model of one network. declaredLinks and hybrid may be left out where there are none. */
export type LinkData = Omit<NetworkData, "declaredLinks" | "hybrid"> & { declaredLinks?: NetworkData["declaredLinks"]; hybrid?: HybridLinkData };

/** A session with no address to go by: an OSPFv3 or IS-IS neighbor known by router ID alone, or a peer at a link-local IPv6 address. */
function addressless(peer: RoutingPeerRow): boolean {
  return !peer.remote_address || (ipFamily(peer.remote_address) === 6 && isLocalOnly(peer.remote_address));
}

/** A routing link's label: OSPF over IPv4 (OSPFv2) or IPv6 (OSPFv3), BGP with the peer's AS, EIGRP with the AS both share, or IS-IS. */
export function routingLabel(peer: Pick<RoutingPeerRow, "protocol" | "remote_address" | "remote_as">): string {
  if (peer.protocol === "ospf") return ipFamily(peer.remote_address) === 4 ? "OSPF" : "OSPFv3";
  return `${PROTOCOL_NAME[peer.protocol]}${peer.remote_as ? ` AS ${peer.remote_as}` : ""}`;
}

/** What an external routing peer is, for its node: BGP peer and AS, or a neighbor and its router or system ID, and the VRF. */
function peerPlatform(peer: RoutingPeerRow, vrf: string): string {
  return [
    peer.protocol === "bgp" ? `BGP peer${peer.remote_as ? `, AS ${peer.remote_as}` : ""}` : `${routingLabel(peer)} neighbor${peer.remote_id ? `, ${peer.protocol === "isis" ? "system" : "router"} ID ${peer.remote_id}` : ""}`,
    vrf ? `VRF ${vrf}` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

export function deriveLinks(data: LinkData): DerivedLink[] {
  const deviceIds = new Set(data.devices.map((device) => device.id));
  /** Devices read from a cloud provider's API rather than polled. */
  const cloudIds = new Set(data.devices.filter((device) => !isPolled(device)).map((device) => device.id));
  const byIp = new Map<string, number>();
  const byName = new Map<string, number>();
  const byResource = new Map<string, number>();
  const byController = new Map<string, number>();
  const elsewhere = new Map((data.managedElsewhere ?? []).map((row) => [row.controller_id, row]));
  for (const row of data.devices) {
    if (row.management_ip && !byIp.has(row.management_ip)) byIp.set(row.management_ip, row.id);
    if (row.cloud_resource_id) byResource.set(row.cloud_resource_id, row.id);
    if (row.controller_id) byController.set(row.controller_id, row.id);
    for (const key of [row.sys_name, row.hostname, namedByHand(row) ? "" : shortName(row.sys_name)]) if (key) byName.set(key.toLowerCase(), row.id);
  }
  const interfacesByDevice = new Map<number, InterfaceRow[]>();
  for (const item of data.interfaces) {
    interfacesByDevice.set(item.device_id, [...(interfacesByDevice.get(item.device_id) ?? []), item]);
    for (const entry of addressesOf(item)) if (!byIp.has(entry.address) && !isLocalOnly(entry.address)) byIp.set(entry.address, item.device_id);
  }

  /** The device's own spelling of an interface name, when it reported one that matches. */
  const ownName = (deviceId: number, name: string): string => {
    const key = canonicalInterface(name);
    const match = (interfacesByDevice.get(deviceId) ?? []).find((item) => canonicalInterface(item.name) === key || canonicalInterface(item.descr) === key);
    return match?.name || name;
  };
  /** The interface whose subnet holds an address (not a host route such as a loopback), one in the given VRF first. */
  const facing = (deviceId: number, address: string, vrf: string) => {
    const found = (interfacesByDevice.get(deviceId) ?? []).filter((item) =>
      addressesOf(item).some((own) => own.prefix < (ipFamily(address) === 6 ? 128 : 32) && inSubnet(address, own.address, own.prefix)),
    );
    return (found.find((item) => item.vrf === vrf) ?? found[0])?.name;
  };
  /** Every interface, on any device, that holds an address. */
  const holders = new Map<string, { deviceId: number; name: string; prefix: number; vrf: string }[]>();
  for (const item of data.interfaces) {
    for (const entry of addressesOf(item)) {
      holders.set(entry.address, [...(holders.get(entry.address) ?? []), { deviceId: item.device_id, name: item.name, prefix: entry.prefix, vrf: item.vrf ?? "" }]);
    }
  }

  const links: DerivedLink[] = [];
  const endKeys = new Set<string>();
  const pairs = new Set<string>();
  const pairKey = (a: number, b: number | string) => [String(a), String(b)].sort().join("~");
  const add = (link: DerivedLink, remoteKey: number | string): boolean => {
    const ends = [`${link.a.deviceId}|${canonicalInterface(link.a.interface)}`, `${remoteKey}|${canonicalInterface(link.b.interface)}`].sort().join("~");
    if (endKeys.has(ends)) return false;
    endKeys.add(ends);
    pairs.add(pairKey(link.a.deviceId, remoteKey));
    links.push(link);
    return true;
  };
  /** The port-channel a port is a member of, by the device's own spelling, or "". */
  const bundleOf = (deviceId: number, name: string): string => {
    const key = canonicalInterface(name);
    return (interfacesByDevice.get(deviceId) ?? []).find((item) => item.member_of && (canonicalInterface(item.name) === key || canonicalInterface(item.descr) === key))?.member_of ?? "";
  };
  /** Port-channel links by their two ends, with the member pairs seen so far. */
  const bundles = new Map<string, { link: DerivedLink; external: boolean; seen: Set<string> }>();

  // Hybrid joins: a far end that is a device NerdPoll holds, in this network or another.
  const joins = data.hybrid?.joins ?? [];
  const farRows = new Map((data.hybrid?.devices ?? []).map((row) => [row.id, row]));
  const joinByDeclared = new Map(joins.filter((join) => join.declaredLinkId !== undefined).map((join) => [join.declaredLinkId!, join]));
  const joinByPeer = new Map<number, HybridJoin>();
  for (const join of joins) {
    if (join.cloudPeerId !== undefined) joinByPeer.set(join.cloudPeerId, join);
    if (join.polledPeerId !== undefined) joinByPeer.set(join.polledPeerId, join);
  }
  /** One end of a hybrid join, seen from this network, with the key add() pairs it by. */
  const far = (end: HybridJoin["cloud"]): { side: DerivedLink["b"]; key: number | string } | null => {
    if (deviceIds.has(end.deviceId)) return { side: { deviceId: end.deviceId, interface: end.interface }, key: end.deviceId };
    const row = farRows.get(end.deviceId);
    if (!row) return null;
    const polled = isPolled(row);
    const external: ExternalEnd = {
      key: `device:${row.id}`,
      label: (polled ? deviceLabel(row) : row.sys_name || row.cloud_resource_id) || `device ${row.id}`,
      platform: row.platform.slice(0, 120),
      role: row.role,
      ip: row.management_ip,
      deviceId: row.id,
    };
    return { side: { deviceId: null, interface: end.interface, external }, key: `x:${external.key}` };
  };

  // 0. Links a cloud provider states.
  for (const declared of data.declaredLinks ?? []) {
    if (!deviceIds.has(declared.device_id) || !declared.local_interface) continue;
    const local = { deviceId: declared.device_id, interface: declared.local_interface };
    const label = declared.label;
    const join = joinByDeclared.get(declared.id);
    const joined = join ? far(join.terrestrial) : null;
    if (joined) {
      add({ kind: "cloud", a: local, b: joined.side, label, inferred: false }, joined.key);
      continue;
    }
    const remoteId = declared.remote_resource_id ? byResource.get(declared.remote_resource_id) : undefined;
    if (remoteId !== undefined) {
      if (remoteId === declared.device_id) continue;
      add({ kind: "cloud", a: local, b: { deviceId: remoteId, interface: declared.remote_interface }, label, inferred: false }, remoteId);
      continue;
    }
    const key = (declared.remote_resource_id || declared.remote_ip || declared.remote_name).toLowerCase();
    if (!key) continue;
    const external: ExternalEnd = {
      key,
      label: declared.remote_name || declared.remote_resource_id || declared.remote_ip,
      platform: declared.remote_platform.slice(0, 120),
      role: declared.remote_role,
      ip: declared.remote_ip,
    };
    add({ kind: "cloud", a: local, b: { deviceId: null, interface: declared.remote_interface, external }, label, inferred: false }, `x:${key}`);
  }

  // 0b. The same joins seen from the polled device, when the cloud end is in another network.
  for (const join of joins) {
    if (join.kind !== "cloud" || !deviceIds.has(join.terrestrial.deviceId) || deviceIds.has(join.cloud.deviceId)) continue;
    const joined = far(join.cloud);
    if (!joined) continue;
    add(
      { kind: "cloud", a: { deviceId: join.terrestrial.deviceId, interface: join.terrestrial.interface }, b: joined.side, label: join.terrestrial.label, inferred: false },
      joined.key,
    );
  }

  // 1. CDP and LLDP neighbors.
  const networkOf = new Map(data.devices.map((row) => [row.id, row.network_id]));
  const accessPointOf = accessPointFinder(data.accessPoints ?? [], (deviceId) => networkOf.get(deviceId));
  for (const neighbor of data.neighbors) {
    if (!deviceIds.has(neighbor.device_id) || !neighbor.local_interface || !neighbor.remote_interface) continue;
    const managed = neighbor.remote_controller_id ? elsewhere.get(neighbor.remote_controller_id) : undefined;
    if (managed) {
      // The controller's own device, which NerdPoll reads in another network.
      const external: ExternalEnd = { key: `device:${managed.id}`, label: deviceLabel(managed) || `device ${managed.id}`, platform: managed.platform.slice(0, 120), role: managed.role, ip: managed.management_ip, deviceId: managed.id };
      add({ kind: neighbor.protocol, a: { deviceId: neighbor.device_id, interface: ownName(neighbor.device_id, neighbor.local_interface) }, b: { deviceId: null, interface: neighbor.remote_interface, external }, label: "", inferred: false }, `x:${external.key}`);
      continue;
    }
    const remoteId =
      (neighbor.remote_controller_id ? byController.get(neighbor.remote_controller_id) : undefined) ??
      (neighbor.remote_ip ? byIp.get(neighbor.remote_ip) : undefined) ??
      byName.get(neighbor.remote_name.toLowerCase()) ??
      byName.get(shortName(neighbor.remote_name).toLowerCase());
    const localInterface = ownName(neighbor.device_id, neighbor.local_interface);
    const localBundle = bundleOf(neighbor.device_id, localInterface);
    if (remoteId !== undefined) {
      if (remoteId === neighbor.device_id) continue;
      const remoteInterface = ownName(remoteId, neighbor.remote_interface);
      const remoteBundle = bundleOf(remoteId, remoteInterface);
      if (localBundle || remoteBundle) {
        const a = { deviceId: neighbor.device_id, interface: localBundle || localInterface };
        const b = { deviceId: remoteId, interface: remoteBundle || remoteInterface };
        const key = [`${a.deviceId}|${canonicalInterface(a.interface)}`, `${b.deviceId}|${canonicalInterface(b.interface)}`].sort().join("~");
        let entry = bundles.get(key);
        if (!entry) {
          const link: DerivedLink = { kind: neighbor.protocol, a, b, label: "", inferred: false, members: [] };
          if (!add(link, remoteId)) continue;
          entry = { link, external: false, seen: new Set() };
          bundles.set(key, entry);
        }
        // Each end reports the same pair; keep it once, in the link's a/b order.
        const pair = entry.link.a.deviceId === neighbor.device_id ? { a: localInterface, b: remoteInterface } : { a: remoteInterface, b: localInterface };
        const pairKeyText = `${canonicalInterface(pair.a)}~${canonicalInterface(pair.b)}`;
        if (!entry.seen.has(pairKeyText)) {
          entry.seen.add(pairKeyText);
          entry.link.members!.push(pair);
        }
        continue;
      }
      add(
        { kind: neighbor.protocol, a: { deviceId: neighbor.device_id, interface: localInterface }, b: { deviceId: remoteId, interface: ownName(remoteId, neighbor.remote_interface) }, label: "", inferred: false },
        remoteId,
      );
      continue;
    }
    // An access point is what its controller says it is (#295).
    const accessPoint = accessPointOf(neighbor);
    const label = shortName(neighbor.remote_name) || accessPoint?.name || neighbor.remote_ip || neighbor.remote_chassis_id;
    if (!label) continue;
    const external: ExternalEnd = {
      key: label.toLowerCase(),
      label,
      platform: accessPoint?.model || neighbor.remote_platform.slice(0, 120),
      role: accessPoint ? "wireless" : roleFromCapabilities(neighbor.remote_capabilities),
      ip: neighbor.remote_ip || accessPoint?.ip || "",
    };
    if (localBundle) {
      // A bundle to a device NerdPoll did not poll: one link, naming the far ports.
      const key = `${neighbor.device_id}|${canonicalInterface(localBundle)}~x:${external.key}`;
      let entry = bundles.get(key);
      if (!entry) {
        const link: DerivedLink = { kind: neighbor.protocol, a: { deviceId: neighbor.device_id, interface: localBundle }, b: { deviceId: null, interface: "", external }, label: "", inferred: false, members: [] };
        if (!add(link, `x:${external.key}|${localBundle}`)) continue;
        entry = { link, external: true, seen: new Set() };
        bundles.set(key, entry);
      }
      const pairKeyText = `${canonicalInterface(localInterface)}~${canonicalInterface(neighbor.remote_interface)}`;
      if (!entry.seen.has(pairKeyText)) {
        entry.seen.add(pairKeyText);
        entry.link.members!.push({ a: localInterface, b: neighbor.remote_interface });
      }
      continue;
    }
    add({ kind: neighbor.protocol, a: { deviceId: neighbor.device_id, interface: localInterface }, b: { deviceId: null, interface: neighbor.remote_interface, external }, label: "", inferred: false }, `x:${external.key}`);
  }
  for (const { link, external } of bundles.values()) {
    const count = link.members!.length;
    link.label = `LAG, ${count} member${count === 1 ? "" : "s"}`;
    if (external) link.b.interface = [...new Set(link.members!.map((pair) => pair.b))].join(", ");
  }

  // 1b. IPsec tunnels, each once: the other end lists it too. A cloud gateway's tunnel is a link of its own already.
  for (const tunnel of data.ipsecTunnels ?? []) {
    if (!deviceIds.has(tunnel.device_id) || tunnel.up === 0) continue;
    const ends = (holders.get(tunnel.remote_address) ?? []).filter((entry) => deviceIds.has(entry.deviceId));
    const far = new Set(ends.map((entry) => entry.deviceId));
    const remote = ends[0];
    if (!remote || far.size !== 1 || remote.deviceId === tunnel.device_id || cloudIds.has(remote.deviceId) || pairs.has(pairKey(tunnel.device_id, remote.deviceId))) continue;
    const near = tunnel.interface || (holders.get(tunnel.local_address) ?? []).find((entry) => entry.deviceId === tunnel.device_id)?.name || tunnel.name;
    if (!near) continue;
    // The far end by its own list, else the port that holds the address.
    const back = data.ipsecTunnels!.find((other) => other.device_id === remote.deviceId && other.interface && (tunnel.local_address ? other.remote_address === tunnel.local_address : holders.get(other.remote_address)?.every((entry) => entry.deviceId === tunnel.device_id)));
    add(
      { kind: "ipsec", a: { deviceId: tunnel.device_id, interface: ownName(tunnel.device_id, near) }, b: { deviceId: remote.deviceId, interface: back ? ownName(remote.deviceId, back.interface) : remote.name }, label: "IPsec tunnel", inferred: false },
      remote.deviceId,
    );
  }

  /** The pairs a link stated outright joins: a host may have several cards, so its own links do not stop each other. */
  const stated = new Set(pairs);

  // 2. Routing adjacencies that are up.
  /** Each device's own router IDs: those its sessions report, and the IPv4 addresses it holds (a loopback is the usual router ID). */
  const ownIds = new Map<number, Set<string>>();
  const claim = (deviceId: number, id: string) => {
    if (id) ownIds.set(deviceId, (ownIds.get(deviceId) ?? new Set()).add(id));
  };
  for (const peer of data.routingPeers) claim(peer.device_id, peer.local_id);
  for (const [address, list] of holders) if (ipFamily(address) === 4) for (const entry of list) claim(entry.deviceId, address);
  for (const peer of data.routingPeers) {
    if (!peer.up || !deviceIds.has(peer.device_id) || (!peer.remote_address && !peer.remote_id)) continue;
    const join = joinByPeer.get(peer.id);
    if (join) {
      const [own, other] = join.cloudPeerId === peer.id ? [join.cloud, join.terrestrial] : [join.terrestrial, join.cloud];
      const joined = far(other);
      if (joined) {
        add({ kind: "bgp", a: { deviceId: peer.device_id, interface: own.interface }, b: joined.side, label: own.label, inferred: true }, joined.key);
        continue;
      }
    }
    const vrf = peer.vrf ?? "";
    const label = routingLabel(peer);
    // No address to go by (OSPFv3 neighbors, BGP over link-local addresses): pair the two routers by
    // router ID. The far router is the one device that has the peer's router ID as its own, and the far
    // interface is that of its one session of the same kind back to one of this device's router IDs.
    if (addressless(peer)) {
      if (!peer.remote_id || !peer.local_interface) continue;
      const owners = [...ownIds].filter(([deviceId, ids]) => deviceId !== peer.device_id && deviceIds.has(deviceId) && ids.has(peer.remote_id)).map(([deviceId]) => deviceId);
      if (owners.length > 1) continue;
      const owner = owners[0];
      if (owner !== undefined) {
        const mine = ownIds.get(peer.device_id) ?? new Set<string>();
        const back = data.routingPeers.filter(
          (other) =>
            other.device_id === owner &&
            other.protocol === peer.protocol &&
            other.up &&
            other.local_interface &&
            addressless(other) &&
            mine.has(other.remote_id) &&
            vrfCompatible(vrf, other.vrf ?? ""),
        );
        // None: the far router's side was not read. Several: parallel links NerdPoll cannot tell apart.
        if (back.length !== 1 || pairs.has(pairKey(peer.device_id, owner))) continue;
        add({ kind: peer.protocol, a: { deviceId: peer.device_id, interface: peer.local_interface }, b: { deviceId: owner, interface: back[0]!.local_interface }, label, inferred: true }, owner);
        continue;
      }
      if (cloudIds.has(peer.device_id)) continue;
      const key = `rid:${peer.remote_id}${vrf ? `%${vrf}` : ""}`;
      if (pairs.has(pairKey(peer.device_id, `x:${key}`))) continue;
      const external: ExternalEnd = { key, label: peer.remote_id, platform: peerPlatform(peer, vrf), role: "router", ip: "" };
      add(
        { kind: peer.protocol, a: { deviceId: peer.device_id, interface: peer.local_interface }, b: { deviceId: null, interface: peer.remote_address || peer.remote_id, external }, label, inferred: true },
        `x:${key}`,
      );
      continue;
    }
    const localInterface = facing(peer.device_id, peer.remote_address, vrf) ?? (peer.local_interface || undefined);
    if (!localInterface) continue;
    const others = (holders.get(peer.remote_address) ?? []).filter((entry) => entry.deviceId !== peer.device_id && deviceIds.has(entry.deviceId));
    const fits = others.filter((entry) => vrfCompatible(vrf, entry.vrf));
    const devicesOf = (list: typeof others) => new Set(list.map((entry) => entry.deviceId));
    // Several devices hold the address: only one in the peer's own VRF settles it.
    const chosen = devicesOf(fits).size === 1 ? fits : fits.filter((entry) => entry.vrf === vrf);
    if (devicesOf(chosen).size > 1 || (chosen.length === 0 && fits.length > 0)) continue;
    const remote = chosen[0];
    if (remote) {
      if (pairs.has(pairKey(peer.device_id, remote.deviceId))) continue;
      if (remote.prefix >= (ipFamily(peer.remote_address) === 6 ? 128 : 32)) continue;
      add({ kind: peer.protocol, a: { deviceId: peer.device_id, interface: localInterface }, b: { deviceId: remote.deviceId, interface: remote.name }, label, inferred: true }, remote.deviceId);
      continue;
    }
    // The peer's own address, or a device's management address that no interface holds: not a link.
    if (others.length === 0 && byIp.has(peer.remote_address)) continue;
    // A cloud router's BGP peer sits across a VPN tunnel or an Interconnect attachment, which already
    // links to the far end. Only a peer NerdPoll knows as a device gets a link of its own.
    if (cloudIds.has(peer.device_id)) continue;
    // A peer in a VRF is its own far end: two customers' 10.0.0.2 are two devices.
    const key = vrf ? `${peer.remote_address.toLowerCase()}%${vrf}` : peer.remote_address.toLowerCase();
    if (pairs.has(pairKey(peer.device_id, `x:${key}`))) continue;
    const external: ExternalEnd = {
      key,
      label: peer.remote_address,
      platform: peerPlatform(peer, vrf),
      role: "router",
      ip: peer.remote_address,
    };
    add({ kind: peer.protocol, a: { deviceId: peer.device_id, interface: localInterface }, b: { deviceId: null, interface: peer.remote_address, external }, label, inferred: true }, `x:${key}`);
  }

  // 3. Hypervisor hosts on the switch port that learned them (#308), in this network or another.
  const hostRows = new Map((data.hosts?.devices ?? []).map((row) => [row.id, row]));
  for (const seen of data.hosts?.links ?? []) {
    const [near, away] = deviceIds.has(seen.switchId)
      ? [{ deviceId: seen.switchId, interface: seen.switchInterface }, { deviceId: seen.hostId, interface: seen.hostInterface }]
      : [{ deviceId: seen.hostId, interface: seen.hostInterface }, { deviceId: seen.switchId, interface: seen.switchInterface }];
    const link = { kind: "mac" as const, a: near, label: "seen by MAC address", inferred: true };
    if (deviceIds.has(away.deviceId)) {
      if (!stated.has(pairKey(near.deviceId, away.deviceId))) add({ ...link, b: away }, away.deviceId);
      continue;
    }
    const row = hostRows.get(away.deviceId);
    if (!row || stated.has(pairKey(near.deviceId, `x:device:${row.id}`))) continue;
    // A host that CDP or LLDP named already is drawn by that name.
    const label = deviceLabel(row) || `device ${row.id}`;
    if (stated.has(pairKey(near.deviceId, `x:${label.toLowerCase()}`)) || stated.has(pairKey(near.deviceId, `x:${row.sys_name.toLowerCase()}`))) continue;
    add({ ...link, b: { deviceId: null, interface: away.interface, external: { key: `device:${row.id}`, label, platform: row.platform.slice(0, 120), role: row.role, ip: row.management_ip, deviceId: row.id } } }, `x:device:${row.id}`);
  }

  // 4. Point-to-point subnets: two interfaces compatible with each other and with no other in the subnet.
  type Member = { deviceId: number; interface: string; vrf: string; address: string };
  const subnets = new Map<string, Member[]>();
  for (const item of data.interfaces) {
    if (!deviceIds.has(item.device_id)) continue;
    const vrf = item.vrf ?? "";
    for (const entry of addressesOf(item)) {
      const family = ipFamily(entry.address);
      if (family === 0 || isLocalOnly(entry.address)) continue;
      const range = SUBNET_PREFIX[family];
      if (entry.prefix < range.min || entry.prefix > range.max) continue;
      const key = subnetOf(entry.address, entry.prefix);
      const list = subnets.get(key) ?? [];
      if (!list.some((own) => own.deviceId === item.device_id && own.vrf === vrf)) list.push({ deviceId: item.device_id, interface: item.name, vrf, address: entry.address });
      subnets.set(key, list);
    }
  }
  for (const [key, members] of subnets) {
    const partners = (member: Member) => members.filter((other) => other.deviceId !== member.deviceId && vrfCompatible(member.vrf, other.vrf));
    for (const [index, a] of members.entries()) {
      const mine = partners(a);
      if (mine.length !== 1) continue;
      const b = mine[0]!;
      // Each pair once, and only when b has no other partner either.
      if (members.indexOf(b) < index || partners(b).length !== 1 || a.address === b.address) continue;
      if (pairs.has(pairKey(a.deviceId, b.deviceId))) continue;
      const shared = a.vrf && a.vrf === b.vrf ? `, VRF ${a.vrf}` : "";
      add(
        { kind: "subnet", a: { deviceId: a.deviceId, interface: a.interface }, b: { deviceId: b.deviceId, interface: b.interface }, label: `subnet ${key}${shared}`, inferred: true },
        b.deviceId,
      );
    }
  }
  markBlocked(links, data, bundleOf);
  return links;
}

/** A port's name to compare: a Juniper switch runs spanning tree on the port's unit 0. */
const portKey = (deviceId: number, name: string) => `${deviceId}|${canonicalInterface(name).replace(/\.0$/, "")}`;

/** Mark the links a switch at either end blocks by spanning tree (#300). Only a neighbor's link: it is the one between two ports. */
function markBlocked(links: DerivedLink[], data: LinkData, bundleOf: (deviceId: number, name: string) => string): void {
  const blocked = new Set<string>();
  for (const row of data.spanningTree ?? []) {
    for (const port of blockedPorts(row)) blocked.add(portKey(row.device_id, bundleOf(row.device_id, port.interface) || port.interface));
  }
  if (blocked.size === 0) return;
  for (const link of links) {
    if (link.kind !== "cdp" && link.kind !== "lldp") continue;
    const ends = (["a", "b"] as const).filter((end) => link[end].deviceId !== null && blocked.has(portKey(link[end].deviceId!, link[end].interface)));
    if (ends.length > 0) link.blocked = ends;
  }
}
