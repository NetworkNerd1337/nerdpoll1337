import type { InterfaceSnapshot, NeighborSnapshot } from "../discovery/collect.js";
import { isVlanId, normalizeVlanList, type VlanSnapshot } from "../discovery/vlans.js";
import type { ControllerReader } from "./http.js";
import {
  asList,
  asObject,
  eachOf,
  emptySnapshot,
  ipOf,
  macOf,
  neighbor,
  NO_SITE,
  numberOf,
  optionally,
  pathOf,
  port,
  prefixOf,
  textOf,
  upDown,
  type ControllerApi,
  type ControllerDevice,
  type ControllerScope,
  type Json,
} from "./model.js";

/**
 * HPE Aruba Networking Central (#307), by its monitoring API, version 1. The
 * lists of devices and hosts are for the whole account; what a switch or a
 * gateway has on its ports is asked of each one. Every call here is a GET.
 * Central allows ten a second for an account, shared with everything else
 * that uses its API: no more than two are under way, and the reader waits
 * when it is told to.
 */
export const ARUBA_CENTRAL_CALLS = {
  switches: "/network-monitoring/v1/switches",
  aps: "/network-monitoring/v1/aps",
  gateways: "/network-monitoring/v1/gateways",
  switchPorts: "/network-monitoring/v1/switches/{serial}/interfaces",
  switchVlans: "/network-monitoring/v1/switches/{serial}/vlans",
  gatewayPorts: "/network-monitoring/v1/gateways/{serial}/ports",
  gatewayVlans: "/network-monitoring/v1/gateways/{serial}/vlans",
  neighbors: "/network-monitoring/v1/neighbours/{serial}",
  clients: "/network-monitoring/v1/clients",
} as const;

type Call = keyof typeof ARUBA_CENTRAL_CALLS;

/** The most each list gives in one page. The gateways' lists stop at 100. */
const PAGE: Partial<Record<Call, number>> = { gateways: 100, gatewayVlans: 100 };
/** What is asked of one switch comes by offset; every other list gives a cursor. */
const BY_OFFSET: Call[] = ["switchPorts", "switchVlans"];
const MAX_PAGES = 1000;
const WIDTH = 2;

type Kind = "switch" | "gateway" | "ap";
type Listed = { kind: Kind; serial: string; item: Json };

export function arubaCentralApi(reader: ControllerReader): ControllerApi {
  const all = async (call: Call, serial = "", query: Record<string, string> = {}): Promise<Json[]> => {
    const limit = PAGE[call] ?? 1000;
    const offset = BY_OFFSET.includes(call);
    const out: Json[] = [];
    let next = "";
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { data } = await reader.get(pathOf(ARUBA_CENTRAL_CALLS[call], { serial }), { ...query, limit, ...(offset ? { offset: out.length } : next ? { next } : {}) });
      const body = asObject(data);
      const items = asList(body.items ?? asObject(body.response).items);
      out.push(...items);
      next = textOf(body.next, 4000);
      const total = numberOf(body.total);
      if (items.length === 0 || (offset ? (total === null ? items.length < limit : out.length >= total) : !next)) break;
    }
    return out;
  };

  let account: Promise<Listed[]> | undefined;
  /** Every device of the account, read once. */
  const listed = () =>
    (account ??= (async () => {
      const lists = await eachOf([["switch", "switches"], ["gateway", "gateways"], ["ap", "aps"]] as const, WIDTH, async ([kind, call]) =>
        (await all(call)).map((item): Listed => ({ kind, serial: textOf(item.serialNumber), item })),
      );
      return withoutStackMembers(lists.flat().filter((entry) => entry.serial));
    })());
  let hosts: Promise<Json[] | null> | undefined;

  return {
    /** The sites that have devices, and "No site" when some are in none. */
    async scopes() {
      const sites = new Map<string, ControllerScope>();
      for (const { item } of await listed()) {
        const site = siteOf(item);
        sites.set(site.id, site);
      }
      return [...sites.values()].sort((a, b) => Number(a.id === NO_SITE.id) - Number(b.id === NO_SITE.id) || a.name.localeCompare(b.name));
    },

    async choose(lines, scopes) {
      const found = lines.map((line) => scopes.find((scope) => scope.id === line || scope.name.toLowerCase() === line.toLowerCase()));
      return { chosen: [...new Set(found.filter((scope) => scope !== undefined))], unknown: lines.filter((_line, i) => found[i] === undefined) };
    },

    async read(scope, options) {
      const everything = await listed();
      const own = everything.filter(({ item }) => siteOf(item).id === scope.id);
      const refused = new Set<string>();
      const optional = async (what: string, call: Call, serial: string): Promise<Json[]> => {
        const list = await optionally(() => (call === "neighbors" ? neighborsOf(reader, serial) : all(call, serial)));
        if (!list) refused.add(what);
        return list ?? [];
      };
      const details = await eachOf(own, WIDTH, async ({ kind, serial }): Promise<Detail> => ({
        ports: kind === "ap" ? [] : await optional("ports", kind === "switch" ? "switchPorts" : "gatewayPorts", serial),
        vlans: kind === "ap" ? [] : await optional("VLANs", kind === "switch" ? "switchVlans" : "gatewayVlans", serial),
        // A switch's ports say what is on them.
        neighbors: kind === "switch" ? [] : await optional("neighbors", "neighbors", serial),
      }));
      for (const what of refused) options.log(`${scope.name}: Central does not give the ${what} of some devices.`);
      let clients: Json[] = [];
      if (options.endpoints) {
        const read = await (hosts ??= optionally(() => all("clients")));
        if (!read) options.log(`${scope.name}: Central does not let this client read the wired hosts.`);
        clients = read ?? [];
      }
      return { devices: arubaDevices({ own, everything, details, clients }), scopes: [scope.id] };
    },
  };
}

/** The neighbors come as a list, in an envelope, or as an object with one entry for each. */
async function neighborsOf(reader: ControllerReader, serial: string): Promise<Json[]> {
  const { data } = await reader.get(pathOf(ARUBA_CENTRAL_CALLS.neighbors, { serial }));
  if (Array.isArray(data)) return asList(data);
  const body = asObject(data);
  const items = body.items ?? asObject(body.response).items;
  return items === undefined ? Object.values(body).map(asObject) : asList(items);
}

/** A stack is one device: its conductor, which answers for every member's ports. A member's serial number is kept with it. */
function withoutStackMembers(list: Listed[]): Listed[] {
  const stacks = new Map<string, Listed[]>();
  for (const entry of list) {
    const stack = textOf(entry.item.stackId);
    if (entry.kind === "switch" && stack) stacks.set(stack, [...(stacks.get(stack) ?? []), entry]);
  }
  const members = new Set<Listed>();
  for (const stack of stacks.values()) {
    const conductor = stack.find((entry) => textOf(entry.item.switchRole).toLowerCase() === "conductor") ?? stack[0]!;
    conductor.item = { ...conductor.item, members: stack.map((entry) => entry.serial) };
    for (const entry of stack) if (entry !== conductor) members.add(entry);
  }
  return list.filter((entry) => !members.has(entry));
}

function siteOf(item: Json): ControllerScope {
  const id = textOf(item.siteId) || textOf(item.siteName);
  return id ? { id, name: textOf(item.siteName) || id, aliases: [] } : NO_SITE;
}

type Detail = { ports: Json[]; vlans: Json[]; neighbors: Json[] };
/** `own` are the devices of the site that is read, with the `details` of each; `everything` those of the account, to name a neighbor. */
export type ArubaData = { own: Listed[]; everything: Listed[]; details: Detail[]; clients: Json[] };

export function arubaDevices(data: ArubaData): ControllerDevice[] {
  const known = new Map<string, Listed>();
  for (const entry of data.everything) {
    known.set(entry.serial, entry);
    for (const member of Array.isArray(entry.item.members) ? (entry.item.members as string[]) : []) known.set(member, entry);
  }
  const macs = new Set(data.everything.map((entry) => macOf(entry.item.macAddress)));
  const link = (local: string, serial: string, name: string, remote: string): NeighborSnapshot[] => {
    if (!local || (!serial && !name)) return [];
    const far = known.get(serial);
    // An unmanaged neighbor's serial number is Central's own ID for it, with its MAC address in it: tpd_02005e001234.
    const chassis = far ? macOf(far.item.macAddress) : macOf(serial.replace(/^tpd_/, ""));
    return [
      neighbor("lldp", local, {
        remoteName: far ? nameOf(far) : name,
        remoteInterface: remote,
        remotePlatform: far ? ["Aruba", textOf(far.item.model)].filter(Boolean).join(" ") : "",
        remoteChassisId: chassis,
        ...(far ? { remoteControllerId: `aruba_central:${far.serial}` } : {}),
      }),
    ];
  };

  const out = data.own.map((entry, i): ControllerDevice => {
    const { kind, serial, item } = entry;
    const detail = data.details[i]!;
    const model = textOf(item.model);
    const version = textOf(item.firmwareVersion);
    const site = siteOf(item);
    // A mobility gateway is a wireless controller. A branch gateway or a VPN concentrator is the site's router and firewall.
    const mobility = kind === "gateway" && /mobility/i.test(textOf(item.deviceFunction));
    const uptime = numberOf(item.uptimeInMillis);
    return {
      id: `aruba_central:${serial}`,
      scope: site.id,
      site: site.id === NO_SITE.id ? "" : site.name,
      mac: macOf(item.macAddress),
      online: upDown(item.status) === "up",
      ...(kind === "gateway" ? { noun: mobility ? "wireless controller" : "gateway" } : {}),
      snapshot: emptySnapshot({
        ip: ipOf(item.ipv4) || ipOf(item.ipAddress) || ipOf(item.ipv6),
        sysName: nameOf(entry),
        sysDescr: ["HPE Aruba Networking", model, version].filter(Boolean).join(" "),
        model,
        serial,
        uptimeSeconds: uptime === null ? null : Math.floor(uptime / 1000),
        interfaces: kind === "switch" ? switchPorts(detail) : kind === "gateway" ? gatewayPorts(detail) : [],
        vlans: detail.vlans.flatMap((vlan): VlanSnapshot[] => {
          const id = vlanOf(vlan);
          return id === null ? [] : [{ id, name: textOf(vlan.name) }];
        }),
        neighbors:
          kind === "switch"
            ? detail.ports.flatMap((held) => link(textOf(held.name), textOf(held.neighbourSerial), textOf(held.neighbour), textOf(held.neighbourPort)))
            : // Wireless clients are in the same list.
              detail.neighbors.flatMap((held) => (textOf(held.type).toLowerCase() === "client" ? [] : link(textOf(held.localPort), textOf(held.serial), textOf(held.name), textOf(held.toPort)))),
      }),
      identity: {
        // As SNMP names them (mibs/vendors.ts, mibs/platforms.ts): a switch is HPE's.
        vendor: kind === "switch" ? "HPE" : "Aruba",
        platform: kind === "ap" ? "Aruba AP" : kind === "gateway" ? "ArubaOS" : switchSystem(version),
        osVersion: version,
        role: kind === "ap" || mobility ? "wireless" : kind === "gateway" ? "firewall" : "switch",
        enterprise: null,
        model,
      },
      clients: [],
    };
  });

  const byId = new Map(out.map((device) => [device.id, device]));
  for (const client of data.clients) {
    if (textOf(client.clientConnectionType).toLowerCase() !== "wired") continue;
    const owner = known.get(textOf(client.connectedDeviceSerial));
    const device = owner && byId.get(`aruba_central:${owner.serial}`);
    const local = textOf(client.port);
    const mac = macOf(client.macAddress);
    if (!device || !local || !mac || macs.has(mac)) continue;
    const vlan = numberOf(client.vlanId);
    device.clients.push({ mac, ips: [ipOf(client.ipv4), ipOf(client.ipv6)].filter(Boolean), interface: local, vlan: isVlanId(vlan) ? vlan : 0 });
  }
  return out;
}

/** FL.10.13.1000 is ArubaOS-CX, which is version 10 on every switch. WC.16.11.0012 is the older line's. */
const switchSystem = (version: string): string => (/^[A-Z]{2}\.10\./.test(version) ? "ArubaOS-CX" : /^[A-Z]{2}\.1[56]\./.test(version) ? "HPE ProCurve" : "Aruba switch");

const nameOf = ({ item, serial }: Listed): string => textOf(item.deviceName) || macOf(item.macAddress) || serial;

/** A switch gives a VLAN's number as its ID, a gateway as vlanId. */
function vlanOf(vlan: Json): number | null {
  const id = numberOf(vlan.vlanId) ?? numberOf(vlan.id);
  return isVlanId(id) ? id : null;
}

/** In bits a second, or in Mbps: no port does a million Mbps. */
function speedOf(value: unknown): number | null {
  const speed = numberOf(value);
  return speed === null || speed === 0 ? null : speed >= 1_000_000 ? Math.round(speed / 1_000_000) : speed;
}

const names = (value: unknown): string[] => (Array.isArray(value) ? value.map((entry) => textOf(entry)) : textOf(value, 4000).split(",").map((entry) => entry.trim())).filter(Boolean);

function switchPorts({ ports, vlans }: Detail): InterfaceSnapshot[] {
  const tagged = new Map<string, number[]>();
  const untagged = new Map<string, number[]>();
  const add = (map: Map<string, number[]>, name: string, id: number) => map.set(name, [...(map.get(name) ?? []), id]);
  for (const vlan of vlans) {
    const id = vlanOf(vlan);
    if (id === null) continue;
    for (const name of names(vlan.taggedPorts)) add(tagged, name, id);
    for (const name of names(vlan.untaggedPorts)) add(untagged, name, id);
  }
  const out = ports.flatMap((entry): InterfaceSnapshot[] => {
    const name = textOf(entry.name);
    if (!name) return [];
    const oper = upDown(entry.operStatus) || upDown(entry.status);
    const own = untagged.get(name)?.length === 1 ? untagged.get(name)![0]! : null;
    const trunk = tagged.get(name);
    const bundle = textOf(entry.lag);
    const ip = ipOf(entry.ipv4);
    return [
      port(0, name, {
        descr: textOf(entry.description),
        alias: textOf(entry.alias),
        mtu: numberOf(entry.mtu) || null,
        speedMbps: oper === "up" ? speedOf(entry.speed) : null,
        adminStatus: upDown(entry.adminStatus),
        operStatus: oper,
        ipv4: ip ? [{ address: ip, prefix: 32 }] : [],
        ...(bundle && bundle !== name ? { memberOf: bundle } : {}),
        ...(trunk
          ? { switchport: { mode: "trunk", accessVlan: null, nativeVlan: own, trunkVlans: normalizeVlanList([...trunk, ...(own === null ? [] : [own])]) } }
          : own === null
            ? {}
            : { switchport: { mode: "access", accessVlan: own, nativeVlan: null, trunkVlans: null } }),
      }),
    ];
  });
  // A bundle that is no port of its own in the list.
  for (const name of new Set(out.map((item) => item.memberOf ?? ""))) {
    if (!name || out.some((item) => item.name === name)) continue;
    out.push(port(0, name, { operStatus: out.some((item) => item.memberOf === name && item.operStatus === "up") ? "up" : "down" }));
  }
  for (const vlan of vlans) {
    const id = vlanOf(vlan);
    const [address = "", bits = ""] = textOf(vlan.ipv4).split("/");
    if (id === null || !ipOf(address)) continue;
    out.push(port(0, `VLAN ${id}`, { alias: textOf(vlan.name), operStatus: upDown(vlan.status), ipv4: [{ address, prefix: numberOf(bits) ?? 32 }] }));
  }
  return out.map((item, i) => ({ ...item, ifIndex: i + 1 }));
}

function gatewayPorts({ ports, vlans }: Detail): InterfaceSnapshot[] {
  const out = ports.flatMap((entry) => {
    const name = textOf(entry.name) || textOf(entry.portNumber);
    const oper = upDown(entry.operState);
    return name ? [port(0, name, { mac: macOf(entry.macAddress), adminStatus: upDown(entry.adminState), operStatus: oper, speedMbps: oper === "up" ? speedOf(entry.speed) : null })] : [];
  });
  for (const vlan of vlans) {
    const id = vlanOf(vlan);
    const address = ipOf(vlan.ipv4);
    if (id === null || !address) continue;
    out.push(port(0, `VLAN ${id}`, { alias: textOf(vlan.name), adminStatus: upDown(vlan.adminStatus), operStatus: upDown(vlan.status), ipv4: [{ address, prefix: prefixOf(vlan.ipv4MaskAddr) }] }));
  }
  return out.map((item, i) => ({ ...item, ifIndex: i + 1 }));
}
