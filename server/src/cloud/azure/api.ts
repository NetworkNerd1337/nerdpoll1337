/**
 * The seam between NerdPoll and Azure. The collector reads Azure only through
 * this interface, so tests use a fake account and never call Azure.
 *
 * Every read is an Azure Resource Graph query that NerdPoll builds from the
 * fixed list below: the subscriptions the credential can read, and the
 * resources of the types NerdPoll maps, one subscription at a time.
 * Resource Graph is read-only, and the Reader role is all it needs.
 */

/** A service principal with a client secret. */
/**
 * Azure's clouds (#330): each is on its own, with its own sign-in and its own Resource Manager. These are the only
 * hosts the adapter talks to, and a credential's secret goes to its own cloud's sign-in alone.
 */
export const AZURE_CLOUDS = {
  public: { label: "Azure", signIn: "login.microsoftonline.com", manager: "management.azure.com" },
  usgovernment: { label: "Azure Government", signIn: "login.microsoftonline.us", manager: "management.usgovcloudapi.net" },
  china: { label: "Azure China", signIn: "login.partner.microsoftonline.cn", manager: "management.chinacloudapi.cn" },
} as const;
export type AzureCloud = keyof typeof AZURE_CLOUDS;

export type AzureCredential = { cloud: AzureCloud; tenantId: string; clientId: string; clientSecret: string };

export type AzureSubscription = { id: string; name: string; state: string };

/** One Resource Graph row, with key material already removed (see scrubKeys). */
export type AzureResource = {
  id: string;
  name: string;
  type: string;
  location: string;
  resourceGroup: string;
  subscriptionId: string;
  tags: Record<string, string>;
  sku: Record<string, unknown>;
  properties: Record<string, unknown>;
};

export interface AzureApi {
  /** The subscriptions the credential can read. Fails when it cannot sign in. */
  subscriptions(): Promise<AzureSubscription[]>;
  /** Every resource of these types in one subscription. Each type must be in AZURE_TYPES. */
  resources(subscriptionId: string, types: readonly AzureType[]): Promise<AzureResource[]>;
  close(): void;
}

export type AzureApiFactory = (credential: AzureCredential) => AzureApi;

/** The network resource types NerdPoll reads. Lowercase, as Resource Graph spells them. */
export const AZURE_NETWORK_TYPES = [
  "microsoft.network/virtualnetworks",
  "microsoft.network/networkinterfaces",
  "microsoft.network/routetables",
  "microsoft.network/natgateways",
  "microsoft.network/publicipaddresses",
  "microsoft.network/virtualnetworkgateways",
  "microsoft.network/localnetworkgateways",
  "microsoft.network/connections",
  "microsoft.network/expressroutecircuits",
  "microsoft.network/azurefirewalls",
  "microsoft.network/loadbalancers",
  "microsoft.network/applicationgateways",
  "microsoft.network/bastionhosts",
  "microsoft.network/privateendpoints",
  "microsoft.network/virtualwans",
  "microsoft.network/virtualhubs",
] as const;

/** Read only when the network includes instances. */
export const AZURE_VM_TYPE = "microsoft.compute/virtualmachines";

export const AZURE_TYPES = [...AZURE_NETWORK_TYPES, AZURE_VM_TYPE] as const;
export type AzureType = (typeof AZURE_TYPES)[number];

/** The columns every resource query returns. */
const COLUMNS = "id, name, type, location, resourceGroup, subscriptionId, tags, sku, properties";

/** The query that lists the subscriptions the credential can read. */
export const AZURE_SUBSCRIPTIONS_QUERY =
  "ResourceContainers | where type =~ 'microsoft.resources/subscriptions' | project subscriptionId, name, state = tostring(properties.state) | order by subscriptionId asc";

/**
 * The query for resources of some types. Only types from AZURE_TYPES are
 * accepted, so no other text reaches a query.
 */
export function azureResourcesQuery(types: readonly string[]): string {
  const allowed = new Set<string>(AZURE_TYPES);
  const bad = types.filter((type) => !allowed.has(type));
  if (bad.length > 0 || types.length === 0) throw new Error(`NerdPoll does not read the Azure type ${bad[0] ?? "(none)"}.`);
  return `Resources | where type in~ (${types.map((type) => `'${type}'`).join(", ")}) | project ${COLUMNS} | order by id asc`;
}

/**
 * Property names that hold key material: a VPN connection's or an
 * ExpressRoute peering's sharedKey, an ExpressRoute authorization or service
 * key, a RADIUS secret, a password. Matched anywhere in a property's name,
 * case ignored.
 */
// Key scrubbing is shared by every cloud adapter: see scrubKeys in ../build.ts.
export { scrubKeys } from "../build.js";
