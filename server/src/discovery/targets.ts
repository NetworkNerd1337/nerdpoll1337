import { isIP } from "node:net";

/**
 * Scan targets, one per line or separated by commas:
 *   192.0.2.0/24          a CIDR block (network and broadcast addresses are skipped below /31)
 *   192.0.2.10-192.0.2.20 an inclusive range
 *   192.0.2.10-20         a range in the last octet
 *   192.0.2.7             one IPv4 address
 *   2001:db8::1           one IPv6 address (IPv6 blocks are too large to sweep)
 *   core-sw.example.com   a host name, resolved when the scan runs
 * A line that starts with # is a comment.
 */

export const MAX_HOSTS_PER_NETWORK = 65536;
export const SMALLEST_PREFIX = 16;

export type TargetSpec =
  | { kind: "v4range"; text: string; first: number; last: number }
  | { kind: "v6"; text: string; address: string }
  | { kind: "host"; text: string; host: string };

export type ParsedTargets = { specs: TargetSpec[]; errors: string[]; hostCount: number };

export function ipv4ToInt(address: string): number | null {
  if (isIP(address) !== 4) return null;
  const parts = address.split(".").map(Number);
  return (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0;
}

export function intToIpv4(value: number): string {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

const HOSTNAME = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/;

function parseOne(raw: string): TargetSpec | string {
  const text = raw.trim();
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
  if (isIP(text) === 6) return { kind: "v6", text, address: text.toLowerCase() };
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
    hostCount += parsed.kind === "v4range" ? parsed.last - parsed.first + 1 : 1;
  }
  if (hostCount > MAX_HOSTS_PER_NETWORK) {
    errors.push(`The targets add up to ${hostCount} addresses. One network can scan at most ${MAX_HOSTS_PER_NETWORK}.`);
  }
  return { specs, errors, hostCount };
}

/** A membership test for exclusions and crawl scopes. Host names match by exact name. */
export class AddressSet {
  readonly #ranges: { first: number; last: number }[] = [];
  readonly #exact = new Set<string>();

  constructor(specs: TargetSpec[]) {
    for (const spec of specs) {
      if (spec.kind === "v4range") this.#ranges.push({ first: spec.first, last: spec.last });
      else if (spec.kind === "v6") this.#exact.add(spec.address);
      else this.#exact.add(spec.host);
    }
  }

  /** Exclusions and scopes include network and broadcast addresses too. */
  static fromText(text: string): AddressSet {
    const specs: TargetSpec[] = [];
    for (const item of splitTargetText(text)) {
      const cidr = /^([\d.]+)\/(\d{1,2})$/.exec(item);
      if (cidr) {
        const base = ipv4ToInt(cidr[1]!);
        const prefix = Number(cidr[2]);
        if (base !== null && prefix >= 0 && prefix <= 32) {
          const size = 2 ** (32 - prefix);
          const network = Math.floor(base / size) * size;
          specs.push({ kind: "v4range", text: item, first: network, last: network + size - 1 });
        }
        continue;
      }
      const parsed = parseOne(item);
      if (typeof parsed !== "string") specs.push(parsed);
    }
    return new AddressSet(specs);
  }

  get empty(): boolean {
    return this.#ranges.length === 0 && this.#exact.size === 0;
  }

  has(address: string): boolean {
    const lower = address.toLowerCase();
    if (this.#exact.has(lower)) return true;
    const value = ipv4ToInt(address);
    if (value === null) return false;
    return this.#ranges.some((range) => value >= range.first && value <= range.last);
  }
}

/** Private and shared address space: the default boundary for neighbor crawling. */
export const PRIVATE_SCOPE = "10.0.0.0/8\n172.16.0.0/12\n192.168.0.0/16\n100.64.0.0/10";

/** Every address the specs name, in order, with exclusions removed. Host names are returned as names. */
export function* expandTargets(specs: TargetSpec[], exclusions: AddressSet): Generator<string> {
  const seen = new Set<string>();
  for (const spec of specs) {
    if (spec.kind === "v4range") {
      for (let value = spec.first; value <= spec.last; value += 1) {
        const address = intToIpv4(value);
        if (seen.has(address) || exclusions.has(address)) continue;
        seen.add(address);
        yield address;
      }
    } else {
      const value = spec.kind === "v6" ? spec.address : spec.host;
      if (seen.has(value) || exclusions.has(value)) continue;
      seen.add(value);
      yield value;
    }
  }
}

/** Validate exclusion or scope text: same syntax, any prefix length. Returns error lines. */
export function addressListErrors(text: string): string[] {
  const errors: string[] = [];
  for (const item of splitTargetText(text)) {
    const cidr = /^([\d.]+)\/(\d{1,2})$/.exec(item);
    if (cidr) {
      if (ipv4ToInt(cidr[1]!) === null || Number(cidr[2]) > 32) errors.push(`${item} is not a valid IPv4 CIDR block.`);
      continue;
    }
    const parsed = parseOne(item);
    if (typeof parsed === "string") errors.push(parsed);
  }
  return errors;
}
