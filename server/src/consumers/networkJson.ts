import type { DeviceRow, InterfaceRow, NeighborRow } from "../devices/store.js";
import { roleFromCapabilities } from "../mibs/vendors.js";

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
};

type NetworkDevice = { name: string; platform?: string; model?: string; role?: string; site?: string; managementIp?: string };
type NetworkInterface = {
  device: string;
  name: string;
  description?: string;
  speed?: string;
  adminStatus?: "up" | "down";
  operStatus?: "up" | "down";
  ipv4?: { address: string; prefix: number }[];
};
type NetworkLink = { a: { device: string; interface: string }; b: { device: string; interface: string } };

const PREFIXES: [RegExp, string][] = [
  [/^(hundredgig(abit)?e(thernet)?|hu)(?=\d)/, "hundredgige"],
  [/^(fortygig(abit)?e(thernet)?|fo)(?=\d)/, "fortygige"],
  [/^(twentyfivegig(abit)?e(thernet)?|twe)(?=\d)/, "twentyfivegige"],
  [/^(tengig(abit)?e(thernet)?|te)(?=\d)/, "tengige"],
  [/^(gigabitethernet|gige|gi)(?=\d)/, "gige"],
  [/^(fastethernet|fa)(?=\d)/, "fastethernet"],
  [/^(ethernet|eth|et)(?=\d)/, "ethernet"],
  [/^(port-channel|portchannel|po)(?=\d)/, "port-channel"],
  [/^(vlan|vl)(?=\d)/, "vlan"],
  [/^(loopback|lo)(?=\d)/, "loopback"],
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

export function buildNetworkJson(data: { devices: DeviceRow[]; interfaces: InterfaceRow[]; neighbors: NeighborRow[] }): NetworkJson {
  const usedNames = new Set<string>();
  const unique = (base: string) => {
    let name = base || "device";
    let n = 2;
    while (usedNames.has(name.toLowerCase())) name = `${base}-${n++}`;
    usedNames.add(name.toLowerCase());
    return name;
  };

  const nameById = new Map<number, string>();
  const byIp = new Map<string, number>();
  const byName = new Map<string, number>();
  const devices: NetworkDevice[] = [];
  for (const row of data.devices) {
    const name = unique(shortName(row.sys_name) || row.management_ip);
    nameById.set(row.id, name);
    byIp.set(row.management_ip, row.id);
    for (const key of [row.sys_name, row.hostname, shortName(row.sys_name)]) if (key) byName.set(key.toLowerCase(), row.id);
    const device: NetworkDevice = { name, managementIp: row.management_ip };
    if (row.platform) device.platform = row.platform;
    if (row.model) device.model = row.model;
    if (row.role) device.role = row.role;
    if (row.site) device.site = row.site;
    devices.push(device);
  }

  const interfacesByDevice = new Map<number, InterfaceRow[]>();
  for (const item of data.interfaces) {
    const list = interfacesByDevice.get(item.device_id) ?? [];
    list.push(item);
    interfacesByDevice.set(item.device_id, list);
    for (const address of JSON.parse(item.ipv4) as { address: string }[]) {
      if (!byIp.has(address.address)) byIp.set(address.address, item.device_id);
    }
  }

  /** The device's own spelling of an interface name, when it reported one that matches. */
  const ownName = (deviceId: number, name: string): string => {
    const key = canonicalInterface(name);
    const match = (interfacesByDevice.get(deviceId) ?? []).find(
      (item) => canonicalInterface(item.name) === key || canonicalInterface(item.descr) === key,
    );
    return match?.name || name;
  };

  // Neighbors that are not polled devices become devices too, so the diagram shows the edge of what was scanned.
  const external = new Map<string, string>();
  const linkKeys = new Set<string>();
  const links: NetworkLink[] = [];
  const linkedInterfaces = new Map<number, Set<string>>();
  const deviceById = new Map(data.devices.map((row) => [row.id, row]));

  for (const neighbor of data.neighbors) {
    const localName = nameById.get(neighbor.device_id);
    if (!localName || !neighbor.local_interface || !neighbor.remote_interface) continue;
    const remoteId =
      (neighbor.remote_ip ? byIp.get(neighbor.remote_ip) : undefined) ??
      byName.get(neighbor.remote_name.toLowerCase()) ??
      byName.get(shortName(neighbor.remote_name).toLowerCase());
    let remoteName: string;
    let remoteInterface = neighbor.remote_interface;
    if (remoteId !== undefined && deviceById.has(remoteId)) {
      if (remoteId === neighbor.device_id) continue;
      remoteName = nameById.get(remoteId)!;
      remoteInterface = ownName(remoteId, remoteInterface);
      linkedInterfaces.set(remoteId, (linkedInterfaces.get(remoteId) ?? new Set()).add(canonicalInterface(remoteInterface)));
    } else {
      const label = shortName(neighbor.remote_name) || neighbor.remote_ip || neighbor.remote_chassis_id;
      if (!label) continue;
      const key = label.toLowerCase();
      if (!external.has(key)) {
        const name = unique(label);
        external.set(key, name);
        const device: NetworkDevice = { name };
        if (neighbor.remote_platform) device.platform = neighbor.remote_platform.slice(0, 120);
        const role = roleFromCapabilities(neighbor.remote_capabilities);
        if (role) device.role = role;
        if (neighbor.remote_ip) device.managementIp = neighbor.remote_ip;
        devices.push(device);
      }
      remoteName = external.get(key)!;
    }
    const localInterface = ownName(neighbor.device_id, neighbor.local_interface);
    linkedInterfaces.set(neighbor.device_id, (linkedInterfaces.get(neighbor.device_id) ?? new Set()).add(canonicalInterface(localInterface)));
    const ends = [`${localName}|${canonicalInterface(localInterface)}`, `${remoteName}|${canonicalInterface(remoteInterface)}`].sort();
    const key = ends.join("~");
    if (linkKeys.has(key)) continue;
    linkKeys.add(key);
    links.push({ a: { device: localName, interface: localInterface }, b: { device: remoteName, interface: remoteInterface } });
  }

  // Interfaces with an address or a link. Every other port would only add noise to a diagram.
  const interfaces: NetworkInterface[] = [];
  for (const [deviceId, list] of interfacesByDevice) {
    const device = nameById.get(deviceId);
    if (!device) continue;
    const linked = linkedInterfaces.get(deviceId) ?? new Set();
    for (const item of list) {
      const ipv4 = (JSON.parse(item.ipv4) as { address: string; prefix: number }[]).filter((address) => !address.address.startsWith("127."));
      if (!item.name || (ipv4.length === 0 && !linked.has(canonicalInterface(item.name)))) continue;
      const entry: NetworkInterface = { device, name: item.name };
      if (item.alias) entry.description = item.alias;
      const speed = speedText(item.speed_mbps);
      if (speed) entry.speed = speed;
      const admin = upDown(item.admin_status);
      if (admin) entry.adminStatus = admin;
      const oper = upDown(item.oper_status);
      if (oper) entry.operStatus = oper;
      if (ipv4.length > 0) entry.ipv4 = ipv4;
      interfaces.push(entry);
    }
  }

  return { schemaVersion: 1, format: "network", devices, interfaces, links };
}
