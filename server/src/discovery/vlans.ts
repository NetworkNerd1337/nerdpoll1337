/**
 * VLANs: the shared shapes and helpers of the SNMP and SSH readers. A switch
 * port is an access port in one VLAN or a trunk that carries a list of VLANs,
 * with an untagged (native) VLAN. NerdGram's network JSON takes the same
 * fields (switchportMode, accessVlan, trunkVlans, nativeVlan) and draws the
 * VLAN line of a link's label from them.
 */

export type VlanSnapshot = { id: number; name: string };

/** trunkVlans null on a trunk: every VLAN (the device keeps no allowed list, or it allows 1-4094). */
export type Switchport = { mode: "access" | "trunk"; accessVlan: number | null; nativeVlan: number | null; trunkVlans: number[] | null };

/** One port's VLANs as a command prints them, before the port is matched to an interface. */
export type PortVlans = Switchport & { interface: string };

export type VlanReading = { vlans: VlanSnapshot[]; ports: PortVlans[] };

export const MAX_VLAN = 4094;

export function isVlanId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_VLAN;
}

/** VLANs 1002 to 1005 on Cisco switches: FDDI and Token Ring, kept for history, not Ethernet VLANs. */
export function isLegacyVlan(id: number, name: string): boolean {
  return id >= 1002 && id <= 1005 && /^(fddi|token-ring|fddinet|trnet)-default$/i.test(name.trim());
}

/** Sorted, unique, valid ids; a list that is every VLAN from 1 to 4094 is null (all). */
export function normalizeVlanList(ids: Iterable<number>): number[] | null {
  const sorted = [...new Set([...ids].filter(isVlanId))].sort((a, b) => a - b);
  return sorted.length === MAX_VLAN ? null : sorted;
}

/** `10,20,30,31,32,40` becomes `10,20,30-32,40`. The same text NerdGram writes. */
export function compressVlans(ids: readonly number[]): string {
  const sorted = [...new Set(ids.filter(isVlanId))].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let index = 0; index < sorted.length; ) {
    let end = index;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end]! + 1) end += 1;
    parts.push(end === index ? String(sorted[index]) : `${sorted[index]}-${sorted[end]}`);
    index = end + 1;
  }
  return parts.join(",");
}

/**
 * A VLAN list as a switch prints it: `1-4094`, `10,20,30-32`, `all`, or
 * `none`. Every VLAN (all, or 1-4094) is null; none is an empty list.
 * Returns undefined for text that is not a VLAN list.
 */
export function parseVlanList(text: string): number[] | null | undefined {
  const trimmed = text.trim();
  if (/^all$/i.test(trimmed)) return null;
  if (/^none$/i.test(trimmed) || trimmed === "") return [];
  const ids: number[] = [];
  for (const part of trimmed.split(/[,\s]+/).filter(Boolean)) {
    const range = /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(part);
    if (!range) return undefined;
    const from = Number(range[1]);
    const to = range[2] === undefined ? from : Number(range[2]);
    if (from > to) return undefined;
    for (let id = Math.max(from, 1); id <= Math.min(to, MAX_VLAN); id += 1) ids.push(id);
  }
  return normalizeVlanList(ids);
}

/**
 * The positions of the bits that are set, most significant bit of the first
 * byte first, counted from `first`. Q-BRIDGE-MIB's PortList starts at bridge
 * port 1; CISCO-VTP-MIB's VLAN bitmaps start at VLAN 0, 1024, 2048, or 3072.
 */
export function setBits(value: Buffer, first: number): number[] {
  const out: number[] = [];
  for (let byte = 0; byte < value.length; byte += 1) {
    const bits = value[byte]!;
    if (bits === 0) continue;
    for (let bit = 0; bit < 8; bit += 1) if (bits & (0x80 >> bit)) out.push(first + byte * 8 + bit);
  }
  return out;
}

/** A VLAN name as stored: trimmed, at most 64 characters. */
export function vlanNameText(name: string): string {
  return name.trim().slice(0, 64);
}

/** One list of VLANs, each id once, the first non-empty name kept. Invalid and legacy VLANs are left out. */
export function mergeVlans(lists: Iterable<VlanSnapshot>): VlanSnapshot[] {
  const byId = new Map<number, string>();
  for (const { id, name } of lists) {
    if (!isVlanId(id) || isLegacyVlan(id, name)) continue;
    const text = vlanNameText(name);
    if (!byId.has(id) || (!byId.get(id) && text)) byId.set(id, text);
  }
  return [...byId].sort((a, b) => a[0] - b[0]).map(([id, name]) => ({ id, name }));
}

/** A stored interface's switch port, or null for a routed port or one the device did not place. */
export function storedSwitchport(row: { switchport_mode?: string; access_vlan?: number | null; native_vlan?: number | null; trunk_vlans?: string | null }): Switchport | null {
  if (row.switchport_mode === "access" && isVlanId(row.access_vlan)) return { mode: "access", accessVlan: row.access_vlan, nativeVlan: null, trunkVlans: null };
  if (row.switchport_mode !== "trunk") return null;
  const list = row.trunk_vlans === null || row.trunk_vlans === undefined ? null : parseVlanList(row.trunk_vlans);
  return { mode: "trunk", accessVlan: null, nativeVlan: isVlanId(row.native_vlan) ? row.native_vlan : null, trunkVlans: list === undefined ? null : list };
}
