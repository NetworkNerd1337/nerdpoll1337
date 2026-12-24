import type { Database } from "../db/database.js";
import type { CloudIkePolicy } from "../cloud/model.js";
import { isPostQuantumKe, isWeakEncryption, isWeakGroup, isWeakHash, keId, keName, type IkeFound } from "./ike.js";
import type { CryptoStore, PublicCryptoEndpoint } from "./store.js";
import { addressesOf } from "../devices/links.js";
import type { InterfaceRow } from "../devices/store.js";

/**
 * VPNs checked from both ends (#136). A cloud reader stores what the cloud
 * side of each IPsec tunnel asks for in IKE (CloudIkePolicy, on the tunnel's
 * declared link); a crypto scan with UDP on stores what the on-premises
 * gateway takes. This joins the two, from stored data only: a tunnel's peer
 * address (the customer gateway, the local network gateway, the peer IP) is
 * matched to a crypto endpoint with that exact address on UDP 500 or 4500, in
 * any network, the same rule hybrid links use. Nothing here sends a packet.
 */

export type VpnVersion = "IKEv2" | "IKEv1";

/** What one side takes in one IKE version, in the names CloudIkePolicy uses. */
export type IkeSide = { encryption: string[]; integrity: string[]; groups: number[] };

/** What the gateway takes, by version, and whether those lists are whole. */
export type GatewayOffer = { versions: VpnVersion[]; byVersion: Partial<Record<VpnVersion, IkeSide>>; complete: boolean; postQuantum: boolean };

export type VpnStatus = "matched" | "not_scanned" | "silent";

/** One finding about a tunnel: the rule (see FINDING_RULES) and what was seen. */
export type VpnFinding = { rule: string; detail: string };

export type CloudTunnel = {
  /** The cloud gateway, and the tunnel's name on it. */
  device: { id: number; name: string; provider: string };
  networkId: number;
  networkName: string;
  interface: string;
  /** The peer's public address: the customer gateway's. */
  peerAddress: string;
  peerName: string;
  state: string;
  policy: CloudIkePolicy;
  /** not_scanned: no crypto endpoint has the address on UDP 500 or 4500; silent: one does, and IKE did not answer. */
  status: VpnStatus;
  gateway: {
    endpointId: number;
    address: string;
    port: number;
    networkId: number;
    networkName: string;
    versions: VpnVersion[];
    /** NerdPoll asked about each transform: the lists are whole. */
    complete: boolean;
    lastSeenAt: string;
  } | null;
  /** The polled device with the peer's address, in any network: the far end of the tunnel. */
  peerDevice: { id: number; name: string } | null;
  /** The best version both take, and what both take in it; null when they share nothing. */
  common: ({ version: VpnVersion } & IkeSide) | null;
  postQuantum: { cloud: boolean; gateway: boolean };
  findings: VpnFinding[];
};

/** IKEv2 integrity and PRF names, and IKEv1 hashes, as one name each: HMAC-SHA2-256-128 and HMAC-SHA2-256 are both SHA2-256. */
export function integrityName(name: string): string {
  const match = /(MD5|SHA1|SHA2-(?:256|384|512))/.exec(name.toUpperCase());
  return match ? match[1]! : "";
}

const unique = <T>(items: T[]): T[] => [...new Set(items)];

/** What a gateway's stored IKE inventory says it takes, by version. */
export function gatewayOffer(ike: IkeFound): GatewayOffer {
  const byVersion: GatewayOffer["byVersion"] = {};
  if (ike.versions.includes("IKEv2")) {
    const chosen = ike.chosen;
    byVersion.IKEv2 = {
      encryption: unique([...ike.accepted.encr, ...(chosen ? [chosen.encr] : [])].filter(Boolean)),
      integrity: unique([...ike.accepted.prf, ...ike.accepted.integ, ...(chosen ? [chosen.prf, chosen.integ] : [])].map(integrityName).filter(Boolean)),
      groups: unique([...ike.accepted.ke, ...(chosen ? [chosen.ke] : [])].map((name) => keId(name)).filter((id): id is number => id !== null)),
    };
  }
  if (ike.versions.includes("IKEv1")) {
    const taken = [ike.v1?.chosen, ike.v1?.weak].filter((item) => !!item);
    byVersion.IKEv1 = {
      encryption: unique(taken.map((item) => item.encr)),
      integrity: unique(taken.map((item) => integrityName(item.hash)).filter(Boolean)),
      groups: unique(taken.map((item) => keId(item.group)).filter((id): id is number => id !== null)),
    };
  }
  // IKEv1 is asked with a strong-first offer and a weak-only one: its answers bound what it takes. IKEv2's lists are whole only when each transform was asked about.
  const complete = !ike.versions.includes("IKEv2") || (ike.enumerated && !ike.incomplete);
  return { versions: ike.versions.filter((version) => !!byVersion[version]), byVersion, complete, postQuantum: ike.postQuantum };
}

function intersect<T>(a: T[], b: T[]): T[] {
  return a.filter((item) => b.includes(item));
}

function weakNames(side: IkeSide): string[] {
  return [...side.encryption.filter(isWeakEncryption), ...side.integrity.filter(isWeakHash), ...side.groups.filter(isWeakGroup).map(keName)];
}

/** The rules of a matched tunnel: what the cloud asks for against what the gateway takes. */
export function compareTunnel(policy: CloudIkePolicy, offer: GatewayOffer): { common: CloudTunnel["common"]; findings: VpnFinding[] } {
  const findings: VpnFinding[] = [];
  const cloudPq = policy.groups.some(isPostQuantumKe) || policy.addke.some(isPostQuantumKe);
  const versions = intersect<VpnVersion>(["IKEv2", "IKEv1"], intersect(policy.versions, offer.versions));
  if (versions.length === 0) {
    findings.push({ rule: "vpn-version-mismatch", detail: `the cloud allows ${policy.versions.join(" and ")}; the gateway answered ${offer.versions.join(" and ") || "no IKE"}` });
  }
  const cloud: IkeSide = { encryption: policy.encryption, integrity: policy.integrity, groups: policy.groups };
  let common: CloudTunnel["common"] = null;
  const weak: string[] = [];
  const shared: VpnVersion[] = [];
  for (const version of versions) {
    const side = offer.byVersion[version]!;
    const both: IkeSide = {
      encryption: intersect(cloud.encryption, side.encryption),
      // A cloud side that names no integrity (an AEAD-only policy) takes whatever PRF the gateway does.
      integrity: cloud.integrity.length ? intersect(cloud.integrity, side.integrity) : side.integrity,
      groups: intersect(cloud.groups, side.groups),
    };
    const usable = both.encryption.length > 0 && both.groups.length > 0 && (both.integrity.length > 0 || side.integrity.length === 0);
    if (!usable) continue;
    shared.push(version);
    common ??= { version, ...both };
    weak.push(...weakNames(both).map((name) => `${version} ${name}`));
  }
  if (versions.length > 0 && shared.length === 0 && offer.complete) {
    const side = offer.byVersion[versions[0]!]!;
    const missing = [
      intersect(cloud.encryption, side.encryption).length === 0 ? `encryption (cloud ${cloud.encryption.join(", ")}; gateway ${side.encryption.join(", ") || "none read"})` : "",
      intersect(cloud.groups, side.groups).length === 0 ? `group (cloud ${cloud.groups.join(", ")}; gateway ${side.groups.join(", ") || "none read"})` : "",
      cloud.integrity.length && intersect(cloud.integrity, side.integrity).length === 0 ? `integrity (cloud ${cloud.integrity.join(", ")}; gateway ${side.integrity.join(", ") || "none read"})` : "",
    ].filter(Boolean);
    findings.push({ rule: "vpn-no-common", detail: `${versions[0]}: no common ${missing.join("; no common ")}` });
  }
  if (shared.includes("IKEv1")) weak.unshift(shared.includes("IKEv2") ? "IKEv1 (both also take IKEv2)" : "IKEv1");
  if (weak.length > 0) findings.push({ rule: "vpn-weak-common", detail: weak.join(", ") });
  // What the gateway also takes that is weak and the cloud never asks for: a downgrade other peers can use.
  const extra: string[] = [];
  for (const version of offer.versions) {
    const side = offer.byVersion[version]!;
    if (!policy.versions.includes(version)) {
      if (version === "IKEv1") extra.push("IKEv1");
      continue;
    }
    extra.push(
      ...weakNames({
        encryption: side.encryption.filter((name) => !cloud.encryption.includes(name)),
        integrity: side.integrity.filter((name) => !cloud.integrity.includes(name)),
        groups: side.groups.filter((id) => !cloud.groups.includes(id)),
      }).map((name) => `${version} ${name}`),
    );
  }
  if (extra.length > 0) findings.push({ rule: "vpn-gateway-weaker", detail: `the gateway also takes ${extra.join(", ")}; the cloud asks for none of them` });
  if (!(cloudPq && offer.postQuantum)) {
    findings.push({ rule: "vpn-no-pq", detail: cloudPq ? "the cloud offers ML-KEM; the gateway does not" : offer.postQuantum ? "the gateway takes ML-KEM; the cloud side does not offer it" : "neither side offers ML-KEM" });
  }
  return { common, findings };
}

type LinkRow = {
  device_id: number;
  device_name: string;
  provider: string;
  network_id: number;
  network_name: string;
  local_interface: string;
  remote_ip: string;
  remote_name: string;
  state: string;
  ike: string;
};

export type TunnelFilter = { networkId?: number; deviceId?: number; q?: string };

function parsePolicy(text: string): CloudIkePolicy | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as CloudIkePolicy;
    return Array.isArray(value.versions) && Array.isArray(value.encryption) ? value : null;
  } catch {
    return null;
  }
}

/**
 * The polled device that holds an address, on one of its interfaces or as its
 * management address, as hybrid links find it: by the exact address, and none
 * when two devices hold it, never a guess.
 */
function polledDeviceAt(db: Database, address: string): { id: number; name: string } | null {
  const found = new Map<number, string>();
  for (const row of db.all<{ id: number; sys_name: string }>("SELECT id, sys_name FROM devices WHERE management_ip = ? AND polled_via NOT IN ('aws', 'azure', 'gcp')", [address])) {
    found.set(row.id, row.sys_name);
  }
  // A cheap LIKE narrows the rows; addressesOf then checks the address exactly.
  const pattern = `%"${address.replace(/[%_\\]/g, (char) => `\\${char}`)}"%`;
  const rows = db.all<InterfaceRow & { sys_name: string }>(
    `SELECT i.*, d.sys_name FROM interfaces i JOIN devices d ON d.id = i.device_id
      WHERE d.polled_via NOT IN ('aws', 'azure', 'gcp') AND (i.ipv4 LIKE ? ESCAPE '\\' OR i.ipv6 LIKE ? ESCAPE '\\')`,
    [pattern, pattern],
  );
  for (const row of rows) if (addressesOf(row).some((entry) => entry.address === address)) found.set(row.device_id, row.sys_name);
  const [only, ...more] = [...found];
  return only && more.length === 0 ? { id: only[0], name: only[1] } : null;
}

/** The best UDP IKE endpoint at an address: one that answered, port 500 before 4500, the most recently seen. */
function bestEndpoint(endpoints: PublicCryptoEndpoint[]): PublicCryptoEndpoint | null {
  const rank = (endpoint: PublicCryptoEndpoint) => (endpoint.ike && endpoint.ike.versions.length > 0 ? 0 : 2) + (endpoint.port === 500 ? 0 : 1);
  return endpoints.toSorted((a, b) => rank(a) - rank(b) || b.lastSeenAt.localeCompare(a.lastSeenAt))[0] ?? null;
}

/**
 * Every cloud IPsec tunnel with its stored IKE settings, matched to the
 * gateway's crypto endpoint. A network filter takes tunnels of that cloud
 * network and tunnels whose gateway endpoint is in it; a device filter, the
 * cloud gateway or the polled device at the peer's address.
 */
export function cloudTunnels(db: Database, store: CryptoStore, filter: TunnelFilter): CloudTunnel[] {
  const rows = db.all<LinkRow>(
    `SELECT l.device_id, d.sys_name AS device_name, d.polled_via AS provider, d.network_id, n.name AS network_name,
            l.local_interface, l.remote_ip, l.remote_name, l.state, l.ike
       FROM declared_links l JOIN devices d ON d.id = l.device_id JOIN networks n ON n.id = d.network_id
      WHERE l.label = 'IPsec tunnel' AND l.ike <> '' AND l.remote_ip <> ''
      ORDER BY d.sys_name, l.local_interface`,
  );
  const endpointsAt = new Map<string, PublicCryptoEndpoint[]>();
  const peers = new Map<string, { id: number; name: string } | null>();
  const out: CloudTunnel[] = [];
  for (const row of rows) {
    const policy = parsePolicy(row.ike);
    if (!policy) continue;
    const address = row.remote_ip;
    if (!endpointsAt.has(address)) {
      endpointsAt.set(address, store.endpoints({ address, transport: "udp", ike: true }, 0, 100).items.filter((item) => item.address === address && (item.port === 500 || item.port === 4500)));
    }
    if (!peers.has(address)) peers.set(address, polledDeviceAt(db, address));
    const endpoint = bestEndpoint(endpointsAt.get(address) ?? []);
    const peerDevice = endpoint?.device ?? peers.get(address) ?? null;
    const cloudPq = policy.groups.some(isPostQuantumKe) || policy.addke.some(isPostQuantumKe);
    const tunnel: CloudTunnel = {
      device: { id: row.device_id, name: row.device_name, provider: row.provider },
      networkId: row.network_id,
      networkName: row.network_name,
      interface: row.local_interface,
      peerAddress: address,
      peerName: row.remote_name,
      state: row.state,
      policy,
      status: !endpoint ? "not_scanned" : endpoint.ike && endpoint.ike.versions.length > 0 ? "matched" : "silent",
      gateway: endpoint
        ? {
            endpointId: endpoint.id,
            address: endpoint.address,
            port: endpoint.port,
            networkId: endpoint.networkId,
            networkName: endpoint.networkName,
            versions: endpoint.ike?.versions ?? [],
            complete: endpoint.ike ? gatewayOffer(endpoint.ike).complete : false,
            lastSeenAt: endpoint.lastSeenAt,
          }
        : null,
      peerDevice,
      common: null,
      postQuantum: { cloud: cloudPq, gateway: !!endpoint?.ike?.postQuantum },
      findings: [],
    };
    if (tunnel.status === "matched") {
      const compared = compareTunnel(policy, gatewayOffer(endpoint!.ike!));
      tunnel.common = compared.common;
      tunnel.findings = compared.findings;
    }
    if (filter.networkId && tunnel.networkId !== filter.networkId && tunnel.gateway?.networkId !== filter.networkId) continue;
    if (filter.deviceId && tunnel.device.id !== filter.deviceId && tunnel.peerDevice?.id !== filter.deviceId) continue;
    if (filter.q) {
      const q = filter.q.toLowerCase();
      const text = [tunnel.device.name, tunnel.interface, tunnel.peerAddress, tunnel.peerName, tunnel.peerDevice?.name ?? "", tunnel.networkName].join(" ").toLowerCase();
      if (!text.includes(q)) continue;
    }
    out.push(tunnel);
  }
  return out;
}
