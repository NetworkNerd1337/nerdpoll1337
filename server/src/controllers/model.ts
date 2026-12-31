import type { DeviceSnapshot, InterfaceSnapshot, NeighborSnapshot } from "../discovery/collect.js";
import { ipFamily, isLocalOnly, normalizeMac } from "../discovery/ip.js";
import type { Identity } from "../mibs/vendors.js";
import { ControllerError } from "./http.js";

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
  /** What the scan's log counts it as, when its role alone does not say. */
  noun?: string;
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

/** The addresses of a virtual machine that other hosts reach it by: no loopback, and none that only its own link knows. */
export const guestIps = (values: unknown[]): string[] => [...new Set(values.map((value) => ipOf(textOf(value).split("/")[0])).filter((ip) => ip && !isLocalOnly(ip)))];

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

/** A path with its {names} filled in. */
export const pathOf = (path: string, ids: Record<string, string>): string => path.replace(/\{(\w+)\}/g, (_all, key: string) => encodeURIComponent(ids[key] ?? ""));

/** `Up`, `UP`, or `connected` is up. A word that says neither is "". */
export const upDown = (value: unknown): string => {
  const text = textOf(value).toLowerCase();
  return ["up", "connected", "online"].includes(text) ? "up" : ["down", "disconnected", "offline"].includes(text) ? "down" : "";
};

/** The prefix a dotted mask stands for, or 32. */
export function prefixOf(mask: unknown): number {
  const octets = textOf(mask).split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return 32;
  const bits = octets.map((octet) => octet.toString(2).padStart(8, "0")).join("");
  return /^1*0*$/.test(bits) ? (bits.indexOf("0") === -1 ? 32 : bits.indexOf("0")) : 32;
}

/** A list some accounts or releases do not have: null when the controller refuses it or does not know it. */
export async function optionally<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ControllerError && [400, 403, 404].includes(error.status)) return null;
    throw error;
  }
}

type Part = { id: string; name: string };

/**
 * Lines that name a whole scope, or a part of one: `Example Inc / Branch 1`. A Meraki organization has networks, and a
 * Mist one has sites. `partsOf` is asked only for a scope that a line names a part of.
 */
export async function chooseParts(lines: string[], scopes: ControllerScope[], partsOf: (scope: ControllerScope) => Promise<Part[]>): Promise<{ chosen: ControllerScope[]; unknown: string[] }> {
  const chosen = new Map<string, ControllerScope>();
  const unknown: string[] = [];
  const parts = new Map<string, Part[]>();
  const same = (item: Part, text: string) => item.id === text || item.name.toLowerCase() === text.toLowerCase();
  for (const line of lines) {
    const whole = scopes.find((scope) => same(scope, line));
    if (whole) {
      chosen.set(whole.id, whole);
      continue;
    }
    // The scope's own name can have a slash in it.
    const owner = scopes.find((scope) => [scope.name, scope.id].some((name) => name && line.toLowerCase().startsWith(name.toLowerCase()) && /^\s*\/\s*\S/.test(line.slice(name.length))));
    const start = owner ? (line.toLowerCase().startsWith(owner.name.toLowerCase()) && owner.name ? owner.name.length : owner.id.length) : 0;
    const wanted = line.slice(start).replace(/^\s*\/\s*/, "").trim();
    if (owner && !parts.has(owner.id)) parts.set(owner.id, await partsOf(owner));
    const part = owner && parts.get(owner.id)!.find((item) => same(item, wanted));
    if (!owner || !part) {
      unknown.push(line);
      continue;
    }
    const before = chosen.get(owner.id);
    // The whole scope was asked for too.
    if (before && !before.only) continue;
    chosen.set(owner.id, { ...owner, only: [...(before?.only ?? []), part.id] });
  }
  return { chosen: [...chosen.values()], unknown };
}

/** Lines that each name a scope, by its ID, its name, or another name it has. */
export function chooseNamed(lines: string[], scopes: ControllerScope[]): { chosen: ControllerScope[]; unknown: string[] } {
  const found = lines.map((line) => scopes.find((scope) => [scope.id, scope.name, ...scope.aliases].some((name) => name.toLowerCase() === line.toLowerCase())));
  return { chosen: [...new Set(found.filter((scope) => scope !== undefined))], unknown: lines.filter((_line, i) => found[i] === undefined) };
}

/** The scope of what is in no site. */
export const NO_SITE: ControllerScope = { id: "none", name: "No site", aliases: [] };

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
