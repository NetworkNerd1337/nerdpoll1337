import type { Identified, IdentifiedHosts } from "../ai/names.js";
import { addressesOf, canonicalInterface, deriveLinks, shortName } from "../devices/links.js";
import { redundancyTexts } from "../devices/redundancy.js";
import { modelOf, type NetworkData } from "../devices/store.js";
import { ipFamily, isLocalOnly } from "../discovery/ip.js";
import { mergeVlans, storedSwitchport } from "../discovery/vlans.js";

export { canonicalInterface, shortName } from "../devices/links.js";

/**
 * Build NerdGram's network JSON (schemaVersion 1, `GET /api/v1/schema/network.json`)
 * from what NerdPoll knows about one network. The schema rejects unknown
 * properties, so every object here is built field by field.
 */

export type NetworkJson = {
  schemaVersion: 1;
  format: "network";
  devices: NetworkDevice[];
  interfaces: NetworkInterface[];
  links: NetworkLink[];
  /** Each VLAN id once, named by the first device in name order that names it. Omitted when no switch reported VLANs. */
  vlans?: { id: number; name?: string }[];
};

type Address = { address: string; prefix: number };
/** diagram: another diagram's workspace .mmd path, which NerdGram turns into a click through to it (#118). */
type NetworkDevice = { name: string; platform?: string; model?: string; role?: string; site?: string; managementIp?: string; diagram?: string };

/**
 * Click-through to other diagrams (#118): given a device NerdPoll holds, the
 * path of the diagram that device belongs in, or undefined for none. For a
 * network's own diagram it is asked about the devices at its edge that belong
 * to another network; for a combined diagram, about every device.
 */
export type DiagramLinks = { of: (deviceId: number) => string | undefined; own: boolean };
type NetworkInterface = {
  device: string;
  name: string;
  description?: string;
  speed?: string;
  adminStatus?: "up" | "down";
  operStatus?: "up" | "down";
  ipv4?: Address[];
  ipv6?: Address[];
  /** The routing domain: for a cloud network, the VPC's name. */
  vrf?: string;
  /** NerdGram writes a link's VLAN line from these. trunkVlans is omitted on a trunk that carries every VLAN. */
  switchportMode?: "access" | "trunk";
  accessVlan?: number;
  trunkVlans?: number[];
  nativeVlan?: number;
};
/** label is written on the edge; inferred draws it dashed. */
type NetworkLink = { a: { device: string; interface: string }; b: { device: string; interface: string }; label?: string; inferred?: boolean };

/** How a diagram says what a host nobody polls was accepted as (#238). */
export const identifiedText = (identified: Identified): string => `${identified.name} (${identified.by})`;

function speedText(mbps: number | null): string | undefined {
  if (!mbps) return undefined;
  if (mbps >= 1000 && mbps % 1000 === 0) return `${mbps / 1000}G`;
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(1)}G`;
  return `${mbps}M`;
}

function upDown(value: string): "up" | "down" | undefined {
  if (value === "up") return "up";
  if (value === "down" || value === "lowerLayerDown" || value === "notPresent") return "down";
  return undefined;
}

export function buildNetworkJson(
  data: Omit<NetworkData, "routingPeers" | "declaredLinks"> & { routingPeers?: NetworkData["routingPeers"]; declaredLinks?: NetworkData["declaredLinks"] },
  links?: DiagramLinks,
  /** Filled with each polled device's name in the JSON, by device id (#127). */
  names?: Map<number, string>,
  /** What hosts nobody polls were accepted as (#238). */
  identified?: IdentifiedHosts,
): NetworkJson {
  const full: NetworkData = { ...data, routingPeers: data.routingPeers ?? [], declaredLinks: data.declaredLinks ?? [] };
  const usedNames = new Set<string>();
  const unique = (base: string) => {
    let name = base || "device";
    let n = 2;
    while (usedNames.has(name.toLowerCase())) name = `${base}-${n++}`;
    usedNames.add(name.toLowerCase());
    return name;
  };

  const nameById = new Map<number, string>();
  // NerdGram's schema has no field for redundancy (#296), so a device's platform line says it: "FortiOS, HA active".
  const redundancy = redundancyTexts(full.redundancy);
  const devices: NetworkDevice[] = [];
  for (const row of full.devices) {
    // A cloud resource keeps its whole name: its dots are not a domain.
    const name = unique((row.cloud_resource_id ? row.sys_name : shortName(row.sys_name)) || row.management_ip || row.cloud_resource_id);
    nameById.set(row.id, name);
    names?.set(row.id, name);
    const device: NetworkDevice = { name };
    if (row.management_ip) device.managementIp = row.management_ip;
    const platform = [row.platform, redundancy.get(row.id)].filter(Boolean).join(", ");
    if (platform) device.platform = platform;
    const model = modelOf(row);
    if (model) device.model = model;
    if (row.role) device.role = row.role;
    if (row.site) device.site = row.site;
    const diagram = links?.own ? links.of(row.id) : undefined;
    if (diagram) device.diagram = diagram;
    devices.push(device);
  }

  // Ends that are not polled devices become devices too, so the diagram shows the edge of what was scanned.
  const external = new Map<string, string>();
  const edges: NetworkLink[] = [];
  const linkedInterfaces = new Map<number, Set<string>>();
  const networkOf = new Map(full.devices.map((row) => [row.id, row.network_id]));
  const linked = new Set<string>();
  for (const link of deriveLinks(full)) {
    const localName = nameById.get(link.a.deviceId);
    if (!localName) continue;
    let remoteName: string;
    if (link.b.deviceId !== null) {
      remoteName = nameById.get(link.b.deviceId)!;
      linkedInterfaces.set(link.b.deviceId, (linkedInterfaces.get(link.b.deviceId) ?? new Set()).add(canonicalInterface(link.b.interface)));
    } else {
      const end = link.b.external!;
      const accepted = end.deviceId === undefined ? identified?.at(networkOf.get(link.a.deviceId) ?? null, end.ip) : undefined;
      if (end.ip) linked.add(`${networkOf.get(link.a.deviceId)} ${end.ip}`);
      if (!external.has(end.key)) {
        const name = unique(end.label);
        external.set(end.key, name);
        const device: NetworkDevice = { name };
        // What it reported stays, and what it was accepted as comes after.
        const platform = [end.platform, accepted && identifiedText(accepted)].filter(Boolean).join(", ");
        // A person said what it is: a phone reports itself as a switch.
        const role = accepted?.role || end.role;
        if (platform) device.platform = platform;
        if (role) device.role = role;
        if (end.ip) device.managementIp = end.ip;
        // A device of another network that NerdPoll holds opens that network's diagram.
        const diagram = end.deviceId !== undefined ? links?.of(end.deviceId) : undefined;
        if (diagram) device.diagram = diagram;
        devices.push(device);
      }
      remoteName = external.get(end.key)!;
    }
    linkedInterfaces.set(link.a.deviceId, (linkedInterfaces.get(link.a.deviceId) ?? new Set()).add(canonicalInterface(link.a.interface)));
    const entry: NetworkLink = { a: { device: localName, interface: link.a.interface }, b: { device: remoteName, interface: link.b.interface } };
    if (link.label) entry.label = link.label;
    if (link.inferred) entry.inferred = true;
    edges.push(entry);
  }

  // Accepted hosts on the switch port they were learned on, by address: that is all NerdPoll knows them by.
  for (const host of identified?.placed([...new Set(full.devices.flatMap((row) => row.network_id ?? []))]) ?? []) {
    const localName = nameById.get(host.deviceId);
    if (!localName || linked.has(`${host.networkId} ${host.address}`)) continue;
    const device: NetworkDevice = { name: unique(host.address), platform: identifiedText(host.identified) };
    if (host.identified.role) device.role = host.identified.role;
    devices.push(device);
    linkedInterfaces.set(host.deviceId, (linkedInterfaces.get(host.deviceId) ?? new Set()).add(canonicalInterface(host.interface)));
    edges.push({ a: { device: localName, interface: host.interface }, b: { device: device.name, interface: "host" }, inferred: true });
  }

  // Interfaces with an address or a link. Every other port would only add noise to a diagram.
  const interfaces: NetworkInterface[] = [];
  for (const item of full.interfaces) {
    const device = nameById.get(item.device_id);
    if (!device) continue;
    const onLink = linkedInterfaces.get(item.device_id) ?? new Set();
    const addresses = addressesOf(item).filter((entry) => !isLocalOnly(entry.address));
    const ipv4 = addresses.filter((entry) => ipFamily(entry.address) === 4);
    const ipv6 = addresses.filter((entry) => ipFamily(entry.address) === 6);
    if (!item.name || (addresses.length === 0 && !onLink.has(canonicalInterface(item.name)))) continue;
    const entry: NetworkInterface = { device, name: item.name };
    if (item.alias) entry.description = item.alias;
    const speed = speedText(item.speed_mbps);
    if (speed) entry.speed = speed;
    const admin = upDown(item.admin_status);
    if (admin) entry.adminStatus = admin;
    const oper = upDown(item.oper_status);
    if (oper) entry.operStatus = oper;
    if (ipv4.length > 0) entry.ipv4 = ipv4;
    if (ipv6.length > 0) entry.ipv6 = ipv6;
    if (item.vrf) entry.vrf = item.vrf;
    const switchport = storedSwitchport(item);
    if (switchport) {
      entry.switchportMode = switchport.mode;
      if (switchport.accessVlan !== null) entry.accessVlan = switchport.accessVlan;
      if (switchport.trunkVlans !== null) entry.trunkVlans = switchport.trunkVlans;
      if (switchport.nativeVlan !== null) entry.nativeVlan = switchport.nativeVlan;
    }
    interfaces.push(entry);
  }

  const json: NetworkJson = { schemaVersion: 1, format: "network", devices, interfaces, links: edges };
  // Devices in the order they are listed (by name): where two switches name one VLAN id differently, the first one's name is sent.
  const order = new Map(full.devices.map((row, index) => [row.id, index]));
  const rows = (full.vlans ?? []).filter((row) => order.has(row.device_id)).sort((a, b) => order.get(a.device_id)! - order.get(b.device_id)! || a.vlan_id - b.vlan_id);
  const vlans = mergeVlans(rows.map((row) => ({ id: row.vlan_id, name: row.name })));
  if (vlans.length > 0) json.vlans = vlans.map(({ id, name }) => (name ? { id, name } : { id }));
  return json;
}
