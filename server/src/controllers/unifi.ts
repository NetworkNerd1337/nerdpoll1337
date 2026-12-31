import { subnetOf } from "../discovery/ip.js";
import { isVlanId } from "../discovery/vlans.js";
import type { DeviceSnapshot, InterfaceSnapshot, NeighborSnapshot } from "../discovery/collect.js";
import { ControllerError, type ControllerReader } from "./http.js";
import {
  asList,
  asObject,
  eachOf,
  emptySnapshot,
  ipOf,
  macOf,
  neighbor,
  numberOf,
  port,
  textOf,
  type ControllerApi,
  type ControllerClient,
  type ControllerDevice,
  type ControllerScope,
  type Json,
} from "./model.js";

/**
 * UniFi Network (#305). Ubiquiti's official API lists the sites and their
 * devices, and signs in with an API key. It does not say what a port
 * connects to, so the ports' names, LLDP, and the hosts on each port come
 * from the two reads the UniFi interface itself uses. When the console
 * refuses those, a device keeps what the official API says of it.
 *
 * Those two reads also hold what a device signs in to its controller with.
 * Only the fields below are taken from any answer; nothing else is kept.
 */
export const UNIFI_CALLS = {
  sites: "/proxy/network/integration/v1/sites",
  devices: "/proxy/network/integration/v1/sites/{site}/devices",
  device: "/proxy/network/integration/v1/sites/{site}/devices/{device}",
  details: "/proxy/network/api/s/{site}/stat/device",
  clients: "/proxy/network/api/s/{site}/stat/sta",
} as const;

const PAGE = 200;

const at = (path: string, ids: Record<string, string>) => path.replace(/\{(\w+)\}/g, (_all, key: string) => encodeURIComponent(ids[key] ?? ""));

export function unifiApi(reader: ControllerReader): ControllerApi {
  /** Every item of a list the official API gives in pages. */
  const all = async (path: string): Promise<Json[]> => {
    const out: Json[] = [];
    for (;;) {
      const page = asObject((await reader.get(path, { offset: out.length, limit: PAGE })).data);
      const items = asList(page.data);
      out.push(...items);
      if (items.length === 0 || out.length >= (numberOf(page.totalCount) ?? 0)) return out;
    }
  };

  /** A list the interface's own reads give, or null when the console refuses them. */
  const own = async (path: string): Promise<Json[] | null> => {
    try {
      return asList(asObject((await reader.get(path)).data).data);
    } catch (error) {
      if (error instanceof ControllerError && error.status >= 400 && error.status < 500 && error.status !== 429) return null;
      throw error;
    }
  };

  return {
    async scopes() {
      return (await all(UNIFI_CALLS.sites)).map((site) => {
        const reference = textOf(site.internalReference);
        return { id: textOf(site.id), name: textOf(site.name) || reference, aliases: [reference] };
      });
    },

    async choose(lines, scopes) {
      const found = lines.map((line) => scopes.find((scope) => [scope.id, scope.name, ...scope.aliases].some((name) => name.toLowerCase() === line.toLowerCase())));
      return { chosen: [...new Set(found.filter((scope) => scope !== undefined))], unknown: lines.filter((_line, i) => found[i] === undefined) };
    },

    async read(scope, options) {
      const listed = await all(at(UNIFI_CALLS.devices, { site: scope.id }));
      const reference = scope.aliases[0] ?? "";
      const details = await own(at(UNIFI_CALLS.details, { site: reference }));
      let clients: Json[] = [];
      if (!details) {
        options.log(`${scope.name}: the console does not give this key its port details. NerdPoll stores the ports' states, and no names, neighbors, or endpoints.`);
      } else if (options.endpoints) {
        const read = await own(at(UNIFI_CALLS.clients, { site: reference }));
        if (!read) options.log(`${scope.name}: the console does not let this key read the hosts on its ports.`);
        clients = read ?? [];
      }
      const byMac = new Map((details ?? []).map((item) => [macOf(item.mac), item]));
      const extra = details ? [] : await eachOf(listed, 4, async (item) => asObject((await reader.get(at(UNIFI_CALLS.device, { site: scope.id, device: textOf(item.id) }))).data));
      return { devices: unifiDevices(scope, listed, byMac, extra, clients), scopes: [scope.id] };
    },
  };
}

/** `listed` is the official list; `details` the interface's own, by MAC; `ports` the official detail of each, when there is no other. */
export function unifiDevices(scope: ControllerScope, listed: Json[], details: Map<string, Json>, ports: Json[], clients: Json[]): ControllerDevice[] {
  const known = listed.map((item, i) => ({ item, mac: macOf(item.macAddress), detail: details.get(macOf(item.macAddress)), ports: ports[i] })).filter((entry) => entry.mac);
  const byMac = new Map(known.map((entry) => [entry.mac, entry]));
  const out = known.map(({ item, mac, detail = {}, ports: official }): ControllerDevice => {
    const interfaces = detail.port_table !== undefined ? portsOf(detail) : officialPorts(official);
    const version = textOf(item.firmwareVersion) || textOf(detail.version);
    const model = textOf(item.model) || textOf(detail.model);
    const snapshot: DeviceSnapshot = emptySnapshot({
      ip: lanAddress(detail) || ipOf(item.ipAddress) || ipOf(detail.ip),
      sysName: textOf(item.name) || model,
      sysDescr: ["Ubiquiti UniFi", model, version].filter(Boolean).join(" "),
      model,
      serial: textOf(detail.serial).toUpperCase(),
      uptimeSeconds: numberOf(detail.uptime),
      interfaces,
      vlans: networksOf(detail).flatMap((network) => (network.vlan ? [{ id: network.vlan, name: network.name }] : [])),
    });
    return {
      id: `unifi:${mac}`,
      scope: scope.id,
      site: scope.name,
      mac,
      // The official API's word for it. Any other state (updating, adopting, offline) is one in which the console does not hear from it.
      online: textOf(item.state).toUpperCase() === "ONLINE",
      snapshot,
      identity: { vendor: "Ubiquiti", platform: "UniFi", osVersion: version, role: roleOf(item, detail), enterprise: null, model },
      clients: [],
    };
  });

  const byDevice = new Map(out.map((device) => [device.mac, device]));
  for (const device of out) device.snapshot.neighbors = neighborsOf(device.mac, byMac.get(device.mac)?.detail ?? {}, byDevice, (mac) => byMac.get(mac)?.detail ?? {});
  for (const client of clients) {
    if (client.is_wired !== true) continue;
    const device = byDevice.get(macOf(client.sw_mac));
    const index = numberOf(client.sw_port);
    const mac = macOf(client.mac);
    // A UniFi device behind another one is a neighbor, not a host.
    if (!device || index === null || !mac || byDevice.has(mac)) continue;
    const ip = ipOf(client.ip) || ipOf(client.last_ip);
    const vlan = numberOf(client.vlan);
    const host: ControllerClient = { mac, ips: ip ? [ip] : [], interface: nameOfPort(device.snapshot.interfaces, index), vlan: isVlanId(vlan) ? vlan : 0 };
    device.clients.push(host);
  }
  return out;
}

function roleOf(item: Json, detail: Json): string {
  const type = textOf(detail.type).toLowerCase();
  if (["ugw", "udm", "uxg", "ucg"].includes(type)) return "firewall";
  if (type === "usw") return "switch";
  if (["uap", "ubb"].includes(type)) return "wireless";
  if (["usp", "pdu"].includes(type)) return "power";
  const features = Array.isArray(item.features) ? item.features.map((feature) => textOf(feature).toLowerCase()) : Object.keys(asObject(item.features)).map((key) => key.toLowerCase());
  // A gateway switches too, and some access points have a switch in them.
  if (features.includes("gateway")) return "firewall";
  if (features.includes("accesspoint")) return "wireless";
  return features.includes("switching") ? "switch" : "";
}

/** The prefix a dotted mask stands for, or 32. */
function prefixOf(mask: unknown): number {
  const octets = textOf(mask).split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return 32;
  const bits = octets.map((octet) => octet.toString(2).padStart(8, "0")).join("");
  return /^1*0*$/.test(bits) ? bits.indexOf("0") === -1 ? 32 : bits.indexOf("0") : 32;
}

type SiteNetwork = { name: string; vlan: number | null; address: string; prefix: number };

/** The networks a gateway routes, with its own address in each. */
function networksOf(detail: Json): SiteNetwork[] {
  return asList(detail.network_table).flatMap((network) => {
    const [address = "", bits = ""] = textOf(network.ip_subnet).split("/");
    const prefix = numberOf(bits);
    const vlan = numberOf(network.vlan);
    const name = textOf(network.name);
    if (!name || !ipOf(address) || prefix === null || prefix > 32) return [];
    return [{ name, vlan: isVlanId(vlan) ? vlan : null, address, prefix }];
  });
}

/** A gateway's address in its first network without a VLAN tag: the console lists it by its WAN address. */
function lanAddress(detail: Json): string {
  return networksOf(detail).find((network) => network.vlan === null && ownAddress(network))?.address ?? "";
}

/** ip_subnet is the gateway's address with the prefix. On a network the gateway does not route it is the subnet's own. */
const ownAddress = (network: SiteNetwork): boolean => network.prefix >= 31 || subnetOf(network.address, network.prefix).split("/")[0] !== network.address;

/** The ports of a device from the interface's own read, then a gateway's networks. */
function portsOf(detail: Json): InterfaceSnapshot[] {
  const list = asList(detail.port_table).filter((entry) => entry.masked !== true);
  const taken = new Set<number>();
  const out = list.map((entry, i) => {
    let index = numberOf(entry.port_idx) ?? i + 1;
    while (taken.has(index)) index += 1000;
    taken.add(index);
    const numbered = numberOf(entry.port_idx) !== null;
    const name = numbered ? `Port ${numberOf(entry.port_idx)}` : textOf(entry.ifname) || textOf(entry.name) || `Port ${index}`;
    const label = textOf(entry.name);
    const ip = ipOf(entry.ip);
    const up = entry.up === true;
    const bundle = numberOf(entry.aggregated_by);
    return port(index, name, {
      descr: textOf(entry.ifname),
      alias: label.toLowerCase() === name.toLowerCase() ? "" : label,
      speedMbps: up ? numberOf(entry.speed) || null : null,
      mac: macOf(entry.mac),
      adminStatus: entry.enable === undefined ? "" : entry.enable === true ? "up" : "down",
      // An access point's own ports come without a state.
      operStatus: entry.up === undefined ? "" : up ? "up" : "down",
      ipv4: ip ? [{ address: ip, prefix: prefixOf(entry.netmask) }] : [],
      // aggregated_by is false, or the first port of the bundle this one is in.
      ...(bundle ? { memberOf: `LAG ${bundle}` } : {}),
    });
  });
  // A bundle goes by its first port, which does not say that it is in one.
  for (const name of new Set(out.map((item) => item.memberOf ?? ""))) {
    const first = name && out.find((item) => item.name === name.replace("LAG", "Port"));
    if (!first) continue;
    first.memberOf = name;
    const members = out.filter((item) => item.memberOf === name);
    out.push(port(20_000 + first.ifIndex, name, { operStatus: members.some((item) => item.operStatus === "up") ? "up" : "down" }));
  }
  for (const network of networksOf(detail)) {
    const address = ownAddress(network) ? [{ address: network.address, prefix: network.prefix }] : [];
    // The untagged network's address can be on a port already.
    if (address.length === 0 || out.some((item) => item.ipv4.some((held) => held.address === network.address))) continue;
    const index = 10_000 + out.length;
    out.push(port(index, network.vlan ? `VLAN ${network.vlan}` : network.name, { alias: network.vlan ? network.name : "", ipv4: address }));
  }
  return out;
}

/** The ports as the official API gives them: a number, a state, and a speed. */
function officialPorts(device: Json | undefined): InterfaceSnapshot[] {
  return asList(asObject(asObject(device).interfaces).ports).flatMap((entry) => {
    const index = numberOf(entry.idx);
    if (index === null) return [];
    const up = textOf(entry.state).toUpperCase() === "UP";
    return [port(index, `Port ${index}`, { operStatus: up ? "up" : "down", speedMbps: up ? numberOf(entry.speedMbps) || null : null })];
  });
}

const nameOfPort = (interfaces: InterfaceSnapshot[], index: number): string => interfaces.find((item) => item.ifIndex === index)?.name ?? `Port ${index}`;

type Lldp = { chassis: string; portId: string; local: string };

function lldpOf(detail: Json, interfaces: InterfaceSnapshot[]): Lldp[] {
  return asList(detail.lldp_table).flatMap((entry) => {
    const index = numberOf(entry.local_port_idx);
    const local = index ? nameOfPort(interfaces, index) : textOf(entry.local_port_name);
    const chassis = textOf(entry.chassis_id);
    // A mesh link has no cable.
    return !chassis || !local || entry.is_wired === false ? [] : [{ chassis: macOf(chassis) || chassis, portId: textOf(entry.port_id), local }];
  });
}

/** LLDP neighbors. One that is a device of this site is named, with the port it says it is on. */
function neighborsOf(own: string, detail: Json, devices: Map<string, ControllerDevice>, detailOf: (mac: string) => Json): NeighborSnapshot[] {
  const interfaces = devices.get(own)?.snapshot.interfaces ?? [];
  return lldpOf(detail, interfaces).map((entry) => {
    const far = devices.get(entry.chassis);
    if (!far) return neighbor("lldp", entry.local, { remoteName: "", remoteInterface: entry.portId, remoteChassisId: entry.chassis });
    // Many UniFi devices give a MAC address as the port: the port's name is what the far end says of the same cable.
    const back = lldpOf(detailOf(far.mac), far.snapshot.interfaces).filter((item) => item.chassis === own);
    const uplink = asObject(detailOf(far.mac).uplink);
    const uplinkPort = macOf(uplink.uplink_mac) === own ? numberOf(uplink.port_idx) : null;
    const named = far.snapshot.interfaces.find((item) => [item.name, item.descr, item.alias].some((name) => name && name.toLowerCase() === entry.portId.toLowerCase()));
    const remote = named?.name ?? (back.length === 1 ? back[0]!.local : uplinkPort ? nameOfPort(far.snapshot.interfaces, uplinkPort) : entry.portId);
    return neighbor("lldp", entry.local, {
      remoteName: far.snapshot.sysName,
      remoteInterface: remote,
      remotePlatform: ["UniFi", far.snapshot.model].filter(Boolean).join(" "),
      remoteChassisId: far.mac,
      remoteControllerId: far.id,
    });
  });
}
