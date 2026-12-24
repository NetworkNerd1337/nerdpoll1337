import { isLocalOnly } from "../discovery/ip.js";
import { addressesOf, shortName } from "./links.js";
import type { DeclaredLinkRow, DeviceRow, InterfaceRow, RoutingPeerRow } from "./store.js";

/**
 * Hybrid links: where a cloud network meets a polled device. Everything comes
 * from what NerdPoll already holds; nothing new is read from a device or a
 * cloud. The cloud and the terrestrial device are usually in different
 * networks, so each network's diagram shows the other end at its edge.
 *
 *   address  A cloud link's far end is an address (a VPN tunnel's customer
 *            gateway, local network gateway, or external VPN gateway; a Direct
 *            Connect, ExpressRoute, or Interconnect customer router), and exactly
 *            one polled device has that address. The link ends on that device,
 *            on the interface that holds the address. Drawn solid.
 *   bgp      A cloud BGP session's own address is a polled router's BGP peer, the
 *            session's far address is on that router, and their AS numbers agree
 *            where both are known. A link-local (169.254.0.0/16, fe80::/10) inside
 *            address is reused across tunnels and clouds, so it matches only
 *            together with the AS or with the outside address of the tunnel the
 *            session runs over. Drawn dashed, like every BGP link.
 *
 * Matching is by exact address only. A match NerdPoll cannot settle (an address
 * on two polled devices, a peer that fits two cloud sessions) is noted for the
 * scan log and not drawn.
 */

export type HybridEnd = { deviceId: number; interface: string; label: string };

export type HybridJoin = {
  kind: "cloud" | "bgp";
  /** The cloud side, with the label the link has from there. */
  cloud: HybridEnd;
  /** The polled device's side, with the label the link has from there. */
  terrestrial: HybridEnd;
  /** For an address join: the cloud link it replaces the far end of. */
  declaredLinkId?: number;
  /** For a BGP join: the two sessions it pairs. */
  cloudPeerId?: number;
  polledPeerId?: number;
};

export type HybridNote = { text: string; deviceIds: number[] };

export type HybridInput = {
  /** Cloud resources and polled devices. */
  devices: DeviceRow[];
  /** Interfaces of polled devices that have an address. */
  interfaces: InterfaceRow[];
  /** Links cloud providers state. */
  declaredLinks: DeclaredLinkRow[];
  /** BGP sessions: cloud routers' and polled devices'. */
  routingPeers: RoutingPeerRow[];
};

export type HybridResult = { joins: HybridJoin[]; notes: HybridNote[] };

export const isPolled = (device: Pick<DeviceRow, "polled_via">): boolean => device.polled_via === "snmp" || device.polled_via === "ssh" || device.polled_via === "gnmi";

/** How a device is named in a log line or on the far end of a link. */
export function hybridName(device: DeviceRow): string {
  return isPolled(device) ? shortName(device.sys_name) || device.management_ip : device.sys_name || device.cloud_resource_id;
}

const bgpLabel = (as: number | null) => `BGP${as ? ` AS ${as}` : ""}`;

export function joinHybrid(input: HybridInput): HybridResult {
  const byId = new Map(input.devices.map((device) => [device.id, device]));
  const byResource = new Map(input.devices.filter((device) => device.cloud_resource_id).map((device) => [device.cloud_resource_id, device]));
  const name = (id: number) => {
    const device = byId.get(id);
    return device ? hybridName(device) : `device ${id}`;
  };
  const polled = (id: number) => {
    const device = byId.get(id);
    return device !== undefined && isPolled(device);
  };
  const cloud = (id: number) => {
    const device = byId.get(id);
    return device !== undefined && !isPolled(device);
  };

  // Every address on a polled device, with the interface that holds it. A management address that
  // is on no interface stands for itself.
  const holders = new Map<string, Map<number, string>>();
  const hold = (address: string, deviceId: number, port: string) => {
    if (!address) return;
    const entry = holders.get(address) ?? new Map<number, string>();
    if (!entry.has(deviceId)) entry.set(deviceId, port);
    holders.set(address, entry);
  };
  for (const item of input.interfaces) {
    if (!polled(item.device_id) || !item.name) continue;
    for (const own of addressesOf(item)) hold(own.address, item.device_id, item.name);
  }
  for (const device of input.devices) if (isPolled(device) && device.management_ip) hold(device.management_ip, device.id, device.management_ip);
  const holdersOf = (address: string) => [...(holders.get(address) ?? new Map<number, string>())].map(([deviceId, port]) => ({ deviceId, port }));

  const joins: HybridJoin[] = [];
  const notes = new Map<string, HybridNote>();
  const note = (text: string, deviceIds: number[]) => notes.set(text, { text, deviceIds: [...new Set(deviceIds)] });

  const linksByDevice = new Map<number, DeclaredLinkRow[]>();
  for (const entry of input.declaredLinks) linksByDevice.set(entry.device_id, [...(linksByDevice.get(entry.device_id) ?? []), entry]);

  // 1. A cloud link's far end is an address that one polled device has.
  for (const entry of input.declaredLinks) {
    if (!cloud(entry.device_id) || !entry.local_interface) continue;
    const address = entry.remote_ip;
    if (!address || isLocalOnly(address)) continue;
    // The far end is another cloud resource NerdPoll holds: that link is drawn to it already.
    if (entry.remote_resource_id && byResource.has(entry.remote_resource_id)) continue;
    const found = holdersOf(address);
    if (found.length === 0) continue;
    const label = entry.label || "cloud";
    if (found.length > 1) {
      note(
        `${name(entry.device_id)} ${entry.local_interface} (${label}) ends at ${address}, an address of ${found.length} polled devices: ${found.map((end) => name(end.deviceId)).join(", ")}. Not drawn.`,
        [entry.device_id, ...found.map((end) => end.deviceId)],
      );
      continue;
    }
    const [end] = found as [{ deviceId: number; port: string }];
    joins.push({
      kind: "cloud",
      cloud: { deviceId: entry.device_id, interface: entry.local_interface, label },
      terrestrial: { deviceId: end.deviceId, interface: end.port, label },
      declaredLinkId: entry.id,
    });
  }

  // 2. A cloud BGP session and a polled router's BGP peer that are the two ends of one session.
  /** The non-link-local addresses at the far end of the tunnel a cloud session runs over: its own link, or one hop on. */
  const outsideOf = (peer: RoutingPeerRow): string[] => {
    const out: string[] = [];
    for (const entry of linksByDevice.get(peer.device_id) ?? []) {
      if (entry.local_interface !== peer.local_interface) continue;
      if (entry.remote_ip) out.push(entry.remote_ip);
      const next = entry.remote_resource_id ? byResource.get(entry.remote_resource_id) : undefined;
      for (const hop of next ? (linksByDevice.get(next.id) ?? []) : []) if (hop.local_interface === entry.remote_interface && hop.remote_ip) out.push(hop.remote_ip);
    }
    return out.filter((address) => !isLocalOnly(address));
  };
  const polledByRemote = new Map<string, RoutingPeerRow[]>();
  for (const peer of input.routingPeers) {
    if (peer.protocol !== "bgp" || !polled(peer.device_id) || !peer.remote_address) continue;
    polledByRemote.set(peer.remote_address, [...(polledByRemote.get(peer.remote_address) ?? []), peer]);
  }
  type Candidate = { cloud: RoutingPeerRow; polled: RoutingPeerRow; strength: number; port: string };
  const candidates: Candidate[] = [];
  for (const session of input.routingPeers) {
    if (session.protocol !== "bgp" || !cloud(session.device_id) || !session.local_address || !session.remote_address) continue;
    const outside = outsideOf(session);
    for (const peer of polledByRemote.get(session.local_address) ?? []) {
      // The session's far address must be the polled router's own.
      const port = holders.get(session.remote_address)?.get(peer.device_id) ?? (peer.local_address === session.remote_address ? peer.local_interface || session.remote_address : undefined);
      if (port === undefined) continue;
      const asKnown = peer.remote_as !== null && session.local_as !== null;
      if (asKnown && peer.remote_as !== session.local_as) continue;
      const viaOutside = outside.some((address) => holders.get(address)?.has(peer.device_id));
      if (isLocalOnly(session.local_address) && !asKnown && !viaOutside) continue;
      candidates.push({ cloud: session, polled: peer, strength: (viaOutside ? 2 : 0) + (asKnown ? 1 : 0), port });
    }
  }
  // A match NerdPoll cannot settle is left out. Where one candidate has more evidence than the
  // others (the tunnel's outside address as well as the AS), it wins.
  const settle = (key: (candidate: Candidate) => number, describe: (group: Candidate[]) => HybridNote) => {
    const groups = new Map<number, Candidate[]>();
    for (const candidate of candidates) groups.set(key(candidate), [...(groups.get(key(candidate)) ?? []), candidate]);
    const keep = new Set<Candidate>();
    for (const group of groups.values()) {
      const best = Math.max(...group.map((candidate) => candidate.strength));
      const top = group.filter((candidate) => candidate.strength === best);
      if (top.length === 1) keep.add(top[0]!);
      else {
        const described = describe(top);
        note(described.text, described.deviceIds);
      }
    }
    candidates.splice(0, candidates.length, ...candidates.filter((candidate) => keep.has(candidate)));
  };
  const sessionText = (session: RoutingPeerRow) => `${name(session.device_id)} (${session.local_interface || session.local_address}${session.local_as ? `, AS ${session.local_as}` : ""})`;
  settle(
    (candidate) => candidate.polled.id,
    (group) => {
      const peer = group[0]!.polled;
      return {
        text: `${name(peer.device_id)}'s BGP peer ${peer.remote_address}${peer.remote_as ? ` (AS ${peer.remote_as})` : ""} matches ${group.length} cloud BGP sessions: ${group.map((candidate) => sessionText(candidate.cloud)).join(", ")}. Not drawn.`,
        deviceIds: [peer.device_id, ...group.map((candidate) => candidate.cloud.device_id)],
      };
    },
  );
  settle(
    (candidate) => candidate.cloud.id,
    (group) => {
      const session = group[0]!.cloud;
      return {
        text: `${sessionText(session)}'s BGP session from ${session.local_address} to ${session.remote_address} matches BGP peers on ${group.length} polled devices: ${group.map((candidate) => name(candidate.polled.device_id)).join(", ")}. Not drawn.`,
        deviceIds: [session.device_id, ...group.map((candidate) => candidate.polled.device_id)],
      };
    },
  );
  for (const candidate of candidates) {
    joins.push({
      kind: "bgp",
      cloud: { deviceId: candidate.cloud.device_id, interface: candidate.cloud.local_interface || candidate.cloud.local_address, label: bgpLabel(candidate.cloud.remote_as) },
      terrestrial: { deviceId: candidate.polled.device_id, interface: candidate.port, label: bgpLabel(candidate.polled.remote_as) },
      cloudPeerId: candidate.cloud.id,
      polledPeerId: candidate.polled.id,
    });
  }
  return { joins, notes: [...notes.values()] };
}
