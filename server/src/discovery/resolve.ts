import { lookup } from "node:dns/promises";
import { canonicalIp } from "./ip.js";

/**
 * The DNS seam. Discovery resolves target host names and the names of
 * neighbors that report no management address through a Resolver, so tests
 * answer from a table and production uses the system resolver.
 *
 * A Resolver returns every address the name has, IPv4 first, in canonical
 * form, and rejects when the name does not resolve.
 */
export type Resolver = (name: string) => Promise<string[]>;

export const systemResolver: Resolver = async (name) => {
  const entries = await lookup(name, { all: true, family: 0, order: "ipv4first" });
  return [...new Set(entries.map((entry) => canonicalIp(entry.address)))];
};

/** A resolver over a fixed table, for tests and the lab. Unknown names reject like NXDOMAIN. */
export function tableResolver(table: Record<string, string[]>): Resolver {
  return async (name) => {
    const found = table[name.toLowerCase().replace(/\.$/, "")];
    if (!found || found.length === 0) throw Object.assign(new Error(`queryA ENOTFOUND ${name}`), { code: "ENOTFOUND" });
    return found.map(canonicalIp);
  };
}
