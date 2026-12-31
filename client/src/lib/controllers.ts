import type { CredentialKind, NetworkKind } from "./types";

/** The controllers NerdPoll reads (#305), as the server's controllers/products.ts lists them, and what their forms say. */
export type ControllerKind = "unifi" | "meraki" | "mist" | "aruba_central" | "catalyst_center" | "vcenter" | "proxmox";

export type ControllerText = {
  name: string;
  /** What a network of it reads, in the singular and as the form's field calls it. */
  scope: "site" | "organization" | "datacenter" | "node";
  scopes: string;
  /** Where the controller says a device is, as the device's page and the network's form call it. */
  place: string;
  /** What the device's page says under Read by. */
  readBy: string;
  /** The option in the network form's Kind. */
  option: string;
  /** What Add credential says of it. */
  detail: string;
  /** What the network form says NerdPoll reads. */
  reads: string;
  scopeHint: string;
  scopeExample: string;
  /** What the credential signs in with: the secret, and a name where the product wants one. */
  secret: { label: string; hint: string };
  username?: { label: string; hint: string; short: string; maxLength: number; placeholder?: string };
  /** Its address: one of the maker's own by region, or the address of the user's own server and how its certificate is checked. */
  region?: string;
  address?: { label: string; hint: string; placeholder: string; certificateHint: string; tlsNameHint: string; tlsNamePlaceholder: string };
  testing: string;
  /** Its devices are the hosts of virtual machines (#308): it knows of no hosts on switch ports. */
  hosts?: true;
};

export const CONTROLLERS: Record<ControllerKind, ControllerText> = {
  unifi: {
    name: "UniFi",
    scope: "site",
    scopes: "Sites",
    place: "UniFi site",
    readBy: "UniFi controller",
    option: "UniFi console",
    detail: "An API key of a UniFi console on your network.",
    reads: "NerdPoll asks the UniFi console for its sites' gateways, switches, and access points, with their ports, addresses, and LLDP neighbors. It only reads, and signs in to none of the devices.",
    scopeHint: "Optional. One site name per line. Leave it empty to read every site of the console.",
    scopeExample: "Default\nBranch 12",
    secret: { label: "API key", hint: "From the UniFi Network application: Settings, Control Plane, Integrations." },
    address: {
      label: "Console address",
      hint: "The UniFi console's or self-hosted server's own address, such as https://192.0.2.1, with its port when it is not 443.",
      placeholder: "https://unifi.example.com",
      certificateHint: "The PEM certificate the console shows, or that of the CA that signed it. A console makes its own until you give it one, and NerdPoll does not send the key before it has checked the certificate. Empty checks it against the system's trusted roots.",
      tlsNameHint: "Optional. The name in the certificate, when it is not the address above. A console's own certificate usually says unifi.local.",
      tlsNamePlaceholder: "unifi.local",
    },
    testing: "NerdPoll signs in to the UniFi console now with this key, and lists the sites it can read.",
  },
  meraki: {
    name: "Meraki",
    scope: "organization",
    scopes: "Organizations and networks",
    place: "Meraki network",
    readBy: "Meraki dashboard",
    option: "Meraki organizations",
    detail: "An API key of the Meraki dashboard.",
    reads: "NerdPoll asks the Meraki dashboard for the organization's appliances, switches, and access points, with their ports, addresses, and LLDP and CDP neighbors. It only reads, and signs in to none of the devices.",
    scopeHint: "Optional. One per line: an organization, or one of its networks as Organization / Network. Leave it empty to read every organization the key can read.",
    scopeExample: "Example Retail\nExample Labs / Store 7",
    secret: { label: "API key", hint: "From the Meraki dashboard: your profile, API access. A read-only administrator's key is enough." },
    region: "Where the dashboard account is. NerdPoll sends the key to this address only.",
    testing: "NerdPoll signs in to the Meraki dashboard now with this key, and lists the organizations it can read.",
  },
  mist: {
    name: "Juniper Mist",
    scope: "organization",
    scopes: "Organizations and sites",
    place: "Mist site",
    readBy: "Juniper Mist",
    option: "Juniper Mist organizations",
    detail: "An API token of a Juniper Mist organization.",
    reads: "NerdPoll asks Juniper Mist for the organization's access points, switches, and gateways, with their ports, addresses, and LLDP neighbors. It only reads, and signs in to none of the devices.",
    scopeHint: "Optional. One per line: an organization, or one of its sites as Organization / Site. Leave it empty to read every organization the token can read.",
    scopeExample: "Example Campus\nExample Labs / Depot",
    secret: { label: "API token", hint: "From the Mist portal: Organization, Admin, Settings, API Token. The access level Observer is enough." },
    region: "The cloud your Mist portal is on: the portal's own address says which. NerdPoll sends the token to this address only.",
    testing: "NerdPoll signs in to Juniper Mist now with this token, and lists the organizations it can read.",
  },
  aruba_central: {
    name: "Aruba Central",
    scope: "site",
    scopes: "Sites",
    place: "Aruba Central site",
    readBy: "Aruba Central",
    option: "Aruba Central account",
    detail: "The client ID and secret of an API client for Aruba Central.",
    reads: "NerdPoll asks Aruba Central for the account's switches, gateways, and access points, with their ports, VLANs, addresses, and neighbors. It only reads, and signs in to none of the devices.",
    scopeHint: "Optional. One site name per line. Leave it empty to read every site, and the devices that are in none.",
    scopeExample: "Plant 1\nPlant 2",
    username: { label: "Client ID", hint: "From HPE GreenLake: a personal API client for Aruba Central, made by a user who can only view.", short: "Client", maxLength: 200, placeholder: "00000000-0000-0000-0000-000000000000" },
    secret: { label: "Client secret", hint: "HPE GreenLake shows it once, when the client is made." },
    region: "The region your Aruba Central account is in. NerdPoll sends the client ID and secret to HPE's sign-in only, and reads from this address.",
    testing: "NerdPoll signs in to Aruba Central now with this client, and lists the sites it can read.",
  },
  catalyst_center: {
    name: "Catalyst Center",
    scope: "site",
    scopes: "Sites",
    place: "Catalyst Center site",
    readBy: "Catalyst Center",
    option: "Cisco Catalyst Center",
    detail: "A user of Cisco Catalyst Center (once DNA Center).",
    reads: "NerdPoll asks Catalyst Center for its inventory: routers, switches, wireless controllers, and access points, with their ports, addresses, and the links between them. It only reads, and signs in to none of the devices.",
    scopeHint: "Optional. One per line, as Area/Building/Floor. An area or a building also reads everything below it. Leave it empty to read every site, and the devices that are in none.",
    scopeExample: "Campus East\nCampus West/Building 4",
    username: { label: "User name", hint: "A user with the role OBSERVER-ROLE is enough.", short: "User", maxLength: 64, placeholder: "nerdpoll" },
    secret: { label: "Password", hint: "NerdPoll signs in with it for a token, once for each scan." },
    address: {
      label: "Catalyst Center address",
      hint: "Its own address, such as https://192.0.2.1, with its port when it is not 443.",
      placeholder: "https://catalyst.example.com",
      certificateHint: "The PEM certificate Catalyst Center shows, or that of the CA that signed it. NerdPoll does not send the password before it has checked the certificate. Empty checks it against the system's trusted roots.",
      tlsNameHint: "Optional. The name in the certificate, when it is not the address above.",
      tlsNamePlaceholder: "catalyst.example.com",
    },
    testing: "NerdPoll signs in to Catalyst Center now with this user, and lists the sites it can read.",
  },
  vcenter: {
    name: "vCenter",
    scope: "datacenter",
    scopes: "Datacenters",
    place: "Datacenter",
    readBy: "vCenter",
    option: "VMware vCenter",
    detail: "A read-only user of VMware vCenter, for its hosts and virtual machines.",
    reads: "NerdPoll asks vCenter for its ESXi hosts, with their network cards and addresses, and for the virtual machines on each. It only reads, and signs in to none of the hosts.",
    scopeHint: "Optional. One datacenter name per line. Leave it empty to read every datacenter the user can read.",
    scopeExample: "Example East\nExample West",
    username: { label: "User name", hint: "With its domain. The role Read-only on the top level, propagated to children, is enough.", short: "User", maxLength: 256, placeholder: "nerdpoll@vsphere.local" },
    secret: { label: "Password", hint: "NerdPoll signs in with it for a session, once for each scan." },
    address: {
      label: "vCenter address",
      hint: "Its own address, such as https://vcenter.example.com. NerdPoll reads vCenter 8.0 Update 1 and later.",
      placeholder: "https://vcenter.example.com",
      certificateHint: "The PEM certificate vCenter shows, or that of the CA that signed it, which is usually vCenter's own. NerdPoll does not send the password before it has checked the certificate. Empty checks it against the system's trusted roots.",
      tlsNameHint: "Optional. The name in the certificate, when it is not the address above.",
      tlsNamePlaceholder: "vcenter.example.com",
    },
    testing: "NerdPoll signs in to vCenter now with this user, and lists the datacenters it can read.",
    hosts: true,
  },
  proxmox: {
    name: "Proxmox VE",
    scope: "node",
    scopes: "Nodes",
    place: "Cluster",
    readBy: "Proxmox VE",
    option: "Proxmox VE",
    detail: "An API token of a Proxmox VE node or cluster, for its virtual machines and containers.",
    reads: "NerdPoll asks one node for all nodes of its cluster, with their network interfaces and addresses, and for the virtual machines and containers on each. It only reads, and signs in to none of them.",
    scopeHint: "Optional. One node name per line. Leave it empty to read every node of the cluster.",
    scopeExample: "pve1\npve2",
    username: { label: "Token ID", hint: "The whole ID, as user@realm!name. The role PVEAuditor on / is enough, for the user and for the token.", short: "Token", maxLength: 200, placeholder: "nerdpoll@pve!discovery" },
    secret: { label: "Token secret", hint: "Proxmox VE shows it once, when the token is made." },
    address: {
      label: "Proxmox VE address",
      hint: "One node's address with its port, such as https://192.0.2.1:8006. It answers for the whole cluster.",
      placeholder: "https://pve.example.com:8006",
      certificateHint: "The PEM certificate the node shows, or that of the CA that signed it. A cluster makes its own CA: its certificate is /etc/pve/pve-root-ca.pem on every node. NerdPoll does not send the token before it has checked the certificate. Empty checks it against the system's trusted roots.",
      tlsNameHint: "Optional. The name in the certificate, when it is not the address above.",
      tlsNamePlaceholder: "pve1.example.com",
    },
    testing: "NerdPoll signs in to Proxmox VE now with this token, and lists the nodes it can read.",
    hosts: true,
  },
};

export const CONTROLLER_KINDS = Object.keys(CONTROLLERS) as ControllerKind[];

export const isController = (kind: NetworkKind | CredentialKind | string | undefined): kind is ControllerKind => kind !== undefined && Object.hasOwn(CONTROLLERS, kind);

const mist = (label: string, host: string) => ({ url: `https://${host}`, label: `${label} (${host})` });
const aruba = (label: string, region: string) => ({ url: `https://${region}.api.central.arubanetworks.com${region === "cn1" ? ".cn" : ""}`, label: `${label} (${region})` });

/** The addresses of the products that run in their maker's cloud. A key, token, or client works in one region alone. */
export const REGIONS: Partial<Record<ControllerKind, { url: string; label: string }[]>> = {
  meraki: [
    { url: "https://api.meraki.com", label: "Worldwide (api.meraki.com)" },
    { url: "https://api.meraki.ca", label: "Canada (api.meraki.ca)" },
    { url: "https://api.meraki.cn", label: "China (api.meraki.cn)" },
    { url: "https://api.meraki.in", label: "India (api.meraki.in)" },
    { url: "https://api.gov-meraki.com", label: "US government (api.gov-meraki.com)" },
  ],
  mist: [
    mist("Global 01", "api.mist.com"),
    mist("Global 02", "api.gc1.mist.com"),
    mist("Global 03", "api.ac2.mist.com"),
    mist("Global 04", "api.gc2.mist.com"),
    mist("Global 05", "api.gc4.mist.com"),
    mist("EMEA 01", "api.eu.mist.com"),
    mist("EMEA 02", "api.gc3.mist.com"),
    mist("EMEA 03", "api.ac6.mist.com"),
    mist("EMEA 04", "api.gc6.mist.com"),
    mist("APAC 01", "api.ac5.mist.com"),
    mist("APAC 02", "api.gc5.mist.com"),
    mist("APAC 03", "api.gc7.mist.com"),
  ],
  aruba_central: [
    aruba("United States 1", "us1"),
    aruba("United States 2", "us2"),
    aruba("United States 4", "us4"),
    aruba("United States 5", "us5"),
    aruba("United States 6", "us6"),
    aruba("Canada", "ca1"),
    aruba("Germany 1", "de1"),
    aruba("Germany 2", "de2"),
    aruba("Germany 3", "de3"),
    aruba("United Kingdom", "gb1"),
    aruba("United Arab Emirates", "ae1"),
    aruba("India", "in1"),
    aruba("Japan", "jp1"),
    aruba("Australia", "au1"),
    aruba("China", "cn1"),
  ],
};

/** The host in an address, for a table: unifi.example.com for https://unifi.example.com. */
export const hostIn = (url: string): string => url.replace(/^https:\/\//, "");

/** A field's label within a sentence: "client secret", but "API key". */
export const inSentence = (label: string): string => (/^[A-Z][a-z]/.test(label) ? label[0]!.toLowerCase() + label.slice(1) : label);
