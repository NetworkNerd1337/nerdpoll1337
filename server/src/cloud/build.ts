import { intToIpv4, ipFamily, ipv4ToInt } from "../discovery/ip.js";
import type { CloudAddress, CloudInterface, CloudLink, CloudResource } from "./model.js";

/** Small builders every cloud collector uses to fill the neutral model. */

/**
 * Property names that hold key material in a provider's answer: an Azure
 * connection's sharedKey, ExpressRoute authorization and service keys, a VM's
 * adminPassword, a GCP VPN tunnel's sharedSecret and sharedSecretHash, a
 * Partner Interconnect pairingKey.
 */
const KEY_NAMES = /sharedkey|secret|password|privatekey|authkey|authenticationkey|authorizationkey|servicekey|pairingkey|^psk$/i;

/** A copy of a value without any property whose name holds key material, at any depth. */
export function scrubKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => scrubKeys(item)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (KEY_NAMES.test(key)) continue;
      out[key] = scrubKeys(item);
    }
    return out as T;
  }
  return value;
}

export function parseCidr(cidr: string | undefined): { network: string; prefix: number } | null {
  if (!cidr) return null;
  const [network = "", prefixText = ""] = cidr.split("/");
  const prefix = Number(prefixText);
  if (!ipFamily(network) || !Number.isInteger(prefix)) return null;
  return { network, prefix };
}

/** The address n above an IPv4 network address, with the network's prefix: n = 1 is the cloud router's address in a subnet. */
export function addressInSubnet(cidr: string | undefined, n: number): CloudAddress | null {
  const parsed = parseCidr(cidr);
  if (!parsed || ipFamily(parsed.network) !== 4) return null;
  const base = ipv4ToInt(parsed.network);
  if (base === null || parsed.prefix > 30) return null;
  return { address: intToIpv4(base + n), prefix: parsed.prefix };
}

/** The cloud router's address in an IPv4 subnet: the network address + 1. */
export function routerAddress(cidr: string | undefined): CloudAddress | null {
  return addressInSubnet(cidr, 1);
}

/** A BGP AS number from a provider's answer (a number or a string), or null when there is none. */
export function asNumber(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  return Number.isInteger(n) && n > 0 && n <= 4294967295 ? n : null;
}

/** An address without its prefix: "169.254.10.1/30" is 169.254.10.1. */
export function hostOf(cidr: string | undefined): string {
  const address = (cidr ?? "").split("/")[0]?.trim() ?? "";
  return ipFamily(address) ? address : "";
}

export function upDown(available: boolean): "up" | "down" {
  return available ? "up" : "down";
}

export function iface(name: string, fields: Partial<CloudInterface> = {}): CloudInterface {
  return { name, description: "", ipv4: [], ipv6: [], vrf: "", operStatus: "", ...fields };
}

export function link(fields: Partial<CloudLink> & Pick<CloudLink, "localInterface" | "remoteInterface">): CloudLink {
  return { remoteResourceId: "", remoteName: "", remotePlatform: "", remoteRole: "", remoteIp: "", label: "", state: "", ...fields };
}

export function ensureInterface(resource: CloudResource, name: string, description: string): void {
  if (!name || resource.interfaces.some((port) => port.name === name)) return;
  resource.interfaces.push(iface(name, { description }));
}

/** Give every linked end an interface, so the device page and the diagram list it. */
export function ensureLinkedInterfaces(resources: Map<string, CloudResource>): void {
  for (const resource of resources.values()) {
    for (const entry of resource.links) {
      ensureInterface(resource, entry.localInterface, entry.label || entry.remoteName || entry.remoteResourceId);
      const remote = resources.get(entry.remoteResourceId);
      if (remote) ensureInterface(remote, entry.remoteInterface, entry.label || resource.name);
    }
  }
}
