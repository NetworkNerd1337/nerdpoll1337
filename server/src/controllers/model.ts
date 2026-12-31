import type { DeviceSnapshot, InterfaceSnapshot, NeighborSnapshot } from "../discovery/collect.js";
import { ipFamily, normalizeMac } from "../discovery/ip.js";
import type { Identity } from "../mibs/vendors.js";

/** A host a controller sees on a wired port of one of its devices. */
export type ControllerClient = { mac: string; ips: string[]; interface: string; vlan: number };

/** One device as its controller describes it, in the form every collector stores. */
export type ControllerDevice = {
  /** Its ID, with the product: unifi:<MAC> or meraki:<serial number>. The same in every scan. */
  id: string;
  /** What it was read in (a UniFi site, a Meraki network): when that is read in full, a device no longer in it is removed. */
  scope: string;
  /** The scope's name, the device's site unless the network has one. */
  site: string;
  mac: string;
  /** Whether the controller hears from it. */
  online: boolean;
  snapshot: DeviceSnapshot;
  identity: Identity;
  /** The hosts on its wired ports. Read only when the network collects endpoints. */
  clients: ControllerClient[];
};

/** One thing a network can read: a UniFi site, a Meraki organization. */
export type ControllerScope = {
  id: string;
  name: string;
  /** Other names the network's form may give it by. */
  aliases: string[];
  /** What to read within it (Meraki networks), by ID; absent for all of it. */
  only?: string[];
};

export type ControllerReadOptions = { endpoints: boolean; log: (line: string) => void };

export type ControllerApi = {
  /** Sign in, and list what the key can read. */
  scopes(): Promise<ControllerScope[]>;
  /** Turn the lines of a network's form into scopes. A line that fits none is in `unknown`. */
  choose(lines: string[], scopes: ControllerScope[]): Promise<{ chosen: ControllerScope[]; unknown: string[] }>;
  /** Read a scope. `scopes` are the devices' scope IDs that were read in full. */
  read(scope: ControllerScope, options: ControllerReadOptions): Promise<{ devices: ControllerDevice[]; scopes: string[] }>;
};

// --- reading a controller's answer, field by field ---------------------------

export type Json = Record<string, unknown>;

export const asObject = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
export const asList = (value: unknown): Json[] => (Array.isArray(value) ? value.map(asObject) : []);
/** Text, or a number as text; anything else is "". Control characters go, and what is too long is cut. */
export const textOf = (value: unknown, max = 255): string =>
  (typeof value === "string" ? value : typeof value === "number" ? String(value) : "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, max);
/** A whole number, from a number or its text, or null. */
export const numberOf = (value: unknown): number | null => {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : Number.NaN;
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
};
export const macOf = (value: unknown): string => normalizeMac(textOf(value));
/** An address that a device can have, or "". */
export const ipOf = (value: unknown): string => {
  const text = textOf(value);
  return ipFamily(text) && text !== "0.0.0.0" && text !== "::" ? text : "";
};

export function emptySnapshot(fields: Partial<DeviceSnapshot>): DeviceSnapshot {
  return {
    ip: "",
    sysName: "",
    sysDescr: "",
    sysObjectId: "",
    sysContact: "",
    sysLocation: "",
    sysServices: null,
    uptimeSeconds: null,
    model: "",
    serial: "",
    interfaces: [],
    neighbors: [],
    routingPeers: [],
    arp: [],
    ...fields,
  };
}

export function port(ifIndex: number, name: string, fields: Partial<InterfaceSnapshot> = {}): InterfaceSnapshot {
  return { ifIndex, name, descr: "", alias: "", type: null, mtu: null, speedMbps: null, mac: "", adminStatus: "", operStatus: "", ipv4: [], ipv6: [], ...fields };
}

export function neighbor(protocol: "cdp" | "lldp", localInterface: string, fields: Partial<NeighborSnapshot>): NeighborSnapshot {
  return {
    protocol,
    source: "controller",
    localInterface,
    remoteName: "",
    remoteInterface: "",
    remotePlatform: "",
    remoteIp: "",
    remoteChassisId: "",
    remoteCapabilities: "",
    ...fields,
  };
}

/** Read `items` a few at a time, in order. */
export async function eachOf<T, R>(items: T[], width: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = Array.from({ length: items.length });
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const at = next++;
        out[at] = await work(items[at]!);
      }
    }),
  );
  return out;
}
