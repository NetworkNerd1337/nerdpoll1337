import { isIP } from "node:net";

/**
 * IPv4 and IPv6 address arithmetic for targets, scopes, and subnet matching.
 * IPv6 addresses are handled as 128-bit BigInts and printed in the RFC 5952
 * canonical form, so 2001:DB8:0::1 and 2001:db8::1 compare equal.
 */

export function ipv4ToInt(address: string): number | null {
  if (isIP(address) !== 4) return null;
  const parts = address.split(".").map(Number);
  return (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0;
}

export function intToIpv4(value: number): string {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

const V6_MAX = (1n << 128n) - 1n;

/** An IPv6 address as a BigInt, or null when the text is not one. Zone IDs (%eth0) are refused. */
export function ipv6ToBigInt(address: string): bigint | null {
  if (isIP(address) !== 6) return null;
  let text = address.toLowerCase();
  // An embedded IPv4 tail, as in ::ffff:192.0.2.1, becomes two hextets.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) {
    const value = ipv4ToInt(v4[1]!);
    if (value === null) return null;
    text = `${text.slice(0, -v4[1]!.length)}${(value >>> 16).toString(16)}:${(value & 0xffff).toString(16)}`;
  }
  const [head = "", tail] = text.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const missing = 8 - left.length - right.length;
  if (tail === undefined && missing !== 0) return null;
  const groups = [...left, ...Array<string>(tail === undefined ? 0 : missing).fill("0"), ...right];
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const group of groups) value = (value << 16n) | BigInt(Number.parseInt(group || "0", 16));
  return value;
}

/** The RFC 5952 text of a 128-bit value: lower case, longest run of zero hextets (two or more) as ::. */
export function bigIntToIpv6(value: bigint): string {
  const groups: number[] = [];
  for (let shift = 112n; shift >= 0n; shift -= 16n) groups.push(Number((value >> shift) & 0xffffn));
  let bestStart = -1;
  let bestLength = 0;
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j += 1;
    if (j - i > bestLength && j - i >= 2) {
      bestStart = i;
      bestLength = j - i;
    }
    i = j;
  }
  const hex = groups.map((group) => group.toString(16));
  if (bestStart < 0) return hex.join(":");
  return `${hex.slice(0, bestStart).join(":")}::${hex.slice(bestStart + bestLength).join(":")}`;
}

/** The canonical text of any address: IPv6 in RFC 5952 form, IPv4 unchanged, anything else as given. */
export function canonicalIp(address: string): string {
  const v6 = ipv6ToBigInt(address);
  return v6 === null ? address : bigIntToIpv6(v6);
}

export function ipFamily(address: string): 4 | 6 | 0 {
  return isIP(address) as 4 | 6 | 0;
}

/** A 16-byte buffer as IPv6 text. */
export function bytesToIpv6(bytes: ArrayLike<number>): string {
  let value = 0n;
  for (let i = 0; i < 16; i += 1) value = (value << 8n) | BigInt(bytes[i] ?? 0);
  return bigIntToIpv6(value);
}

/** A subnet key such as 192.0.2.0/30 or 2001:db8::/64 for an address and prefix length, or "" when either is invalid. */
export function subnetOf(address: string, prefix: number): string {
  const v4 = ipv4ToInt(address);
  if (v4 !== null) {
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return "";
    const size = 2 ** (32 - prefix);
    return `${intToIpv4(Math.floor(v4 / size) * size)}/${prefix}`;
  }
  const v6 = ipv6ToBigInt(address);
  if (v6 === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 128) return "";
  const mask = prefix === 0 ? 0n : (V6_MAX << BigInt(128 - prefix)) & V6_MAX;
  return `${bigIntToIpv6(v6 & mask)}/${prefix}`;
}

/** Whether address lies inside network/prefix. Families must match. */
export function inSubnet(address: string, network: string, prefix: number): boolean {
  const key = subnetOf(network, prefix);
  return key !== "" && subnetOf(address, prefix) === key;
}

/** An IPv6 range as [first, last] for network/prefix, or null. */
export function ipv6Range(network: string, prefix: number): { first: bigint; last: bigint } | null {
  const value = ipv6ToBigInt(network);
  if (value === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 128) return null;
  const host = (1n << BigInt(128 - prefix)) - 1n;
  const first = value & (V6_MAX ^ host);
  return { first, last: first | host };
}

/** Link-local, loopback, and unspecified addresses never identify a device across the network. */
export function isLocalOnly(address: string): boolean {
  const v4 = ipv4ToInt(address);
  if (v4 !== null) return v4 >>> 24 === 127 || v4 >>> 16 === 0xa9fe || v4 === 0;
  const v6 = ipv6ToBigInt(address);
  if (v6 === null) return false;
  return v6 === 0n || v6 === 1n || v6 >> 118n === 0x3fan;
}

/** A MAC address in any common notation (0200.0000.0001, 02-00-00-00-00-01, 0200-0000-0001) as 02:00:00:00:00:01, or "". */
export function normalizeMac(text: string): string {
  const hex = text.trim().toLowerCase().replace(/[.:-]/g, "");
  if (!/^[0-9a-f]{12}$/.test(hex)) return "";
  return hex.match(/../g)!.join(":");
}
