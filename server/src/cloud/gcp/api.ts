/**
 * The read-only seam the GCP collector reads through. The real implementation
 * (sdk.ts) wraps @google-cloud/compute; tests and the lab use a fake project
 * with documentation addresses. Only list calls and Cloud Router status are
 * exposed, so a write cannot be expressed.
 */

/** A service account, as NerdPoll keeps it: the key file's email, private key, and project. */
export type GcpCredential = { clientEmail: string; privateKey: string; projectId: string };

/** The one OAuth scope NerdPoll asks for. */
export const GCP_SCOPE = "https://www.googleapis.com/auth/compute.readonly";

/**
 * What NerdPoll lists in a project, and the IAM permission each list needs.
 * `aggregated` lists cover every region of the project in one call.
 */
export const GCP_LISTS = {
  networks: { permission: "compute.networks.list", aggregated: false },
  subnetworks: { permission: "compute.subnetworks.list", aggregated: true },
  routers: { permission: "compute.routers.list", aggregated: true },
  vpnGateways: { permission: "compute.vpnGateways.list", aggregated: true },
  targetVpnGateways: { permission: "compute.targetVpnGateways.list", aggregated: true },
  vpnTunnels: { permission: "compute.vpnTunnels.list", aggregated: true },
  externalVpnGateways: { permission: "compute.externalVpnGateways.list", aggregated: false },
  interconnectAttachments: { permission: "compute.interconnectAttachments.list", aggregated: true },
  forwardingRules: { permission: "compute.forwardingRules.list", aggregated: true },
  instances: { permission: "compute.instances.list", aggregated: true },
} as const;

export type GcpList = keyof typeof GCP_LISTS;

/** The lists a network reads without Include instances. */
export const GCP_NETWORK_LISTS = (Object.keys(GCP_LISTS) as GcpList[]).filter((list) => list !== "instances");

/** routers.getRouterStatus, for each Cloud Router's BGP sessions, needs this permission. */
export const GCP_ROUTER_STATUS_PERMISSION = "compute.routers.get";

/** Every permission NerdPoll uses. docs/cloud.md's custom role must list exactly these: gcp.test.ts checks it. */
export const GCP_PERMISSIONS = [...new Set([...Object.values(GCP_LISTS).map((item) => item.permission), GCP_ROUTER_STATUS_PERMISSION])].sort();

/**
 * One Compute Engine resource as plain JSON, as the REST API spells it, with
 * key material already removed (scrubKeys). An aggregated list's items carry
 * their own `region` or `zone` link.
 */
export type GcpItem = Record<string, unknown>;

export interface GcpApi {
  /** Exchange the service account's signed JWT for an access token. Fails when it cannot sign in. */
  signIn(): Promise<void>;
  /** Every item of one list in a project, all pages and, for an aggregated list, all regions. */
  list(project: string, list: GcpList): Promise<GcpItem[]>;
  /** A Cloud Router's status: its BGP sessions. */
  routerStatus(project: string, region: string, router: string): Promise<GcpItem>;
  close(): void;
}

export type GcpApiFactory = (credential: GcpCredential) => GcpApi;
