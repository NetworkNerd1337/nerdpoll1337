import type { CredentialKind, NetworkKind } from "./types";

/** The controllers NerdPoll reads (#305), as the server's controllers/products.ts lists them, and what their forms say. */
export type ControllerKind = "unifi" | "meraki";

export type ControllerText = {
  name: string;
  /** What a network of it reads, in the singular and as the form's field calls it. */
  scope: string;
  scopes: string;
  /** The option in the network form's Kind. */
  option: string;
  /** What Add credential says of it. */
  detail: string;
  /** What the network form says NerdPoll reads. */
  reads: string;
  scopeHint: string;
  scopeExample: string;
  keyHint: string;
  testing: string;
};

export const CONTROLLERS: Record<ControllerKind, ControllerText> = {
  unifi: {
    name: "UniFi",
    scope: "site",
    scopes: "Sites",
    option: "UniFi console",
    detail: "An API key of a UniFi console on your network.",
    reads: "NerdPoll asks the UniFi console for its sites' gateways, switches, and access points, with their ports, addresses, and LLDP neighbors. It only reads, and signs in to none of the devices.",
    scopeHint: "Optional. One site name per line. Leave it empty to read every site of the console.",
    scopeExample: "Default\nBranch 12",
    keyHint: "From the UniFi Network application: Settings, Control Plane, Integrations.",
    testing: "NerdPoll signs in to the UniFi console now with this key, and lists the sites it can read.",
  },
  meraki: {
    name: "Meraki",
    scope: "organization",
    scopes: "Organizations and networks",
    option: "Meraki organizations",
    detail: "An API key of the Meraki dashboard.",
    reads: "NerdPoll asks the Meraki dashboard for the organization's appliances, switches, and access points, with their ports, addresses, and LLDP and CDP neighbors. It only reads, and signs in to none of the devices.",
    scopeHint: "Optional. One per line: an organization, or one of its networks as Organization / Network. Leave it empty to read every organization the key can read.",
    scopeExample: "Example Retail\nExample Labs / Store 7",
    keyHint: "From the Meraki dashboard: your profile, API access. A read-only administrator's key is enough.",
    testing: "NerdPoll signs in to the Meraki dashboard now with this key, and lists the organizations it can read.",
  },
};

export const CONTROLLER_KINDS = Object.keys(CONTROLLERS) as ControllerKind[];

export const isController = (kind: NetworkKind | CredentialKind | string | undefined): kind is ControllerKind => kind !== undefined && Object.hasOwn(CONTROLLERS, kind);

/** The Meraki dashboard's API, by region. The key is made in one region and works in it alone. */
export const MERAKI_REGIONS: { url: string; label: string }[] = [
  { url: "https://api.meraki.com", label: "Worldwide (api.meraki.com)" },
  { url: "https://api.meraki.ca", label: "Canada (api.meraki.ca)" },
  { url: "https://api.meraki.cn", label: "China (api.meraki.cn)" },
  { url: "https://api.meraki.in", label: "India (api.meraki.in)" },
  { url: "https://api.gov-meraki.com", label: "US government (api.gov-meraki.com)" },
];

/** The host in an address, for a table: unifi.example.com for https://unifi.example.com. */
export const hostIn = (url: string): string => url.replace(/^https:\/\//, "");
