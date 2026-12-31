/**
 * The controllers NerdPoll reads (#305): products that manage a network's devices and know what each of them does.
 * A product is one kind of credential and one kind of network, and polled_via on the devices read through it.
 */
export const CONTROLLER_KINDS = ["unifi", "meraki"] as const;
export type ControllerKind = (typeof CONTROLLER_KINDS)[number];

export type ControllerProduct = {
  name: string;
  /** What a network reads, as the form, the log, and the errors call it. */
  scope: string;
};

export const CONTROLLERS: Record<ControllerKind, ControllerProduct> = {
  unifi: { name: "UniFi", scope: "site" },
  meraki: { name: "Meraki", scope: "organization" },
};

export const isController = <K extends string>(kind: K): kind is K & ControllerKind => (CONTROLLER_KINDS as readonly string[]).includes(kind);

/** The kinds as an SQL list, for `IN`. */
export const CONTROLLER_SQL = `(${CONTROLLER_KINDS.map((kind) => `'${kind}'`).join(", ")})`;

/** The hosts of the Meraki dashboard's API, by region. The key goes to the one the credential names, and to no other. */
export const MERAKI_HOSTS = ["api.meraki.com", "api.meraki.ca", "api.meraki.cn", "api.meraki.in", "api.gov-meraki.com"] as const;
