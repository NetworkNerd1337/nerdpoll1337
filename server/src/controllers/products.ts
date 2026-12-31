/**
 * The controllers NerdPoll reads (#305): products that manage a network's devices and know what each of them does.
 * A product is one kind of credential and one kind of network, and polled_via on the devices read through it.
 */
export const CONTROLLER_KINDS = ["unifi", "meraki", "mist", "aruba_central", "catalyst_center", "vcenter", "proxmox"] as const;
export type ControllerKind = (typeof CONTROLLER_KINDS)[number];

export type ControllerProduct = {
  name: string;
  /** What a network reads, as the form, the log, and the errors call it. */
  scope: string;
  /** Who signs in, as the log says it: "The key can read 3 sites." */
  who: string;
  /** The same in an error: "refused the API key". */
  whoInFull: string;
  /** The credential's secret, as the form's field and its errors call it. */
  secret: string;
};

const KEY = { who: "key", whoInFull: "the API key", secret: "API key" };
export const CONTROLLERS: Record<ControllerKind, ControllerProduct> = {
  unifi: { name: "UniFi", scope: "site", ...KEY },
  meraki: { name: "Meraki", scope: "organization", ...KEY },
  mist: { name: "Juniper Mist", scope: "organization", who: "token", whoInFull: "the API token", secret: "API token" },
  aruba_central: { name: "Aruba Central", scope: "site", who: "client", whoInFull: "the API client", secret: "client secret" },
  catalyst_center: { name: "Catalyst Center", scope: "site", who: "user", whoInFull: "the user", secret: "password" },
  vcenter: { name: "vCenter", scope: "datacenter", who: "user", whoInFull: "the user", secret: "password" },
  proxmox: { name: "Proxmox VE", scope: "node", who: "token", whoInFull: "the API token", secret: "token secret" },
};

/** The controllers whose devices are the hosts of virtual machines (#308). They know of no switch port, and so of no endpoints. */
export const HYPERVISOR_KINDS = ["vcenter", "proxmox"] as const satisfies readonly ControllerKind[];
export const isHypervisor = (kind: string): boolean => (HYPERVISOR_KINDS as readonly string[]).includes(kind);
export const HYPERVISOR_SQL = `(${HYPERVISOR_KINDS.map((kind) => `'${kind}'`).join(", ")})`;

export const isController = <K extends string>(kind: K): kind is K & ControllerKind => (CONTROLLER_KINDS as readonly string[]).includes(kind);

/** The kinds as an SQL list, for `IN`. */
export const CONTROLLER_SQL = `(${CONTROLLER_KINDS.map((kind) => `'${kind}'`).join(", ")})`;

/**
 * The hosts of the products that run in a maker's cloud, by region. The key goes to the one the credential names, and to
 * no other. The first is what a credential gets when it names none.
 */
export const REGION_HOSTS = {
  meraki: ["api.meraki.com", "api.meraki.ca", "api.meraki.cn", "api.meraki.in", "api.gov-meraki.com"],
  mist: [
    "api.mist.com",
    "api.gc1.mist.com",
    "api.ac2.mist.com",
    "api.gc2.mist.com",
    "api.gc4.mist.com",
    "api.eu.mist.com",
    "api.gc3.mist.com",
    "api.ac6.mist.com",
    "api.gc6.mist.com",
    "api.ac5.mist.com",
    "api.gc5.mist.com",
    "api.gc7.mist.com",
  ],
  aruba_central: [
    "us1.api.central.arubanetworks.com",
    "us2.api.central.arubanetworks.com",
    "us4.api.central.arubanetworks.com",
    "us5.api.central.arubanetworks.com",
    "us6.api.central.arubanetworks.com",
    "ca1.api.central.arubanetworks.com",
    "de1.api.central.arubanetworks.com",
    "de2.api.central.arubanetworks.com",
    "de3.api.central.arubanetworks.com",
    "gb1.api.central.arubanetworks.com",
    "ae1.api.central.arubanetworks.com",
    "in1.api.central.arubanetworks.com",
    "jp1.api.central.arubanetworks.com",
    "au1.api.central.arubanetworks.com",
    "cn1.api.central.arubanetworks.com.cn",
  ],
} as const satisfies Partial<Record<ControllerKind, readonly string[]>>;
