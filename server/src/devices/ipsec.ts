/**
 * IPsec tunnels between devices (#334), from stored data: what each router and firewall said of its own tunnels, joined
 * where the two ends are both known. An end is found by its exact address, in any network, as hybrid links are. What a
 * device does not say is not guessed.
 */
import { isWeakEncryption, isWeakGroup, isWeakHash, keName } from "../crypto/ike.js";
import type { Database } from "../db/database.js";
import type { IpsecTunnelSnapshot } from "../discovery/ipsec.js";
import { nameSql } from "./addresses.js";
import { atSite } from "./filter.js";
import { isCloudProvider } from "./providers.js";

export type IpsecTunnelRow = {
  id: number;
  device_id: number;
  source: "snmp" | "ssh";
  name: string;
  interface: string;
  local_address: string;
  remote_address: string;
  ike_version: 0 | 1 | 2;
  ike_encryption: string;
  ike_integrity: string;
  ike_group: number | null;
  esp_encryption: string;
  esp_integrity: string;
  up: 0 | 1 | null;
};

export type TunnelState = "up" | "down" | "unknown";

/** A device at one end of a tunnel. */
export type TunnelEnd = { deviceId: number; deviceName: string; networkId: number | null; networkName: string; name: string; interface: string; address: string; state: TunnelState };

/** One tunnel, once, whether one or both of its ends are polled. */
export type DeviceTunnel = {
  id: number;
  a: TunnelEnd;
  /** The far end: a device that lists the same tunnel, or one that only holds the address. null when no single device holds it. */
  b: (TunnelEnd & { listed: boolean; cloud: boolean }) | null;
  remoteAddress: string;
  state: TunnelState;
  ikeVersion: 0 | 1 | 2;
  /** The algorithms in use, by the names crypto scans use. "" for what neither end says. */
  ike: { encryption: string; integrity: string; group: string };
  esp: { encryption: string; integrity: string };
  /** What of it is weak, in words: `IKEv1`, `IKE 3DES`, `ESP SHA1`. */
  weak: string[];
};

export type DeviceTunnelFilter = { networkId?: number; site?: string; deviceId?: number; q?: string };

const stateOf = (up: IpsecTunnelRow["up"]): TunnelState => (up === null ? "unknown" : up ? "up" : "down");

/** What is weak of what a tunnel runs with (RFC 8247, RFC 8221, RFC 9395). */
export function weakParts(tunnel: Pick<IpsecTunnelRow, "ike_version" | "ike_encryption" | "ike_integrity" | "ike_group" | "esp_encryption" | "esp_integrity">): string[] {
  return [
    tunnel.ike_version === 1 ? "IKEv1" : "",
    isWeakEncryption(tunnel.ike_encryption) ? `IKE ${tunnel.ike_encryption}` : "",
    isWeakHash(tunnel.ike_integrity) ? `IKE ${tunnel.ike_integrity}` : "",
    tunnel.ike_group !== null && isWeakGroup(tunnel.ike_group) ? `IKE ${keName(tunnel.ike_group)}` : "",
    isWeakEncryption(tunnel.esp_encryption) ? `ESP ${tunnel.esp_encryption}` : "",
    isWeakHash(tunnel.esp_integrity) ? `ESP ${tunnel.esp_integrity}` : "",
  ].filter(Boolean);
}

/** A tunnel's algorithms in one line: `IKEv2 AES-CBC-256, SHA2-256, ECP-256 (19); ESP AES-GCM-256`. "" when the device says none. */
export function suiteText(tunnel: Pick<DeviceTunnel, "ikeVersion" | "ike" | "esp">): string {
  const ike = [tunnel.ike.encryption, tunnel.ike.integrity, tunnel.ike.group].filter(Boolean).join(", ");
  const esp = [tunnel.esp.encryption, tunnel.esp.integrity].filter(Boolean).join(", ");
  const first = [tunnel.ikeVersion ? `IKEv${tunnel.ikeVersion}` : ike ? "IKE" : "", ike].filter(Boolean).join(" ");
  return [first, esp ? `ESP ${esp}` : ""].filter(Boolean).join("; ");
}

/** What a tunnel is called where its end has no name for it. */
export const tunnelName = (end: Pick<TunnelEnd, "name" | "interface" | "address">, remoteAddress: string): string => end.name || end.interface || `${end.address ? `${end.address} ` : ""}to ${remoteAddress}`;

type Holder = { id: number; name: string; network_id: number | null; network_name: string | null; site: string; polled_via: string };
const HOLDER = `d.id, ${nameSql("d")} AS name, d.network_id, n.name AS network_name, d.site, d.polled_via FROM devices d LEFT JOIN networks n ON n.id = d.network_id`;

/** Every tunnel in scope, once, by its near end's name. A tunnel is in a network, a site, or a device's list by either of its ends. */
export function deviceTunnels(db: Database, filter: DeviceTunnelFilter): DeviceTunnel[] {
  const rows = db.all<IpsecTunnelRow>("SELECT * FROM ipsec_tunnels ORDER BY device_id, id");
  if (rows.length === 0) return [];
  const devices = new Map(db.all<Holder>(`SELECT ${HOLDER} WHERE d.id IN (SELECT device_id FROM ipsec_tunnels)`).map((row) => [row.id, row]));
  const holders = new Map<string, Holder | null>();
  const holderOf = (address: string): Holder | null => {
    if (!holders.has(address)) {
      const found = db.all<Holder>(`SELECT ${HOLDER} WHERE d.management_ip = ? OR d.id IN (SELECT a.device_id FROM device_addresses a WHERE a.address = ? AND a.local = 0) LIMIT 2`, [address, address]);
      holders.set(address, found.length === 1 ? found[0]! : null);
    }
    return holders.get(address)!;
  };
  const own = new Map<number, IpsecTunnelRow[]>();
  for (const row of rows) own.set(row.device_id, [...(own.get(row.device_id) ?? []), row]);
  const done = new Set<number>();
  const out: DeviceTunnel[] = [];
  const end = (device: Holder, row: IpsecTunnelRow | null, address: string): TunnelEnd => ({
    deviceId: device.id,
    deviceName: device.name,
    networkId: device.network_id,
    networkName: device.network_name ?? "",
    name: row?.name ?? "",
    interface: row?.interface ?? "",
    address: row?.local_address || address,
    state: row ? stateOf(row.up) : "unknown",
  });
  for (const row of rows) {
    const device = devices.get(row.device_id);
    if (done.has(row.id) || !device) continue;
    done.add(row.id);
    const far = holderOf(row.remote_address);
    // The same tunnel in the other's list: its far end is this one's address, or an address this device alone holds.
    const back =
      far && far.id !== device.id
        ? (own.get(far.id) ?? []).find(
            (other) =>
              !done.has(other.id) &&
              (!other.local_address || other.local_address === row.remote_address) &&
              (row.local_address ? other.remote_address === row.local_address : holderOf(other.remote_address)?.id === device.id),
          )
        : undefined;
    if (back) done.add(back.id);
    const both = {
      ike_version: row.ike_version || (back?.ike_version ?? 0),
      ike_encryption: row.ike_encryption || (back?.ike_encryption ?? ""),
      ike_integrity: row.ike_integrity || (back?.ike_integrity ?? ""),
      ike_group: row.ike_group ?? back?.ike_group ?? null,
      esp_encryption: row.esp_encryption || (back?.esp_encryption ?? ""),
      esp_integrity: row.esp_integrity || (back?.esp_integrity ?? ""),
    };
    const states = [stateOf(row.up), ...(back ? [stateOf(back.up)] : [])];
    const tunnel: DeviceTunnel = {
      id: row.id,
      a: end(device, row, ""),
      b: far && far.id !== device.id ? { ...end(far, back ?? null, row.remote_address), listed: back !== undefined, cloud: isCloudProvider(far.polled_via) } : null,
      remoteAddress: row.remote_address,
      state: states.includes("up") ? "up" : states.includes("down") ? "down" : "unknown",
      ikeVersion: both.ike_version,
      ike: { encryption: both.ike_encryption, integrity: both.ike_integrity, group: both.ike_group === null ? "" : keName(both.ike_group) },
      esp: { encryption: both.esp_encryption, integrity: both.esp_integrity },
      weak: weakParts(both),
    };
    if (filter.networkId && device.network_id !== filter.networkId && tunnel.b?.networkId !== filter.networkId) continue;
    if (filter.site && !atSite(device.site, filter.site) && !(tunnel.b && atSite(far!.site, filter.site))) continue;
    if (filter.deviceId && device.id !== filter.deviceId && tunnel.b?.deviceId !== filter.deviceId) continue;
    if (filter.q) {
      const text = [tunnel.a, tunnel.b].flatMap((item) => (item ? [item.deviceName, item.name, item.interface, item.address, item.networkName] : [])).concat(tunnel.remoteAddress, suiteText(tunnel)).join(" ").toLowerCase();
      if (!text.includes(filter.q.toLowerCase())) continue;
    }
    out.push(tunnel);
  }
  return out.sort((x, y) => x.a.deviceName.localeCompare(y.a.deviceName, undefined, { numeric: true, sensitivity: "base" }) || x.id - y.id);
}

/** A device's own tunnels as its page shows them: this device is always the near end. */
export function tunnelsOf(db: Database, deviceId: number): DeviceTunnel[] {
  return deviceTunnels(db, { deviceId }).map((tunnel) => {
    if (tunnel.a.deviceId === deviceId || !tunnel.b) return tunnel;
    const { listed: _listed, cloud: _cloud, ...near } = tunnel.b;
    return { ...tunnel, a: near, b: { ...tunnel.a, listed: true, cloud: false }, remoteAddress: tunnel.a.address || tunnel.remoteAddress };
  });
}

/** Replace what a poll read of a device's tunnels. */
export function storeTunnels(db: Database, deviceId: number, tunnels: IpsecTunnelSnapshot[]): void {
  db.run("DELETE FROM ipsec_tunnels WHERE device_id = ?", [deviceId]);
  for (const item of tunnels) {
    db.run(
      `INSERT INTO ipsec_tunnels (device_id, source, name, interface, local_address, remote_address, ike_version, ike_encryption, ike_integrity, ike_group, esp_encryption, esp_integrity, up)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        deviceId,
        item.source,
        item.name.slice(0, 100),
        item.interface.slice(0, 100),
        item.localAddress,
        item.remoteAddress,
        item.ikeVersion,
        item.ike.encryption,
        item.ike.integrity,
        item.ike.group,
        item.esp.encryption,
        item.esp.integrity,
        item.up === null ? null : item.up ? 1 : 0,
      ],
    );
  }
}
