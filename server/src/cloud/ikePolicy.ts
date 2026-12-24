import type { CloudIkePolicy } from "./model.js";

/**
 * The cloud side of an IPsec tunnel in IKE (#136): what each provider's tunnel
 * asks for, in the names NerdPoll's IKE scan uses (see CloudIkePolicy). Read
 * only from fields the collectors already fetch, never a key. Where a tunnel
 * sets nothing, the provider's documented defaults stand in, marked as
 * defaults; docs/cloud.md lists them with the provider pages they come from.
 */

const unique = <T>(items: T[]): T[] => [...new Set(items)];

/** AWS Site-to-Site VPN: the values a tunnel allows, which are its defaults when none are set. */
export const AWS_IKE_DEFAULTS: CloudIkePolicy = {
  versions: ["IKEv2", "IKEv1"],
  encryption: ["AES-CBC-128", "AES-CBC-256", "AES-GCM-16-128", "AES-GCM-16-256"],
  integrity: ["SHA1", "SHA2-256", "SHA2-384", "SHA2-512"],
  groups: [2, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24],
  addke: [],
  source: "default",
};

/** Azure VPN Gateway, route-based, with no custom IPsec/IKE policy: its default main mode offers. */
export const AZURE_IKE_DEFAULTS: Omit<CloudIkePolicy, "versions"> = {
  encryption: ["AES-CBC-256", "AES-CBC-128", "3DES"],
  integrity: ["SHA1", "SHA2-256"],
  groups: [2],
  addke: [],
  source: "default",
};

/** Google Cloud VPN (HA and Classic): the IKEv2 ciphers it proposes when none are set. */
export const GCP_IKEV2_DEFAULTS: CloudIkePolicy = {
  versions: ["IKEv2"],
  encryption: ["AES-GCM-16-128", "AES-GCM-16-192", "AES-GCM-16-256", "AES-CBC-128", "AES-CBC-192", "AES-CBC-256", "3DES"],
  integrity: ["SHA1", "MD5", "SHA2-256", "SHA2-384", "SHA2-512"],
  groups: [14, 23, 24, 5, 15, 16, 18, 2, 22, 19, 20, 21, 31],
  addke: [],
  source: "default",
};

/** Google Cloud VPN with IKEv1: the one cipher of each role it lists. */
export const GCP_IKEV1_DEFAULTS: CloudIkePolicy = {
  versions: ["IKEv1"],
  encryption: ["AES-CBC-128"],
  integrity: ["SHA1"],
  groups: [2],
  addke: [],
  source: "default",
};

/** AWS spells its phase 1 ciphers `AES128` and `AES256-GCM-16`. */
const AWS_ENCRYPTION: Record<string, string> = {
  AES128: "AES-CBC-128",
  AES256: "AES-CBC-256",
  "AES128-GCM-16": "AES-GCM-16-128",
  "AES256-GCM-16": "AES-GCM-16-256",
};

export type AwsTunnelIke = {
  IkeVersions?: { Value?: string }[];
  Phase1EncryptionAlgorithms?: { Value?: string }[];
  Phase1IntegrityAlgorithms?: { Value?: string }[];
  Phase1DHGroupNumbers?: { Value?: number }[];
  Phase1AdditionalKeyExchanges?: { KeyExchangeMethods?: { Value?: number }[] }[];
};

/** An AWS tunnel's phase 1 settings; each list it leaves empty takes AWS's default. */
export function awsIkePolicy(tunnel: AwsTunnelIke | undefined): CloudIkePolicy {
  const values = <T>(list: { Value?: T }[] | undefined): T[] => (list ?? []).map((item) => item.Value).filter((value): value is T => value !== undefined && value !== null);
  const versions = unique(values(tunnel?.IkeVersions).map((value) => (value.toLowerCase() === "ikev1" ? "IKEv1" : value.toLowerCase() === "ikev2" ? "IKEv2" : "")).filter((value) => value !== "")) as CloudIkePolicy["versions"];
  const encryption = unique(values(tunnel?.Phase1EncryptionAlgorithms).map((value) => AWS_ENCRYPTION[value.toUpperCase()] ?? value));
  const integrity = unique(values(tunnel?.Phase1IntegrityAlgorithms).map((value) => value.toUpperCase()));
  const groups = unique(values(tunnel?.Phase1DHGroupNumbers).map(Number).filter(Number.isInteger));
  const addke = unique((tunnel?.Phase1AdditionalKeyExchanges ?? []).flatMap((round) => values(round.KeyExchangeMethods)).map(Number).filter(Number.isInteger));
  const configured = versions.length + encryption.length + integrity.length + groups.length + addke.length > 0;
  return {
    versions: versions.length ? versions : AWS_IKE_DEFAULTS.versions,
    encryption: encryption.length ? encryption : AWS_IKE_DEFAULTS.encryption,
    integrity: integrity.length ? integrity : AWS_IKE_DEFAULTS.integrity,
    groups: groups.length ? groups : AWS_IKE_DEFAULTS.groups,
    addke,
    source: configured ? "configured" : "default",
  };
}

const AZURE_ENCRYPTION: Record<string, string> = {
  GCMAES256: "AES-GCM-16-256",
  GCMAES128: "AES-GCM-16-128",
  AES256: "AES-CBC-256",
  AES192: "AES-CBC-192",
  AES128: "AES-CBC-128",
  DES3: "3DES",
  DES: "DES",
};
const AZURE_INTEGRITY: Record<string, string> = { SHA384: "SHA2-384", SHA256: "SHA2-256", SHA1: "SHA1", MD5: "MD5" };
const AZURE_GROUPS: Record<string, number> = { DHGROUP24: 24, ECP384: 20, ECP256: 19, DHGROUP14: 14, DHGROUP2048: 14, DHGROUP2: 2, DHGROUP1: 1 };

/** An Azure connection's protocol and its custom IPsec/IKE policy, or Azure's defaults when it has none. */
export function azureIkePolicy(connectionProtocol: unknown, ipsecPolicies: unknown): CloudIkePolicy {
  const protocol = typeof connectionProtocol === "string" ? connectionProtocol.toUpperCase() : "";
  const versions: CloudIkePolicy["versions"] = protocol === "IKEV1" ? ["IKEv1"] : ["IKEv2"];
  const policy = Array.isArray(ipsecPolicies) ? (ipsecPolicies[0] as Record<string, unknown> | undefined) : undefined;
  const text = (value: unknown) => (typeof value === "string" ? value.toUpperCase() : "");
  if (!policy || typeof policy !== "object" || !text(policy.ikeEncryption)) return { versions, ...AZURE_IKE_DEFAULTS };
  const encryption = AZURE_ENCRYPTION[text(policy.ikeEncryption)] ?? text(policy.ikeEncryption);
  // An integrity Azure does not list for IKE is left out, and then not matched.
  const integrity = AZURE_INTEGRITY[text(policy.ikeIntegrity)];
  const group = AZURE_GROUPS[text(policy.dhGroup)];
  return { versions, encryption: [encryption], integrity: integrity ? [integrity] : [], groups: group ? [group] : [], addke: [], source: "configured" };
}

/** A GCP tunnel's IKE version (1 or 2) and Google's documented ciphers for it. */
export function gcpIkePolicy(ikeVersion: unknown): CloudIkePolicy {
  return String(ikeVersion) === "1" ? GCP_IKEV1_DEFAULTS : GCP_IKEV2_DEFAULTS;
}
