/**
 * What a cloud collector hands to the store: resources as devices, their
 * subnets or attachments as interfaces, and the links the provider states
 * outright. Each provider maps its own API to these shapes; the store and the
 * consumers know nothing about the provider.
 */

export { CLOUD_PROVIDERS, CLOUD_SQL, isCloudProvider, type CloudProvider } from "../devices/providers.js";

export type CloudAddress = { address: string; prefix: number };

export type CloudInterface = {
  name: string;
  description: string;
  ipv4: CloudAddress[];
  ipv6: CloudAddress[];
  /** The routing domain the interface is in: a VPC's name. */
  vrf: string;
  operStatus: "up" | "down" | "";
};

/**
 * A link the provider states: an attachment, a peering, a tunnel. The far end
 * is another resource when remoteResourceId names one in the same scan;
 * otherwise it is drawn as an external device keyed by remoteResourceId, or
 * by remoteIp when there is no resource ID.
 */
export type CloudLink = {
  localInterface: string;
  remoteResourceId: string;
  remoteInterface: string;
  remoteName: string;
  remotePlatform: string;
  remoteRole: string;
  remoteIp: string;
  label: string;
  state: string;
  /** An IPsec tunnel's IKE settings on the cloud side (#136), never its key. Absent for every other link. */
  ike?: CloudIkePolicy;
};

/**
 * What the cloud side of an IPsec tunnel asks for in IKE (phase 1), in the
 * names NerdPoll's IKE scan uses: encryption as `AES-CBC-256`,
 * `AES-GCM-16-128`, or `3DES`; integrity (also the PRF) as `SHA1`,
 * `SHA2-256`, `SHA2-384`, `SHA2-512`, or `MD5`; groups by their IANA number.
 * source: configured, the tunnel's own settings; default, the provider's
 * documented defaults, because the tunnel sets none.
 */
export type CloudIkePolicy = {
  versions: ("IKEv2" | "IKEv1")[];
  encryption: string[];
  integrity: string[];
  groups: number[];
  /** Additional key exchanges (RFC 9370), such as ML-KEM-768 (36). */
  addke: number[];
  source: "configured" | "default";
};

/**
 * A BGP session the provider reports or configures for a cloud gateway or
 * router: a GCP Cloud Router's peer, an AWS VPN tunnel or Direct Connect
 * virtual interface, an Azure VPN connection or ExpressRoute peering. Stored as
 * a routing peer of the resource, shown on its device page, and matched to a
 * polled router's BGP peer for hybrid links.
 */
export type CloudRoutingPeer = {
  localInterface: string;
  localAddress: string;
  remoteAddress: string;
  remoteAs: number | null;
  /** The cloud side's own AS: the Amazon side ASN, the Azure gateway's or Microsoft's AS, the Cloud Router's AS. */
  localAs: number | null;
  /** The session state as the provider words it, such as "Established". */
  state: string;
  up: boolean;
};

export type CloudRoute = { table: string; destination: string; target: string; state: string };

/** What the device page shows in its Cloud card. Never a secret. */
export type CloudDetails = { facts: Record<string, string>; routes: CloudRoute[] };

export type CloudResource = {
  resourceId: string;
  name: string;
  vendor: string;
  platform: string;
  model: string;
  role: string;
  description: string;
  account: string;
  region: string;
  /** An address to show for the resource: a private address, or "" when it has none of its own. */
  managementIp: string;
  interfaces: CloudInterface[];
  links: CloudLink[];
  /** BGP sessions of a cloud router. Absent for every other resource. */
  routingPeers?: CloudRoutingPeer[];
  details: CloudDetails;
};

export function emptyDetails(): CloudDetails {
  return { facts: {}, routes: [] };
}
