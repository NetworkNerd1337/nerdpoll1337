import type { InterfaceSnapshot } from "../discovery/collect.js";
import { isVlanId } from "../discovery/vlans.js";
import type { ControllerReader } from "./http.js";
import {
  asList,
  asObject,
  chooseParts,
  emptySnapshot,
  ipOf,
  macOf,
  neighbor,
  NO_SITE,
  numberOf,
  optionally,
  pathOf,
  port,
  textOf,
  type ControllerApi,
  type ControllerDevice,
  type Json,
} from "./model.js";

/**
 * Juniper Mist (#307). Everything is read for a whole organization at once: a call for a page of devices, of ports, or
 * of wired hosts. Every call here is a GET.
 */
export const MIST_CALLS = {
  self: "/api/v1/self",
  sites: "/api/v1/orgs/{org}/sites",
  devices: "/api/v1/orgs/{org}/stats/devices",
  ports: "/api/v1/orgs/{org}/stats/ports/search",
  clients: "/api/v1/orgs/{org}/wired_clients/search",
} as const;

const PAGE = 1000;
const MAX_PAGES = 1000;

export function mistApi(reader: ControllerReader): ControllerApi {
  /** The older lists come as pages by number, and end with one that is not full. */
  const paged = async (call: "sites" | "devices", org: string, query: Record<string, string> = {}): Promise<Json[]> => {
    const out: Json[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { data, headers } = await reader.get(pathOf(MIST_CALLS[call], { org }), { ...query, limit: PAGE, page });
      const items = asList(data);
      out.push(...items);
      const total = numberOf(headers["x-page-total"]);
      // Mist can give fewer in a page than were asked for, and says so.
      if (items.length === 0 || (total === null ? items.length < (numberOf(headers["x-page-limit"]) ?? PAGE) : out.length >= total)) break;
    }
    return out;
  };
  /** The searches give the next page's address. */
  const search = async (call: "ports" | "clients", org: string, query: Record<string, string> = {}): Promise<Json[]> => {
    const out: Json[] = [];
    let data = asObject((await reader.get(pathOf(MIST_CALLS[call], { org }), { ...query, limit: PAGE })).data);
    for (let page = 1; ; page++) {
      out.push(...asList(data.results));
      const next = textOf(data.next, 4000);
      if (!next || page >= MAX_PAGES) return out;
      data = asObject((await reader.follow(next)).data);
    }
  };

  return {
    /** The organizations the token has a role in. One that is for some sites only does not reach the organization's lists. */
    async scopes() {
      const roles = asList(asObject((await reader.get(MIST_CALLS.self)).data).privileges);
      const found = new Map<string, string>();
      for (const role of roles) {
        const id = textOf(role.org_id);
        if (id) found.set(id, found.get(id) || textOf(role.org_name) || (textOf(role.scope) === "org" ? textOf(role.name) : ""));
      }
      return [...found].map(([id, name]) => ({ id, name: name || id, aliases: [] }));
    },

    choose: (lines, scopes) => chooseParts(lines, scopes, async (scope) => (await paged("sites", scope.id)).map((item) => ({ id: textOf(item.id), name: textOf(item.name) }))),

    async read(scope, options) {
      const sites = new Map((await paged("sites", scope.id)).map((item) => [textOf(item.id), textOf(item.name)]));
      const wanted = (site: string) => !scope.only || scope.only.includes(site);
      const devices = (await paged("devices", scope.id, { type: "all" })).filter((item) => wanted(textOf(item.site_id)));
      const ports = await optionally(() => search("ports", scope.id));
      if (!ports) options.log(`${scope.name}: Mist does not let this token read the ports. NerdPoll stores the devices without them.`);
      const clients = options.endpoints ? await optionally(() => search("clients", scope.id, { duration: "1d" })) : [];
      if (!clients) options.log(`${scope.name}: Mist does not let this token read the wired hosts.`);
      const known = (item: Json) => ROLES[textOf(item.type)] !== undefined;
      const other = devices.filter((item) => !known(item)).length;
      if (other > 0) options.log(`${scope.name}: ${other} device${other === 1 ? "" : "s"} of another kind ${other === 1 ? "was" : "were"} left out.`);
      return {
        devices: mistDevices({ sites, devices: devices.filter(known), ports: ports ?? [], clients: clients ?? [] }),
        scopes: [...sites.keys(), NO_SITE.id].filter((site) => wanted(site)),
      };
    },
  };
}

const ROLES: Record<string, string> = { ap: "wireless", switch: "switch", gateway: "firewall" };

export type MistData = { sites: Map<string, string>; devices: Json[]; ports: Json[]; clients: Json[] };

export function mistDevices(data: MistData): ControllerDevice[] {
  const portsOf = new Map<string, Json[]>();
  for (const entry of data.ports) {
    const mac = macOf(entry.mac);
    portsOf.set(mac, [...(portsOf.get(mac) ?? []), entry]);
  }
  const out = data.devices.flatMap((item): ControllerDevice[] => {
    const mac = macOf(item.mac);
    if (!mac) return [];
    const type = textOf(item.type);
    const model = textOf(item.model);
    const version = textOf(item.version);
    const site = textOf(item.site_id);
    // The SSR line runs its own system, and every other gateway is an SRX.
    const session = /^SSR/i.test(model);
    const platform = type === "ap" ? "Mist" : session ? "Session Smart Router" : "Junos";
    return [
      {
        id: `mist:${mac}`,
        scope: data.sites.has(site) ? site : NO_SITE.id,
        site: data.sites.get(site) ?? "",
        mac,
        online: textOf(item.status).toLowerCase() === "connected",
        ...(type === "gateway" ? { noun: "gateway" } : {}),
        snapshot: emptySnapshot({
          ip: ipOf(item.ip) || ipOf(asObject(item.ip_stat).ip),
          sysName: textOf(item.name) || textOf(item.hostname) || mac,
          sysDescr: ["Juniper", model, version].filter(Boolean).join(" "),
          model,
          serial: textOf(item.serial),
          uptimeSeconds: Math.trunc(Number(item.uptime)) || null,
          interfaces: type === "ap" ? apPorts(item) : [...wiredPorts(portsOf.get(mac) ?? []), ...addressed(item)].map((entry, i) => ({ ...entry, ifIndex: i + 1 })),
        }),
        identity: { vendor: "Juniper Networks", platform, osVersion: version, role: session ? "router" : ROLES[type]!, enterprise: null, model },
        clients: [],
      },
    ];
  });

  const byMac = new Map(out.map((device) => [device.mac, device]));
  const far = (mac: unknown) => byMac.get(macOf(mac));
  for (const device of out) {
    for (const entry of portsOf.get(device.mac) ?? []) {
      const chassis = textOf(entry.neighbor_mac);
      const name = textOf(entry.neighbor_system_name);
      if (!chassis && !name) continue;
      device.snapshot.neighbors.push(linkTo(textOf(entry.port_id), far(chassis), { name, chassis, port: textOf(entry.neighbor_port_desc), ip: "", description: "" }));
    }
  }
  for (const item of data.devices) {
    const device = textOf(item.type) === "ap" ? far(item.mac) : undefined;
    if (!device) continue;
    // lldp_stats is one entry for each port; lldp_stat is the port it is powered from, which is eth0.
    const heard = Object.entries(asObject(item.lldp_stats));
    for (const [local, value] of heard.length > 0 ? heard : [["eth0", item.lldp_stat] as const]) {
      const entry = asObject(value);
      const chassis = textOf(entry.chassis_id);
      const name = textOf(entry.system_name);
      if (!chassis && !name) continue;
      device.snapshot.neighbors.push(linkTo(local, far(chassis), { name, chassis, port: textOf(entry.port_id) || textOf(entry.port_desc), ip: ipOf(entry.mgmt_addr), description: textOf(entry.system_desc) }));
    }
  }

  for (const client of data.clients) {
    const mac = macOf(client.mac);
    // The same host can have been on several ports in a day: the last one is where it is.
    const places = asList(client.device_mac_port).sort((a, b) => textOf(a.when).localeCompare(textOf(b.when)));
    const last = places.at(-1) ?? { device_mac: oneOf(client.device_mac), port_id: oneOf(client.port_id), vlan: oneOf(client.vlan) };
    const device = far(last.device_mac);
    const local = textOf(last.port_id);
    if (!mac || !device || !local || byMac.has(mac)) continue;
    const vlan = numberOf(last.vlan);
    const ips = [last.ip, ...(Array.isArray(client.ip) ? (client.ip as unknown[]) : [])].map(ipOf).filter(Boolean);
    // The port is given with its unit in some answers: ge-0/0/1.0.
    device.clients.push({ mac, ips: [...new Set(ips)], interface: local.replace(/\.0$/, ""), vlan: isVlanId(vlan) ? vlan : 0 });
  }
  return out;
}

/** The one value of a list, or nothing when it has several: which of them is now is not said. */
const oneOf = (value: unknown): unknown => (Array.isArray(value) ? (value.length === 1 ? (value[0] as unknown) : undefined) : value);

type Heard = { name: string; chassis: string; port: string; ip: string; description: string };

function linkTo(local: string, device: ControllerDevice | undefined, heard: Heard) {
  return neighbor("lldp", local, {
    remoteName: device?.snapshot.sysName ?? heard.name,
    remoteInterface: heard.port,
    remotePlatform: device ? ["Juniper", device.snapshot.model].filter(Boolean).join(" ") : heard.description,
    remoteIp: heard.ip,
    remoteChassisId: macOf(heard.chassis) || heard.chassis,
    ...(device ? { remoteControllerId: device.id } : {}),
  });
}

function wiredPorts(list: Json[]): InterfaceSnapshot[] {
  return list
    .filter((entry) => textOf(entry.port_id))
    .map((entry) => {
      const up = entry.up === true;
      return port(0, textOf(entry.port_id), {
        mac: macOf(entry.port_mac),
        adminStatus: entry.disabled === undefined ? "" : entry.disabled === true ? "down" : "up",
        operStatus: entry.up === undefined ? "" : up ? "up" : "down",
        speedMbps: up ? numberOf(entry.speed) || null : null,
      });
    });
}

/** The logical interfaces with an address, such as irb.172. The others say no more than their port does. */
function addressed(item: Json): InterfaceSnapshot[] {
  return Object.entries(asObject(item.if_stat)).flatMap(([name, value]) => {
    const entry = asObject(value);
    const own = (Array.isArray(entry.ips) ? (entry.ips as unknown[]) : []).flatMap((text) => {
      const [address = "", bits = ""] = textOf(text).split("/");
      const prefix = numberOf(bits);
      return ipOf(address) ? [{ address, prefix: prefix ?? (address.includes(":") ? 128 : 32) }] : [];
    });
    if (own.length === 0) return [];
    return [
      port(0, textOf(name), {
        alias: textOf(entry.network_name),
        operStatus: entry.up === undefined ? "" : entry.up === true ? "up" : "down",
        ipv4: own.filter((held) => !held.address.includes(":")),
        ipv6: own.filter((held) => held.address.includes(":")),
      }),
    ];
  });
}

function apPorts(item: Json): InterfaceSnapshot[] {
  return Object.entries(asObject(item.port_stat)).map(([name, value], i) => {
    const entry = asObject(value);
    const up = entry.up === true;
    return port(i + 1, textOf(name), { operStatus: entry.up === undefined || entry.up === null ? "" : up ? "up" : "down", speedMbps: up ? numberOf(entry.speed) || null : null });
  });
}
