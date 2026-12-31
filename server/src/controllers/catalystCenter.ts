import type { InterfaceSnapshot } from "../discovery/collect.js";
import { isVlanId } from "../discovery/vlans.js";
import type { ControllerReader } from "./http.js";
import {
  asList,
  asObject,
  emptySnapshot,
  ipOf,
  macOf,
  neighbor,
  NO_SITE,
  numberOf,
  optionally,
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
 * Cisco Catalyst Center (#307), formerly DNA Center, by its Intent API. The
 * inventory, the interfaces, and the topology are lists of the whole
 * controller, read once in a scan. Every call here is a GET; only the sign-in
 * is a POST (signIn.ts).
 */
export const CATALYST_CENTER_CALLS = {
  devices: "/dna/intent/api/v1/network-device",
  sites: "/dna/intent/api/v1/sites",
  assigned: "/dna/intent/api/v1/networkDevices/assignedToSite",
  interfaces: "/dna/intent/api/v1/interface",
  topology: "/dna/intent/api/v1/topology/physical-topology",
  clients: "/dna/data/api/v1/clients",
} as const;

type Call = keyof typeof CATALYST_CENTER_CALLS;

const PAGE = 500;
const MAX_PAGES = 4000;

export function catalystCenterApi(reader: ControllerReader): ControllerApi {
  /** A list in pages of 500. The first record is number 1. */
  const each = async (call: Call, query: Record<string, string>, take: (items: Json[]) => void): Promise<void> => {
    let read = 0;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const items = asList(asObject((await reader.get(CATALYST_CENTER_CALLS[call], { ...query, offset: read + 1, limit: PAGE })).data).response);
      take(items);
      read += items.length;
      if (items.length < PAGE) return;
    }
  };
  const all = async (call: Call, query: Record<string, string> = {}): Promise<Json[]> => {
    const out: Json[] = [];
    await each(call, query, (items) => void out.push(...items));
    return out;
  };

  /**
   * The site of each device, by the device's ID. A site is asked for what is assigned to it. The answer may hold what is
   * below it too: then the areas at the top are enough. If not, the sites below are asked while a device has none.
   */
  const placed = async (devices: Json[]): Promise<Map<string, ControllerScope> | null> => {
    const sites = await optionally(() => all("sites"));
    if (!sites) return null;
    const out = new Map<string, ControllerScope>();
    const depth = (hierarchy: string) => hierarchy.split("/").length;
    const queue = sites.map((site) => ({ id: textOf(site.id), hierarchy: textOf(site.nameHierarchy, 1000) })).filter((site) => site.id && depth(site.hierarchy) > 1);
    queue.sort((a, b) => depth(a.hierarchy) - depth(b.hierarchy));
    let deep = false;
    for (const site of queue) {
      if (depth(site.hierarchy) > 2 && (deep || out.size >= devices.length)) break;
      for (const entry of await all("assigned", { siteId: site.id })) {
        const hierarchy = textOf(entry.siteNameHierarchy, 1000) || site.hierarchy;
        if (depth(hierarchy) > depth(site.hierarchy)) deep = true;
        const id = textOf(entry.siteId) || site.id;
        const before = out.get(textOf(entry.deviceId));
        if (!before || depth(before.name) < depth(hierarchy) - 1) out.set(textOf(entry.deviceId), { id, name: hierarchy.replace(/^Global\//, ""), aliases: [hierarchy] });
      }
    }
    return out;
  };

  type Inventory = { devices: Json[]; sites: Map<string, ControllerScope>; noSites: boolean };
  let inventory: Promise<Inventory> | undefined;
  const listed = () =>
    (inventory ??= (async () => {
      const devices = await all("devices");
      const sites = await placed(devices);
      return { devices, sites: sites ?? new Map(), noSites: sites === null };
    })());
  type Wiring = { interfaces: Map<string, InterfaceSnapshot[]>; links: Json[]; nodes: Json[] };
  let wiring: Promise<Wiring> | undefined;
  /** Each page of interfaces becomes what NerdPoll keeps of it at once: a large controller has hundreds of thousands. */
  const wired = () =>
    (wiring ??= (async () => {
      const interfaces = new Map<string, InterfaceSnapshot[]>();
      await each("interfaces", {}, (items) => {
        for (const item of items) {
          const id = textOf(item.deviceId);
          const entry = interfaceOf(item);
          if (!id || !entry) continue;
          const own = interfaces.get(id) ?? [];
          own.push(entry);
          interfaces.set(id, own);
        }
      });
      const topology = asObject(asObject((await reader.get(CATALYST_CENTER_CALLS.topology)).data).response);
      return { interfaces, links: asList(topology.links), nodes: asList(topology.nodes) };
    })());
  let hosts: Promise<Json[] | null> | undefined;
  let told = false;

  const siteOf = (from: Inventory, item: Json) => from.sites.get(textOf(item.id)) ?? NO_SITE;

  return {
    /** The sites that have devices, and "No site" when some are in none. */
    async scopes() {
      const from = await listed();
      const sites = new Map(from.devices.map((item) => [siteOf(from, item).id, siteOf(from, item)]));
      return [...sites.values()].sort((a, b) => Number(a.id === NO_SITE.id) - Number(b.id === NO_SITE.id) || a.name.localeCompare(b.name));
    },

    /** A line is a site, or an area or a building above it: `USA/San Jose` reads every floor in it. */
    async choose(lines, scopes) {
      const wanted = lines.map((line) => {
        const text = line.toLowerCase().replace(/^global\//, "").replace(/\/+$/, "");
        return scopes.filter((scope) => scope.id === line || text === "global" || `${scope.name.toLowerCase()}/`.startsWith(`${text}/`));
      });
      return { chosen: [...new Set(wanted.flat())], unknown: lines.filter((_line, i) => wanted[i]!.length === 0) };
    },

    async read(scope, options) {
      const from = await listed();
      if (from.noSites && !told) {
        told = true;
        options.log("This release of Catalyst Center does not say which site a device is in, or does not let the user read it. NerdPoll reads every device, without its site.");
      }
      const wires = await wired();
      let clients: Json[] = [];
      if (options.endpoints) {
        const read = await (hosts ??= optionally(() => all("clients", { type: "Wired", view: "Wired" })));
        if (!read) options.log(`${scope.name}: Catalyst Center does not give the wired hosts. It needs release 2.3.7 or later.`);
        clients = read ?? [];
      }
      const own = from.devices.filter((item) => siteOf(from, item).id === scope.id);
      return { devices: catalystDevices({ scope, own, everything: from.devices, ...wires, clients }), scopes: [scope.id] };
    },
  };
}

export type CatalystData = {
  scope: ControllerScope;
  own: Json[];
  /** Every device of the controller, to name a neighbor. */
  everything: Json[];
  interfaces: Map<string, InterfaceSnapshot[]>;
  links: Json[];
  nodes: Json[];
  clients: Json[];
};

export function catalystDevices(data: CatalystData): ControllerDevice[] {
  const known = new Map(data.everything.map((item) => [textOf(item.id), item]));
  const macs = new Set(data.everything.flatMap((item) => [macOf(item.macAddress), macOf(item.apEthernetMacAddress)]));
  const nodes = new Map(data.nodes.map((item) => [textOf(item.id), item]));
  const out = data.own.flatMap((item): ControllerDevice[] => {
    const id = textOf(item.id);
    if (!id) return [];
    const kind = kindOf(item);
    // A stack gives every member's serial number and model, the active one first.
    const [serial = ""] = textOf(item.serialNumber, 1000).split(/\s*,\s*/);
    const [model = ""] = textOf(item.platformId, 1000).split(/\s*,\s*/);
    const version = textOf(item.softwareVersion);
    const software = textOf(item.softwareType);
    const uptime = numberOf(item.uptimeSeconds);
    return [
      {
        id: `catalyst_center:${id}`,
        scope: data.scope.id,
        site: data.scope.id === NO_SITE.id ? "" : data.scope.name,
        // An access point's own port has the Ethernet address; macAddress is its radio's.
        mac: macOf(item.apEthernetMacAddress) || macOf(item.macAddress),
        online: textOf(item.reachabilityStatus).toLowerCase() !== "unreachable",
        ...(kind.noun ? { noun: kind.noun } : {}),
        snapshot: emptySnapshot({
          ip: ipOf(item.managementIpAddress),
          sysName: textOf(item.hostname) || ipOf(item.managementIpAddress) || id,
          sysDescr: textOf(item.description, 1000) || ["Cisco", model, version].filter(Boolean).join(" "),
          sysContact: textOf(item.snmpContact),
          sysLocation: textOf(item.snmpLocation),
          model,
          serial,
          uptimeSeconds: uptime,
          interfaces: numbered(data.interfaces.get(id) ?? []),
        }),
        identity: { vendor: "Cisco", platform: PLATFORMS[software.toUpperCase()] ?? (software || "Cisco"), osVersion: version, role: kind.role, enterprise: null, model },
        clients: [],
      },
    ];
  });

  const byId = new Map(out.map((device) => [device.id, device]));
  const at = (id: unknown) => byId.get(`catalyst_center:${textOf(id)}`);
  for (const link of data.links) {
    const ends = [
      { from: link.source, to: link.target, local: link.startPortName, remote: link.endPortName },
      { from: link.target, to: link.source, local: link.endPortName, remote: link.startPortName },
    ];
    for (const end of ends) {
      const device = at(end.from);
      const local = textOf(end.local);
      const far = known.get(textOf(end.to));
      const node = nodes.get(textOf(end.to));
      // The topology also draws the cloud and wireless clients. A link with no port of this device's is one of those.
      if (!device || !local || (!far && !node)) continue;
      const name = textOf(far?.hostname) || textOf(node?.label);
      if (!name || /cloud/i.test(textOf(node?.nodeType)) || (!far && textOf(node?.nodeType).toLowerCase() === "host")) continue;
      // Catalyst Center draws a link from what CDP and LLDP say, and does not say which of them it was.
      device.snapshot.neighbors.push(
        neighbor("cdp", local, {
          remoteName: name,
          remoteInterface: textOf(end.remote),
          remotePlatform: textOf(far?.platformId ?? node?.platformId),
          remoteIp: ipOf(far?.managementIpAddress ?? node?.ip),
          remoteChassisId: macOf(far?.apEthernetMacAddress) || macOf(far?.macAddress),
          ...(far ? { remoteControllerId: `catalyst_center:${textOf(far.id)}` } : {}),
        }),
      );
    }
  }

  for (const client of data.clients) {
    if (textOf(client.type).toLowerCase() !== "wired" || textOf(client.connectionStatus).toLowerCase() === "disconnected") continue;
    const place = asObject(client.connectedNetworkDevice);
    const device = at(place.connectedNetworkDeviceId);
    const local = textOf(place.interfaceName);
    const mac = macOf(client.macAddress);
    if (!device || !local || !mac || macs.has(mac)) continue;
    const vlan = numberOf(asObject(client.connection).vlanId);
    const six = Array.isArray(client.ipv6Addresses) ? (client.ipv6Addresses as unknown[]) : [];
    device.clients.push({ mac, ips: [client.ipv4Address, ...six].map(ipOf).filter(Boolean), interface: local, vlan: isVlanId(vlan) ? vlan : 0 });
  }
  return out;
}

/** As SNMP names them (mibs/platforms.ts). */
const PLATFORMS: Record<string, string> = { "IOS-XE": "Cisco IOS-XE", IOS: "Cisco IOS", "NX-OS": "Cisco NX-OS", "IOS-XR": "Cisco IOS-XR", "CISCO CONTROLLER": "Cisco AireOS", ASA: "Cisco ASA" };

function kindOf(item: Json): { role: string; noun?: string } {
  const family = `${textOf(item.family)} ${textOf(item.type)}`.toLowerCase();
  if (/\bap\b|access point/.test(family)) return { role: "wireless" };
  if (/wireless (lan )?controller/.test(family)) return { role: "wireless", noun: "wireless controller" };
  if (/firewall|security/.test(family)) return { role: "firewall", noun: "firewall" };
  if (/router/.test(family)) return { role: "router", noun: "router" };
  if (/switch|hub/.test(family)) return { role: "switch" };
  return { role: "" };
}

function interfaceOf(item: Json): InterfaceSnapshot | null {
  const name = textOf(item.portName) || textOf(item.name);
  if (!name) return null;
  const oper = upDown(item.status);
  const ip = ipOf(item.ipv4Address);
  const speed = numberOf(item.speed);
  const vlan = numberOf(item.vlanId);
  const mode = textOf(item.portMode).toLowerCase();
  return port(numberOf(item.ifIndex) ?? 0, name, {
    alias: textOf(item.description),
    mac: macOf(item.macAddress),
    mtu: numberOf(item.mtu) || null,
    // In kbps, whatever the port's speed.
    speedMbps: oper === "up" && speed ? Math.round(speed / 1000) || null : null,
    adminStatus: upDown(item.adminStatus),
    operStatus: oper,
    ipv4: ip ? [{ address: ip, prefix: prefixOf(item.ipv4Mask) }] : [],
    // A trunk is left without its VLANs: which ones it carries is not said.
    ...(mode === "access" && isVlanId(vlan) ? { switchport: { mode: "access", accessVlan: vlan, nativeVlan: null, trunkVlans: null } } : {}),
  });
}

/** Every interface with an index of its own: one that has none, or one that is taken, gets the next free one. */
function numbered(list: InterfaceSnapshot[]): InterfaceSnapshot[] {
  const taken = new Set<number>();
  let next = Math.max(0, ...list.map((item) => item.ifIndex));
  return list.map((item) => {
    const ifIndex = item.ifIndex > 0 && !taken.has(item.ifIndex) ? item.ifIndex : ++next;
    taken.add(ifIndex);
    return { ...item, ifIndex };
  });
}
