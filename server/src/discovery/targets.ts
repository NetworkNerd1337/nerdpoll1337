import { isIP } from "node:net";
import { bigIntToIpv6, intToIpv4, ipv4ToInt, ipv6Range, ipv6ToBigInt } from "./ip.js";

export { intToIpv4, ipv4ToInt } from "./ip.js";

/**
 * Scan targets, one per line or separated by commas:
 *   192.0.2.0/24          an IPv4 CIDR block (network and broadcast addresses are skipped below /31)
 *   192.0.2.10-192.0.2.20 an inclusive range
 *   192.0.2.10-20         a range in the last octet
 *   192.0.2.7             one IPv4 address
 *   2001:db8::/120        an IPv6 block of /112 or smaller (the subnet-router address is skipped below /127)
 *   2001:db8::1           one IPv6 address
 *   core-sw.example.com   a host name, resolved when the scan runs; every address it resolves to is tried
 * A line that starts with # is a comment.
 */

export const MAX_HOSTS_PER_NETWORK = 65536;
export const SMALLEST_PREFIX = 16;
export const SMALLEST_V6_PREFIX = 112;

export type TargetSpec =
  | { kind: "v4range"; text: string; first: number; last: number }
  | { kind: "v6range"; text: string; first: bigint; last: bigint }
  | { kind: "host"; text: string; host: string };

export type ParsedTargets = { specs: TargetSpec[]; errors: string[]; hostCount: number };

const HOSTNAME = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/;

/** Whether text could be a DNS host name. */
export function isHostName(text: string): boolean {
  return HOSTNAME.test(text) && !/^[\d.]+$/.test(text);
}

function parseV6Cidr(text: string, forTargets: boolean): TargetSpec | string | null {
  const match = /^([0-9a-fA-F:.]+)\/(\d{1,3})$/.exec(text);
  if (!match || isIP(match[1]!) !== 6) return null;
  const prefix = Number(match[2]);
  const range = ipv6Range(match[1]!, prefix);
  if (!range) return `${text} is not a valid IPv6 CIDR block.`;
  if (!forTargets) return { kind: "v6range", text, ...range };
  if (prefix < SMALLEST_V6_PREFIX) return `${text} is too large. Use /${SMALLEST_V6_PREFIX} or smaller IPv6 blocks.`;
  if (range.first !== ipv6ToBigInt(match[1]!)) return `${text} is not a network address. Did you mean ${bigIntToIpv6(range.first)}/${prefix}?`;
  return { kind: "v6range", text, first: prefix >= 127 ? range.first : range.first + 1n, last: range.last };
}

function parseOne(raw: string): TargetSpec | string {
  const text = raw.trim();
  const v6 = parseV6Cidr(text, true);
  if (v6) return v6;
  const cidr = /^([\d.]+)\/(\d{1,2})$/.exec(text);
  if (cidr) {
    const base = ipv4ToInt(cidr[1]!);
    const prefix = Number(cidr[2]);
    if (base === null || prefix > 32) return `${text} is not a valid IPv4 CIDR block.`;
    if (prefix < SMALLEST_PREFIX) return `${text} is too large. Use /${SMALLEST_PREFIX} or smaller blocks.`;
    const size = 2 ** (32 - prefix);
    const network = Math.floor(base / size) * size;
    if (network !== base) return `${text} is not a network address. Did you mean ${intToIpv4(network)}/${prefix}?`;
    const first = prefix >= 31 ? network : network + 1;
    const last = prefix >= 31 ? network + size - 1 : network + size - 2;
    return { kind: "v4range", text, first, last };
  }
  const range = /^([\d.]+)\s*-\s*([\d.]+)$/.exec(text);
  if (range) {
    const first = ipv4ToInt(range[1]!);
    let last: number | null;
    if (/^\d{1,3}$/.test(range[2]!)) {
      last = first === null ? null : ipv4ToInt(`${range[1]!.split(".").slice(0, 3).join(".")}.${range[2]}`);
    } else {
      last = ipv4ToInt(range[2]!);
    }
    if (first === null || last === null) return `${text} is not a valid IPv4 range.`;
    if (last < first) return `${text} ends before it starts.`;
    return { kind: "v4range", text, first, last };
  }
  if (isIP(text) === 4) {
    const value = ipv4ToInt(text)!;
    return { kind: "v4range", text, first: value, last: value };
  }
  if (isIP(text) === 6) {
    const value = ipv6ToBigInt(text);
    if (value === null) return `${text} is not a valid IPv6 address.`;
    return { kind: "v6range", text, first: value, last: value };
  }
  // No host name has a colon, so this was meant as IPv6.
  if (text.includes(":")) return `${text} is not a valid IPv6 address or block.`;
  if (/^[\d.:/]+$/.test(text)) return `${text} is not a valid address, range, or CIDR block.`;
  if (HOSTNAME.test(text)) return { kind: "host", text, host: text.replace(/\.$/, "").toLowerCase() };
  return `${text} is not a valid address, range, CIDR block, or host name.`;
}

export function splitTargetText(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter(Boolean);
}

function specSize(spec: TargetSpec): number {
  if (spec.kind === "v4range") return spec.last - spec.first + 1;
  if (spec.kind === "v6range") return Number(spec.last - spec.first + 1n);
  return 1;
}

export function parseTargets(text: string): ParsedTargets {
  const specs: TargetSpec[] = [];
  const errors: string[] = [];
  let hostCount = 0;
  for (const item of splitTargetText(text)) {
    const parsed = parseOne(item);
    if (typeof parsed === "string") {
      errors.push(parsed);
      continue;
    }
    specs.push(parsed);
    hostCount += specSize(parsed);
  }
  if (hostCount > MAX_HOSTS_PER_NETWORK) {
    errors.push(`The targets add up to ${hostCount} addresses. One network can scan at most ${MAX_HOSTS_PER_NETWORK}.`);
  }
  return { specs, errors, hostCount };
}

/** Parse one exclusion or scope entry: like a target, but a CIDR block of any size, network and broadcast included. */
function parseListEntry(item: string): TargetSpec | string {
  const v6 = parseV6Cidr(item, false);
  if (v6) return v6;
  const cidr = /^([\d.]+)\/(\d{1,2})$/.exec(item);
  if (cidr) {
    const base = ipv4ToInt(cidr[1]!);
    const prefix = Number(cidr[2]);
    if (base === null || prefix > 32) return `${item} is not a valid IPv4 CIDR block.`;
    const size = 2 ** (32 - prefix);
    const network = Math.floor(base / size) * size;
    return { kind: "v4range", text: item, first: network, last: network + size - 1 };
  }
  return parseOne(item);
}

/** A membership test for exclusions and crawl scopes. Host names match by exact name. */
export class AddressSet {
  readonly #ranges: { first: number; last: number }[] = [];
  readonly #v6: { first: bigint; last: bigint }[] = [];
  readonly #names = new Set<string>();

  constructor(specs: TargetSpec[]) {
    for (const spec of specs) {
      if (spec.kind === "v4range") this.#ranges.push({ first: spec.first, last: spec.last });
      else if (spec.kind === "v6range") this.#v6.push({ first: spec.first, last: spec.last });
      else this.#names.add(spec.host);
    }
  }

  /** Exclusions and scopes take blocks of any size, network and broadcast addresses included. */
  static fromText(text: string): AddressSet {
    const specs: TargetSpec[] = [];
    for (const item of splitTargetText(text)) {
      const parsed = parseListEntry(item);
      if (typeof parsed !== "string") specs.push(parsed);
    }
    return new AddressSet(specs);
  }

  get empty(): boolean {
    return this.#ranges.length === 0 && this.#v6.length === 0 && this.#names.size === 0;
  }

  has(address: string): boolean {
    if (this.#names.has(address.toLowerCase().replace(/\.$/, ""))) return true;
    const v4 = ipv4ToInt(address);
    if (v4 !== null) return this.#ranges.some((range) => v4 >= range.first && v4 <= range.last);
    const v6 = ipv6ToBigInt(address);
    if (v6 !== null) return this.#v6.some((range) => v6 >= range.first && v6 <= range.last);
    return false;
  }
}

/** Private, shared, and unique-local address space: the default boundary for neighbor crawling. */
export const PRIVATE_SCOPE = "10.0.0.0/8\n172.16.0.0/12\n192.168.0.0/16\n100.64.0.0/10\nfc00::/7";

/** Every address the specs name, in order, with exclusions removed. IPv6 in canonical form; host names are returned as names. */
export function* expandTargets(specs: TargetSpec[], exclusions: AddressSet): Generator<string> {
  const seen = new Set<string>();
  const emit = function* (value: string) {
    if (seen.has(value) || exclusions.has(value)) return;
    seen.add(value);
    yield value;
  };
  for (const spec of specs) {
    if (spec.kind === "v4range") {
      for (let value = spec.first; value <= spec.last; value += 1) yield* emit(intToIpv4(value));
    } else if (spec.kind === "v6range") {
      for (let value = spec.first; value <= spec.last; value += 1n) yield* emit(bigIntToIpv6(value));
    } else {
      yield* emit(spec.host);
    }
  }
}

/** How many addresses a scan of the specs probes: each once, exclusions left out (#108). */
export function countAddresses(specs: TargetSpec[], exclusions: AddressSet): number {
  let count = 0;
  for (const address of expandTargets(specs, exclusions)) if (address) count += 1;
  return count;
}

/** Validate exclusion or scope text: same syntax, any prefix length. Returns error lines. */
export function addressListErrors(text: string): string[] {
  const errors: string[] = [];
  for (const item of splitTargetText(text)) {
    const parsed = parseListEntry(item);
    if (typeof parsed === "string") errors.push(parsed);
  }
  return errors;
}
