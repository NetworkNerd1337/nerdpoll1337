import type { InterfaceSnapshot, NeighborSnapshot } from "../discovery/collect.js";
import type { RedundancySnapshot } from "../discovery/redundancy.js";
import { isVlanId, normalizeVlanList, parseVlanList, type VlanSnapshot } from "../discovery/vlans.js";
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
  type ControllerDevice,
  type ControllerScope,
  type Json,
} from "./model.js";

/**
 * The Meraki dashboard's API, version 1 (#306). Most of it is read for a
 * whole organization at once, so that a scan of many networks asks little.
 * Every call here is a GET. Meraki allows about ten a second for an
 * organization, shared with everything else that uses its API: the reader
 * waits when it is told to, and no more than two calls are under way.
 */
export const MERAKI_CALLS = {
  organizations: "/api/v1/organizations",
  networks: "/api/v1/organizations/{organization}/networks",
  devices: "/api/v1/organizations/{organization}/devices",
  availabilities: "/api/v1/organizations/{organization}/devices/availabilities",
  uplinks: "/api/v1/organizations/{organization}/uplinks/statuses",
  switchPorts: "/api/v1/organizations/{organization}/switch/ports/bySwitch",
  switchPortStates: "/api/v1/organizations/{organization}/switch/ports/statuses/bySwitch",
  switchPortNeighbors: "/api/v1/organizations/{organization}/switch/ports/topology/discovery/byDevice",
  vlans: "/api/v1/networks/{network}/appliance/vlans",
  clients: "/api/v1/networks/{network}/clients",
} as const;

/** The most each list gives in one page. */
const PER_PAGE: Partial<Record<keyof typeof MERAKI_CALLS, number>> = { networks: 1000, devices: 1000, availabilities: 1000, uplinks: 1000, switchPorts: 50, switchPortStates: 20, switchPortNeighbors: 20, clients: 1000 };
const MAX_PAGES = 2000;
const WIDTH = 2;
/** Clients seen in the last day, as the other collectors' tables hold about as much. */
const CLIENT_SECONDS = 86_400;

const ROLES: Record<string, string> = { appliance: "firewall", switch: "switch", wireless: "wireless", wirelessController: "wireless", cellularGateway: "router", secureConnect: "firewall", campusGateway: "wireless" };

const at = (path: string, ids: Record<string, string>) => path.replace(/\{(\w+)\}/g, (_all, key: string) => encodeURIComponent(ids[key] ?? ""));

/** The next page's address in a Link header, or "". */
export function nextPage(link: string | undefined): string {
  for (const part of (link ?? "").split(/,\s*(?=<)/)) {
    const [, url = "", rel = ""] = /^<([^>]+)>.*\brel="?([a-z]+)"?/i.exec(part.trim()) ?? [];
    if (rel.toLowerCase() === "next") return url;
  }
  return "";
}

export function merakiApi(reader: ControllerReader): ControllerApi {
  const all = async (call: keyof typeof MERAKI_CALLS, ids: Record<string, string> = {}, query: Record<string, string | number> = {}): Promise<Json[]> => {
    const perPage = PER_PAGE[call];
    const out: Json[] = [];
    let answer = await reader.get(at(MERAKI_CALLS[call], ids), { ...query, ...(perPage ? { perPage } : {}) });
    for (let page = 1; ; page++) {
      // The newer lists give {items, meta}, the older ones the list itself.
      const items = Array.isArray(answer.data) ? answer.data : asObject(answer.data).items;
      out.push(...asList(items));
      const next = nextPage(answer.headers.link);
      if (!next || page >= MAX_PAGES) return out;
      answer = await reader.follow(next);
    }
  };

  /** A list some organizations and networks do not have: null when the dashboard says so. */
  const optional = async (call: keyof typeof MERAKI_CALLS, ids: Record<string, string>, query: Record<string, string | number> = {}): Promise<Json[] | null> => {
    try {
      return await all(call, ids, query);
    } catch (error) {
      if (error instanceof ControllerError && [400, 403, 404].includes(error.status)) return null;
      throw error;
    }
  };

  return {
    async scopes() {
      return (await all("organizations")).map((item) => ({ id: textOf(item.id), name: textOf(item.name), aliases: [] }));
    },

    /** A line is an organization, or an organization and one of its networks: `Example Inc / Branch 1`. */
    async choose(lines, scopes) {
      const chosen = new Map<string, ControllerScope>();
      const unknown: string[] = [];
      const networks = new Map<string, Json[]>();
      const same = (item: { id?: unknown; name?: unknown }, text: string) => textOf(item.id) === text || textOf(item.name).toLowerCase() === text.toLowerCase();
      for (const line of lines) {
        const whole = scopes.find((scope) => same(scope, line));
        if (whole) {
          chosen.set(whole.id, whole);
          continue;
        }
        // The organization's own name can have a slash in it.
        const owner = scopes.find((scope) => [scope.name, scope.id].some((name) => name && line.toLowerCase().startsWith(name.toLowerCase()) && /^\s*\/\s*\S/.test(line.slice(name.length))));
        const start = owner ? (line.toLowerCase().startsWith(owner.name.toLowerCase()) && owner.name ? owner.name.length : owner.id.length) : 0;
        const wanted = line.slice(start).replace(/^\s*\/\s*/, "").trim();
        if (owner && !networks.has(owner.id)) networks.set(owner.id, await all("networks", { organization: owner.id }));
        const network = owner && networks.get(owner.id)!.find((item) => same(item, wanted));
        if (!owner || !network) {
          unknown.push(line);
          continue;
        }
        const before = chosen.get(owner.id);
        // The whole organization was asked for too.
        if (before && !before.only) continue;
        chosen.set(owner.id, { ...owner, only: [...(before?.only ?? []), textOf(network.id)] });
      }
      return { chosen: [...chosen.values()], unknown };
    },

    async read(scope, options) {
      const ids = { organization: scope.id };
      const networks = (await all("networks", ids)).filter((item) => !scope.only || scope.only.includes(textOf(item.id)));
      const inScope = new Set(networks.map((item) => textOf(item.id)));
      const devices = (await all("devices", ids)).filter((item) => inScope.has(textOf(item.networkId)));
      const has = (type: string) => devices.some((item) => textOf(item.productType) === type);
      const [states, uplinks, ports, portStates, portNeighbors] = await eachOf(
        [
          () => all("availabilities", ids),
          () => (has("appliance") || has("cellularGateway") ? optional("uplinks", ids) : Promise.resolve([])),
          () => (has("switch") ? optional("switchPorts", ids) : Promise.resolve([])),
          () => (has("switch") ? optional("switchPortStates", ids) : Promise.resolve([])),
          () => (has("switch") ? optional("switchPortNeighbors", ids) : Promise.resolve([])),
        ],
        WIDTH,
        (work) => work(),
      );
      for (const [name, list] of [["uplinks", uplinks], ["switch ports", ports], ["switch ports' states", portStates], ["switch ports' neighbors", portNeighbors]] as const) {
        if (!list) options.log(`${scope.name}: the dashboard does not let this key read the ${name}.`);
      }
      const routed = [...new Set(devices.filter((item) => textOf(item.productType) === "appliance").map((item) => textOf(item.networkId)))];
      // An appliance with one network and no VLANs answers with an error that says so.
      const vlans = new Map(await eachOf(routed, WIDTH, async (network) => [network, (await optional("vlans", { network })) ?? []] as const));
      const clients = new Map<string, Json[]>();
      if (options.endpoints) {
        const wired = [...new Set(devices.map((item) => textOf(item.networkId)))];
        for (const [network, list] of await eachOf(wired, WIDTH, async (id) => [id, await optional("clients", { network: id }, { timespan: CLIENT_SECONDS })] as const)) {
          if (list) clients.set(network, list);
        }
      }
      const other = devices.filter((item) => !ROLES[textOf(item.productType)]).length;
      if (other > 0) options.log(`${scope.name}: ${other} camera${other === 1 ? "" : "s"}, sensors, or other devices that are no network devices were left out.`);
      return {
        devices: merakiDevices({ networks, devices, states: states ?? [], uplinks: uplinks ?? [], ports: ports ?? [], portStates: portStates ?? [], portNeighbors: portNeighbors ?? [], vlans, clients }),
        scopes: [...inScope],
      };
    },
  };
}

export type MerakiData = {
  networks: Json[];
  devices: Json[];
  states: Json[];
  uplinks: Json[];
  ports: Json[];
  portStates: Json[];
  portNeighbors: Json[];
  /** Appliance VLANs and clients, by network ID. */
  vlans: Map<string, Json[]>;
  clients: Map<string, Json[]>;
};

export function merakiDevices(data: MerakiData): ControllerDevice[] {
  const siteOf = new Map(data.networks.map((item) => [textOf(item.id), textOf(item.name)]));
  const bySerial = (list: Json[]) => new Map(list.map((item) => [textOf(item.serial), item]));
  const states = bySerial(data.states);
  const uplinks = bySerial(data.uplinks);
  const ports = bySerial(data.ports);
  const portStates = bySerial(data.portStates);
  const portNeighbors = bySerial(data.portNeighbors);

  const out = data.devices.flatMap((item): ControllerDevice[] => {
    const serial = textOf(item.serial);
    const type = textOf(item.productType);
    const role = ROLES[type];
    if (!serial || !role) return [];
    const network = textOf(item.networkId);
    const mac = macOf(item.mac);
    const model = textOf(item.model);
    const state = textOf(states.get(serial)?.status).toLowerCase();
    const wan = uplinks.get(serial);
    const pair = asObject(wan?.highAvailability);
    const spare = pair.enabled === true && textOf(pair.role).toLowerCase() === "spare";
    const vlans = type === "appliance" ? (data.vlans.get(network) ?? []) : [];
    const interfaces =
      type === "switch"
        ? switchPorts(ports.get(serial), portStates.get(serial))
        : [...uplinkPorts(wan), ...(spare ? [] : vlanInterfaces(vlans))];
    const lan = ipOf(item.lanIp) || interfaces.find((entry) => entry.name.startsWith("VLAN") && entry.ipv4[0])?.ipv4[0]?.address || "";
    const redundancy = haPair(serial, wan, data);
    return [
      {
        id: `meraki:${serial}`,
        scope: network,
        site: siteOf.get(network) ?? "",
        mac,
        // Alerting is online with a problem. Dormant has never been, or not for a week.
        online: state === "online" || state === "alerting",
        snapshot: emptySnapshot({
          ip: lan || interfaces.find((entry) => entry.ipv4[0])?.ipv4[0]?.address || "",
          sysName: textOf(item.name) || mac || serial,
          sysDescr: ["Cisco Meraki", model, firmwareOf(item.firmware)].filter(Boolean).join(" "),
          model,
          serial,
          interfaces,
          vlans: vlans.flatMap((vlan): VlanSnapshot[] => (isVlanId(numberOf(vlan.id)) ? [{ id: numberOf(vlan.id)!, name: textOf(vlan.name) }] : [])),
          ...(type === "appliance" && wan ? { redundancy: { items: redundancy, unanswered: [] } } : {}),
        }),
        identity: { vendor: "Cisco Meraki", platform: "Meraki", osVersion: firmwareOf(item.firmware), role, enterprise: null, model },
        clients: [],
      },
    ];
  });

  const devices = new Map(out.map((device) => [device.snapshot.serial, device]));
  const find = finder(out);
  for (const device of out) {
    device.snapshot.neighbors = asList(portNeighbors.get(device.snapshot.serial)?.ports).flatMap((entry) => neighborsOf(device, entry, find));
  }
  for (const list of data.clients.values()) {
    for (const client of list) {
      const device = devices.get(textOf(client.recentDeviceSerial));
      const portId = textOf(client.switchport);
      const mac = macOf(client.mac);
      if (!device || !portId || !mac || textOf(client.recentDeviceConnection).toLowerCase() !== "wired" || find.mac(mac)) continue;
      const vlan = numberOf(client.vlan);
      device.clients.push({ mac, ips: [ipOf(client.ip), ipOf(client.ip6)].filter(Boolean), interface: portName(portId), vlan: isVlanId(vlan) ? vlan : 0 });
    }
  }
  return out;
}

/** `wireless-25-14` is version 25.14; `Not running configured version` is none. */
function firmwareOf(value: unknown): string {
  const text = textOf(value);
  const [, major, rest = ""] = /^[a-z][a-z-]*?-(\d+)((?:-\d+)*)$/i.exec(text) ?? [];
  return major ? `${major}${rest.replaceAll("-", ".")}` : /\d/.test(text) ? text : "";
}

/** `Port 7` for `7`. A stack's or a module's port keeps its own name, such as `1_MA-MOD-4X10G_1`. */
const portName = (id: string): string => (/^\d+$/.test(id) ? `Port ${id}` : id);

/** `10 Gbps` is 10000. */
function speedOf(value: unknown): number | null {
  const [, amount, unit = ""] = /^(\d+(?:\.\d+)?)\s*([GM])bps/i.exec(textOf(value)) ?? [];
  return amount ? Number(amount) * (unit.toUpperCase() === "G" ? 1000 : 1) : null;
}

function switchPorts(config: Json | undefined, states: Json | undefined): InterfaceSnapshot[] {
  const state = new Map(asList(states?.ports).map((entry) => [textOf(entry.portId), entry]));
  const settings = new Map(asList(config?.ports).map((entry) => [textOf(entry.portId), entry]));
  const ids = [...new Set([...settings.keys(), ...state.keys()])].filter(Boolean);
  return ids.map((id, i) => {
    const entry = settings.get(id) ?? {};
    const now = state.get(id);
    const up = textOf(now?.status).toLowerCase() === "connected";
    const enabled = entry.enabled ?? now?.enabled;
    const vlan = numberOf(entry.vlan);
    const type = textOf(entry.type);
    const allowed = textOf(entry.allowedVlans, 2000);
    const trunkVlans = allowed.toLowerCase() === "all" ? null : (parseVlanList(allowed) ?? null);
    return port(i + 1, portName(id), {
      alias: textOf(entry.name),
      adminStatus: enabled === undefined ? "" : enabled === true ? "up" : "down",
      operStatus: now ? (up ? "up" : "down") : "",
      speedMbps: up ? speedOf(now?.speed) : null,
      ...(type === "access" ? { switchport: { mode: "access", accessVlan: isVlanId(vlan) ? vlan : null, nativeVlan: null, trunkVlans: null } } : {}),
      ...(type === "trunk" ? { switchport: { mode: "trunk", accessVlan: null, nativeVlan: isVlanId(vlan) ? vlan : null, trunkVlans: trunkVlans && normalizeVlanList(trunkVlans) } } : {}),
    });
  });
}

/** WAN ports and cellular uplinks. The dashboard gives an address and no mask, so it stands for itself. */
function uplinkPorts(status: Json | undefined): InterfaceSnapshot[] {
  return asList(status?.uplinks).flatMap((uplink, i) => {
    const name = textOf(uplink.interface);
    const ip = ipOf(uplink.ip);
    const state = textOf(uplink.status).toLowerCase();
    if (!name || (state === "not connected" && !ip)) return [];
    return [port(i + 1, name, { operStatus: state === "active" || state === "ready" ? "up" : "down", ipv4: ip && !ip.includes(":") ? [{ address: ip, prefix: 32 }] : [], mtu: numberOf(uplink.mtu) })];
  });
}

/** An appliance's VLANs, each with the appliance's address in it. */
function vlanInterfaces(vlans: Json[]): InterfaceSnapshot[] {
  return vlans.flatMap((vlan) => {
    const id = numberOf(vlan.id);
    const address = ipOf(vlan.applianceIp);
    const prefix = numberOf(textOf(vlan.subnet).split("/")[1]);
    if (!isVlanId(id)) return [];
    const v6 = asList(asObject(vlan.ipv6).prefixAssignments).flatMap((entry) => {
      const own = ipOf(entry.staticApplianceIp6);
      const bits = numberOf(textOf(entry.staticPrefix).split("/")[1]);
      return own && bits !== null ? [{ address: own, prefix: bits }] : [];
    });
    return [port(10_000 + id, `VLAN ${id}`, { alias: textOf(vlan.name), ipv4: address && prefix !== null ? [{ address, prefix }] : [], ipv6: v6, vrf: textOf(asObject(vlan.vrf).name) })];
  });
}

/** A warm spare pair: which of the two this appliance is, and the other. */
function haPair(serial: string, status: Json | undefined, data: MerakiData): RedundancySnapshot[] {
  const pair = asObject(status?.highAvailability);
  const role = textOf(pair.role).toLowerCase();
  if (pair.enabled !== true || (role !== "primary" && role !== "spare")) return [];
  const network = textOf(status?.networkId);
  const others = data.uplinks.filter((item) => textOf(item.networkId) === network && textOf(item.serial) !== serial && asObject(item.highAvailability).enabled === true);
  return [
    {
      kind: "ha",
      interface: "",
      group: null,
      addresses: [],
      // The role is the one configured. The dashboard does not say here which of the two carries the traffic now.
      role: "",
      state: "",
      priority: null,
      unit: role === "primary" ? "primary" : "secondary",
      mode: "warm spare",
      peers: others.map((item) => ({ name: textOf(data.devices.find((device) => textOf(device.serial) === textOf(item.serial))?.name), serial: textOf(item.serial), address: "", state: "" })),
    },
  ];
}

type Finder = { mac(mac: string): ControllerDevice | undefined; name(name: string): ControllerDevice | undefined };

/** The organization's devices by MAC address, and by the names they go by in LLDP and CDP. */
function finder(devices: ControllerDevice[]): Finder {
  const byMac = new Map(devices.filter((device) => device.mac).map((device) => [device.mac, device]));
  const byName = new Map<string, ControllerDevice | undefined>();
  for (const device of devices) {
    const { sysName, model } = device.snapshot;
    // A Meraki device calls itself `MS120-8 - Name`, some with Meraki before it.
    for (const name of new Set([sysName, `${model} - ${sysName}`, `Meraki ${model} - ${sysName}`].map((text) => text.toLowerCase()))) {
      // A name two devices have names neither.
      byName.set(name, byName.has(name) ? undefined : device);
    }
  }
  return { mac: (mac) => byMac.get(mac), name: (name) => byName.get(name.toLowerCase()) };
}

/** The name and value pairs of one protocol on one port, by the name in lower case. */
function facts(list: unknown): Map<string, string> {
  return new Map(asList(list).map((entry) => [textOf(entry.name).toLowerCase().replace(/[^a-z]/g, ""), textOf(entry.value, 500)]));
}

function neighborsOf(device: ControllerDevice, entry: Json, find: Finder): NeighborSnapshot[] {
  const local = portName(textOf(entry.portId));
  if (!textOf(entry.portId)) return [];
  const lldp = facts(entry.lldp);
  const cdp = facts(entry.cdp);
  const read = (protocol: "cdp" | "lldp", from: Map<string, string>): NeighborSnapshot[] => {
    const any = (...keys: string[]) => keys.map((key) => from.get(key)).find(Boolean) ?? "";
    const name = any("systemname", "deviceid", "sysname");
    const chassis = any("chassisid");
    const mac = macOf(chassis) || macOf(name);
    const known = (mac && find.mac(mac)) || find.name(name);
    if (known === device || (!name && !chassis)) return [];
    const far = any("portid", "portdescription");
    return [
      neighbor(protocol, local, {
        remoteName: known ? known.snapshot.sysName : mac === macOf(name) && mac ? "" : name,
        remoteInterface: known ? portName(far.replace(/^port\s+(?=\d+$)/i, "")) : far,
        remotePlatform: known ? ["Meraki", known.snapshot.model].filter(Boolean).join(" ") : any("platform", "systemdescription"),
        remoteIp: ipOf(any("managementaddress", "address")),
        remoteChassisId: known?.mac || mac || chassis,
        remoteCapabilities: any("systemcapabilities", "capabilities"),
        ...(known ? { remoteControllerId: known.id } : {}),
      }),
    ];
  };
  // Both name the same neighbor: LLDP, which Meraki devices speak among themselves.
  const found = read("lldp", lldp);
  return found.length > 0 ? found : read("cdp", cdp);
}
