// OpenConfig over gNMI (#156): what a gNMI Get answers, as the neutral model's DeviceSnapshot. Devices answer the
// same paths in different shapes: Arista and Nokia send one update at /interfaces whose value holds every interface,
// Cisco and Juniper often one update per keyed path (/interfaces/interface[name=…]/state). mergeUpdates puts every
// update into one tree by its path, with YANG module prefixes taken off the keys, so each reader below sees one shape.
import type { GnmiCapabilities, GnmiUpdate } from "./gnmi.js";
import { parseGnmiPath } from "./gnmi.js";
import type { RedundancySnapshot } from "./redundancy.js";
import type { ArpEntry, FdbEntry, ComponentClass, ComponentSnapshot, DeviceSnapshot, InterfaceSnapshot, NeighborSnapshot, RoutingPeerSnapshot } from "./collect.js";
import { canonicalIp, ipFamily, isLocalOnly, normalizeMac } from "./ip.js";
import { isVlanId, type Switchport, type VlanSnapshot } from "./vlans.js";

/** The paths a gNMI poll reads, each in a Get of its own, so one a device lacks does not cost the others. */
export const OPENCONFIG_PATHS = ["/system/state", "/interfaces", "/lldp", "/network-instances", "/components"] as const;
export type OpenConfigPath = (typeof OPENCONFIG_PATHS)[number];

type Tree = Record<string, unknown>;

// --- The tree -------------------------------------------------------------------------------------------------

/** "openconfig-interfaces:interface" → "interface". Keys only: a value such as a MAC address keeps its colons. */
const localName = (key: string) => key.replace(/^[A-Za-z_][\w.-]*:/, "");

/** Names that reach an object's prototype. No YANG node or key has one, so an answer that does is not data. */
const UNSAFE_NAMES = new Set(["__proto__", "constructor", "prototype"]);

/** A JSON value with the module prefixes taken off every object key. */
export function stripPrefixes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripPrefixes);
  if (value && typeof value === "object") {
    const out: Tree = {};
    for (const [key, inner] of Object.entries(value as Tree)) {
      const name = localName(key);
      if (UNSAFE_NAMES.has(name)) continue;
      out[name] = Object.hasOwn(out, name) ? merge(out[name], stripPrefixes(inner)) : stripPrefixes(inner);
    }
    return out;
  }
  return value;
}

const isObject = (value: unknown): value is Tree => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** Whether a list entry is the one these keys name: by its own leaves, or by its config or state container. */
function keyed(item: unknown, keys: Record<string, string>): boolean {
  if (!isObject(item)) return false;
  return Object.entries(keys).every(([name, value]) =>
    [item[name], (item.config as Tree | undefined)?.[name], (item.state as Tree | undefined)?.[name]].some((leaf) => leaf !== undefined && String(leaf) === value),
  );
}

function merge(into: unknown, value: unknown): unknown {
  if (isObject(into) && isObject(value)) {
    for (const [key, inner] of Object.entries(value)) {
      // UNSAFE_NAMES, spelled out: this is the one place a key from a device is written into an object that exists.
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      into[key] = Object.hasOwn(into, key) ? merge(into[key], inner) : inner;
    }
    return into;
  }
  if (Array.isArray(into) && Array.isArray(value)) return [...into, ...value];
  return value;
}

/** Every update merged into one tree by its path. A value at a keyed path lands in that entry of the list. */
export function mergeUpdates(updates: GnmiUpdate[]): Tree {
  const root: Tree = {};
  for (const update of updates) {
    const elems = parseGnmiPath(update.path).map((elem) => ({ name: localName(elem.name), key: elem.key }));
    // A device names these paths. One that would reach a prototype is left out whole.
    if (elems.some((elem) => UNSAFE_NAMES.has(elem.name) || Object.keys(elem.key).some((name) => UNSAFE_NAMES.has(name)))) continue;
    let node: Tree = root;
    let value = stripPrefixes(update.value);
    // A value whose single key repeats the path's last element (/system/state answered as {"state": {...}}) is unwrapped.
    const last = elems.at(-1);
    if (last && isObject(value) && Object.keys(value).length === 1 && Object.hasOwn(value, last.name) && Object.keys(last.key).length === 0) value = value[last.name];
    elems.forEach((elem, index) => {
      const final = index === elems.length - 1;
      if (Object.keys(elem.key).length > 0) {
        const list = Array.isArray(node[elem.name]) ? (node[elem.name] as unknown[]) : (node[elem.name] = []) as unknown[];
        let entry = list.find((item) => keyed(item, elem.key)) as Tree | undefined;
        if (!entry) {
          entry = { ...elem.key };
          list.push(entry);
        }
        if (final) merge(entry, value);
        node = entry;
        return;
      }
      if (final) {
        node[elem.name] = Object.hasOwn(node, elem.name) ? merge(node[elem.name], value) : value;
        return;
      }
      if (!isObject(node[elem.name])) node[elem.name] = {};
      node = node[elem.name] as Tree;
    });
    if (elems.length === 0 && isObject(value)) merge(root, value);
  }
  return root;
}

// --- Leaves ---------------------------------------------------------------------------------------------------

const obj = (value: unknown): Tree => (isObject(value) ? value : {});
const list = (value: unknown): Tree[] => (Array.isArray(value) ? value.filter(isObject) : isObject(value) ? [value] : []);
/** A leaf from state, else from config, else from the entry itself. */
function leaf(entry: Tree, name: string): unknown {
  for (const source of [obj(entry.state), obj(entry.config), entry]) if (source[name] !== undefined && source[name] !== null) return source[name];
  return undefined;
}
const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value));
function num(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}
/** An identityref as its local name: "openconfig-platform-types:CHASSIS" → "CHASSIS". */
const identity = (value: unknown): string => text(value).replace(/^[A-Za-z_][\w.-]*:(?=[A-Za-z0-9_]+$)/, "");

// --- System ---------------------------------------------------------------------------------------------------

export type GnmiIdentity = { vendor: string; platform: string; osVersion: string; role: string };

const PLATFORMS: { test: RegExp; vendor: string; platform: string; role: string }[] = [
  { test: /^arista-|Arista Networks/i, vendor: "Arista", platform: "Arista EOS", role: "switch" },
  { test: /^Cisco-IOS-XR-/, vendor: "Cisco", platform: "Cisco IOS-XR", role: "router" },
  { test: /^Cisco-IOS-XE-/, vendor: "Cisco", platform: "Cisco IOS-XE", role: "" },
  { test: /^Cisco-NX-OS-/, vendor: "Cisco", platform: "Cisco NX-OS", role: "switch" },
  { test: /^junos-|^jnx-|Juniper Networks/i, vendor: "Juniper", platform: "Junos", role: "" },
  { test: /^srl_nokia-|SR Linux/i, vendor: "Nokia", platform: "Nokia SR Linux", role: "switch" },
  { test: /^nokia-|Nokia/i, vendor: "Nokia", platform: "Nokia SR OS", role: "router" },
];

/** The vendor and platform the device's own YANG models name, and the software version /system/state reports. */
export function identifyGnmi(capabilities: GnmiCapabilities | null, tree: Tree): GnmiIdentity {
  const words = (capabilities?.models ?? []).flatMap((model) => [model.name, model.organization]);
  for (const component of list(obj(tree.components).component)) words.push(text(leaf(component, "mfg-name")));
  const found = PLATFORMS.find((entry) => words.some((word) => entry.test.test(word)));
  const state = obj(obj(tree.system).state);
  return { vendor: found?.vendor ?? "", platform: found?.platform ?? "", osVersion: text(state["software-version"]), role: found?.role ?? "" };
}

// --- Interfaces -----------------------------------------------------------------------------------------------

const IF_TYPES: Record<string, number> = { ethernetCsmacd: 6, softwareLoopback: 24, ieee8023adLag: 161, l3ipvlan: 136, propVirtual: 53, tunnel: 131, other: 1 };
const SPEEDS: Record<string, number> = {
  SPEED_10MB: 10, SPEED_100MB: 100, SPEED_1GB: 1000, SPEED_2500MB: 2500, SPEED_5GB: 5000, SPEED_10GB: 10000, SPEED_25GB: 25000,
  SPEED_40GB: 40000, SPEED_50GB: 50000, SPEED_100GB: 100000, SPEED_200GB: 200000, SPEED_400GB: 400000, SPEED_800GB: 800000,
};

/** trunk-vlans as numbers: 10, "20", or a range "30..32" (OpenConfig's form). null for every VLAN. */
function vlanIds(value: unknown): number[] | null {
  const ids = new Set<number>();
  for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
    const range = /^(\d+)\.\.(\d+)$/.exec(text(item));
    if (range) {
      const [from, to] = [Number(range[1]), Number(range[2])];
      if (from === 1 && to === 4094) return null;
      for (let id = from; id <= to && id - from < 4094; id += 1) if (isVlanId(id)) ids.add(id);
    } else if (isVlanId(num(item))) ids.add(num(item)!);
  }
  return [...ids].sort((a, b) => a - b);
}

function switchportOf(container: Tree): Switchport | undefined {
  const switched = obj(container["switched-vlan"]);
  if (Object.keys(switched).length === 0) return undefined;
  const mode = identity(leaf(switched, "interface-mode")).toUpperCase();
  if (mode === "ACCESS") return { mode: "access", accessVlan: num(leaf(switched, "access-vlan")), nativeVlan: null, trunkVlans: [] };
  if (mode === "TRUNK") {
    const trunk = leaf(switched, "trunk-vlans");
    return { mode: "trunk", accessVlan: null, nativeVlan: num(leaf(switched, "native-vlan")), trunkVlans: trunk === undefined ? null : vlanIds(trunk) };
  }
  return undefined;
}

function addresses(container: unknown): { address: string; prefix: number }[] {
  return list(obj(container).addresses ? obj(obj(container).addresses).address : undefined)
    .map((entry) => ({ address: canonicalIp(text(leaf(entry, "ip"))), prefix: num(leaf(entry, "prefix-length")) ?? 0 }))
    .filter((entry) => entry.address && ipFamily(entry.address) !== 0);
}

/** /interfaces as interface snapshots: a subinterface other than index 0 is an interface of its own, as IF-MIB lists it. */
export function interfacesOf(tree: Tree): InterfaceSnapshot[] {
  const out: InterfaceSnapshot[] = [];
  const used = new Set<number>();
  const pending: InterfaceSnapshot[] = [];
  for (const entry of list(obj(tree.interfaces).interface)) {
    const name = text(leaf(entry, "name"));
    if (!name) continue;
    const ethernet = obj(entry.ethernet);
    const aggregation = obj(entry.aggregation);
    const state = obj(entry.state);
    const speed = SPEEDS[identity(leaf(ethernet, "negotiated-port-speed"))] ?? SPEEDS[identity(leaf(ethernet, "port-speed"))] ?? null;
    const operStatus = identity(state["oper-status"]).toLowerCase();
    const enabled = leaf(entry, "enabled");
    const subinterfaces = list(obj(entry.subinterfaces).subinterface);
    const base = subinterfaces.find((sub) => num(leaf(sub, "index")) === 0);
    // A VLAN's own interface has its addresses in routed-vlan, not in a subinterface.
    const routed = obj(entry["routed-vlan"]);
    const snapshot: InterfaceSnapshot = {
      ifIndex: num(state.ifindex) ?? 0,
      name,
      descr: name,
      alias: text(leaf(entry, "description")),
      type: IF_TYPES[identity(leaf(entry, "type"))] ?? null,
      mtu: num(leaf(entry, "mtu")),
      speedMbps: speed ?? (num(state.speed) !== null ? num(state.speed)! : null),
      mac: normalizeMac(text(leaf(ethernet, "mac-address") ?? leaf(ethernet, "hw-mac-address") ?? state["hardware-address"])),
      adminStatus: enabled === false || text(state["admin-status"]).toUpperCase() === "DOWN" ? "down" : "up",
      operStatus: operStatus === "lower_layer_down" ? "lowerLayerDown" : operStatus === "not_present" ? "notPresent" : operStatus || "unknown",
      ipv4: [...(base ? addresses(base.ipv4) : []), ...addresses(routed.ipv4)],
      ipv6: [...(base ? addresses(base.ipv6) : []), ...addresses(routed.ipv6)],
    };
    const aggregate = text(leaf(ethernet, "aggregate-id"));
    if (aggregate) snapshot.memberOf = aggregate;
    const port = switchportOf(ethernet) ?? switchportOf(aggregation);
    if (port) snapshot.switchport = port;
    pending.push(snapshot);
    for (const sub of subinterfaces) {
      const index = num(leaf(sub, "index"));
      if (index === null || index === 0) continue;
      const subState = obj(sub.state);
      pending.push({
        ifIndex: num(subState.ifindex) ?? 0,
        name: text(subState.name) || `${name}.${index}`,
        descr: text(subState.name) || `${name}.${index}`,
        alias: text(leaf(sub, "description")),
        type: 136,
        mtu: snapshot.mtu,
        speedMbps: null,
        mac: "",
        adminStatus: leaf(sub, "enabled") === false ? "down" : "up",
        operStatus: identity(subState["oper-status"]).toLowerCase() || snapshot.operStatus,
        ipv4: addresses(sub.ipv4),
        ipv6: addresses(sub.ipv6),
      });
    }
  }
  for (const item of pending) if (item.ifIndex > 0) used.add(item.ifIndex);
  // A device that reports no ifindex gets a number for each, after any it reported, so each stays its own interface.
  let next = Math.max(0, ...used) + 1;
  for (const item of pending) {
    if (item.ifIndex <= 0 || out.some((seen) => seen.ifIndex === item.ifIndex)) item.ifIndex = next++;
    out.push(item);
  }
  return out;
}

/** Each interface's IP containers, with the name interfacesOf gives it: the interface's own, a subinterface's, and a VLAN interface's. */
function* ipContainers(tree: Tree): Generator<{ name: string; ip: Tree }> {
  for (const entry of list(obj(tree.interfaces).interface)) {
    const name = text(leaf(entry, "name"));
    if (!name) continue;
    for (const sub of list(obj(entry.subinterfaces).subinterface)) {
      const index = num(leaf(sub, "index"));
      if (index === null) continue;
      for (const family of ["ipv4", "ipv6"]) yield { name: index === 0 ? name : text(obj(sub.state).name) || `${name}.${index}`, ip: obj(sub[family]) };
    }
    for (const family of ["ipv4", "ipv6"]) yield { name, ip: obj(obj(entry["routed-vlan"])[family]) };
  }
}

/** The ARP table and the IPv6 neighbors (#304). Link-local addresses are left out, as over SNMP. */
export function addressTableOf(tree: Tree): ArpEntry[] {
  const out: ArpEntry[] = [];
  for (const { name, ip } of ipContainers(tree)) {
    for (const neighbor of list(obj(ip.neighbors).neighbor)) {
      const address = canonicalIp(text(leaf(neighbor, "ip")));
      const mac = normalizeMac(text(leaf(neighbor, "link-layer-address")));
      if (mac && ipFamily(address) !== 0 && !isLocalOnly(address)) out.push({ ip: address, mac, interface: name });
    }
  }
  return out;
}

/**
 * VRRP groups (#304), one for each virtual router ID on an interface. OpenConfig has the shared addresses and the
 * priority, and no word for which router is the master now, so the role stays unknown.
 */
export function vrrpOf(tree: Tree): RedundancySnapshot[] {
  const groups = new Map<string, RedundancySnapshot>();
  for (const { name, ip } of ipContainers(tree)) {
    for (const address of list(obj(ip.addresses).address)) {
      for (const entry of list(obj(address.vrrp)["vrrp-group"])) {
        const group = num(leaf(entry, "virtual-router-id"));
        if (group === null) continue;
        const shared = [leaf(entry, "virtual-address")].flat().map((value) => canonicalIp(text(value))).filter((value) => ipFamily(value) !== 0);
        const family = ipFamily(shared[0] ?? text(leaf(address, "ip")));
        const key = `${name} ${group} ${family}`;
        const known = groups.get(key);
        if (known) known.addresses = [...new Set([...known.addresses, ...shared])];
        else groups.set(key, { kind: "vrrp", interface: name, group, addresses: [...new Set(shared)], role: "", state: "", priority: num(leaf(entry, "current-priority")) ?? num(leaf(entry, "priority")), unit: "", mode: "", peers: [] });
      }
    }
  }
  return [...groups.values()];
}

// --- LLDP -----------------------------------------------------------------------------------------------------

const CAPABILITY_NAMES: Record<string, string> = {
  MAC_BRIDGE: "Bridge", ROUTER: "Router", WLAN_ACCESS_POINT: "WLAN Access Point", TELEPHONE: "Telephone", STATION_ONLY: "Station",
  REPEATER: "Repeater", DOCSIS_CABLE_DEVICE: "DOCSIS", OTHER: "Other", C_VLAN: "C-VLAN", S_VLAN: "S-VLAN", TWO_PORT_MAC_RELAY: "TPMR",
};

export function lldpNeighborsOf(tree: Tree): NeighborSnapshot[] {
  const out: NeighborSnapshot[] = [];
  for (const port of list(obj(obj(tree.lldp).interfaces).interface)) {
    const local = text(leaf(port, "name"));
    for (const neighbor of list(obj(port.neighbors).neighbor)) {
      const capabilities = list(obj(neighbor.capabilities).capability)
        .filter((capability) => leaf(capability, "enabled") !== false)
        .map((capability) => CAPABILITY_NAMES[identity(leaf(capability, "name"))] ?? identity(leaf(capability, "name")))
        .filter(Boolean);
      const address = canonicalIp(text(leaf(neighbor, "management-address")));
      out.push({
        protocol: "lldp",
        source: "gnmi",
        localInterface: local,
        remoteName: text(leaf(neighbor, "system-name")),
        remoteInterface: text(leaf(neighbor, "port-id")) || text(leaf(neighbor, "port-description")),
        remotePlatform: text(leaf(neighbor, "system-description")).replace(/\s+/g, " ").trim().slice(0, 255),
        remoteIp: address && ipFamily(address) !== 0 ? address : "",
        remoteChassisId: text(leaf(neighbor, "chassis-id")),
        remoteCapabilities: capabilities.join(", "),
      });
    }
  }
  return out;
}

// --- Network instances ----------------------------------------------------------------------------------------

export type InstanceReading = { vrfs: Map<string, string>; vlans: VlanSnapshot[]; peers: RoutingPeerSnapshot[] };

const BGP_STATES: Record<string, string> = {
  IDLE: "Idle", CONNECT: "Connect", ACTIVE: "Active", OPENSENT: "OpenSent", OPENCONFIRM: "OpenConfirm", ESTABLISHED: "Established",
};
const ISIS_STATES: Record<string, string> = { UP: "Up", DOWN: "Down", INIT: "Initializing", INITIALIZING: "Initializing", FAILED: "Failed" };

/** The system ID in a NET, whose last byte is the selector: 49.0001.1920.0000.2031.00 → 1920.0000.2031. */
const systemIdOfNet = (net: string): string => /([0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4})\.[0-9a-f]{2}$/i.exec(net)?.[1]?.toLowerCase() ?? "";

/** The MAC addresses a switch learned (#304), from each instance's fdb. The interface is in interface-ref, under state or config. */
export function forwardingOf(tree: Tree, interfaces: InterfaceSnapshot[]): FdbEntry[] {
  const known = new Set(interfaces.map((item) => item.name));
  const out: FdbEntry[] = [];
  for (const instance of list(obj(tree["network-instances"])["network-instance"])) {
    for (const entry of list(obj(obj(obj(instance.fdb)["mac-table"]).entries).entry)) {
      const mac = normalizeMac(text(leaf(entry, "mac-address")));
      const reference = obj(obj(entry.interface)["interface-ref"]);
      const name = text(leaf(reference, "interface"));
      if (!mac || !known.has(name) || identity(leaf(entry, "entry-type")).toUpperCase() === "STATIC") continue;
      const vlan = num(leaf(entry, "vlan"));
      out.push({ mac, interface: name, vlan: isVlanId(vlan) ? vlan : 0 });
    }
  }
  return out;
}

const OSPF_STATES: Record<string, string> = {
  DOWN: "Down", ATTEMPT: "Attempt", INIT: "Init", TWO_WAY: "2-Way", EXSTART: "ExStart", EXCHANGE: "Exchange", LOADING: "Loading", FULL: "Full",
};

/** VRFs (interface → VRF), VLANs, and BGP, OSPF, and IS-IS neighbors, from /network-instances. */
export function instancesOf(tree: Tree): InstanceReading {
  const vrfs = new Map<string, string>();
  const vlans = new Map<number, string>();
  const peers: RoutingPeerSnapshot[] = [];
  for (const instance of list(obj(tree["network-instances"])["network-instance"])) {
    const name = text(leaf(instance, "name"));
    const type = identity(leaf(instance, "type")).toUpperCase();
    const isDefault = type === "DEFAULT_INSTANCE" || name.toLowerCase() === "default";
    const vrf = isDefault ? "" : name;
    if (type === "L3VRF" && name) {
      for (const member of list(obj(instance.interfaces).interface)) {
        const ifName = text(leaf(member, "interface")) || text(leaf(member, "id"));
        const sub = num(leaf(member, "subinterface"));
        if (ifName) vrfs.set(sub && sub > 0 ? `${ifName}.${sub}` : ifName, name);
      }
    }
    for (const vlan of list(obj(instance.vlans).vlan)) {
      const id = num(leaf(vlan, "vlan-id"));
      if (isVlanId(id)) vlans.set(id, text(leaf(vlan, "name")) || vlans.get(id) || "");
    }
    for (const protocol of list(obj(instance.protocols).protocol)) {
      const kind = identity(leaf(protocol, "identifier")).toUpperCase();
      if (kind === "BGP") {
        const bgp = obj(protocol.bgp);
        const localId = text(leaf(obj(bgp.global), "router-id"));
        for (const neighbor of list(obj(bgp.neighbors).neighbor)) {
          const remote = canonicalIp(text(leaf(neighbor, "neighbor-address")));
          if (!remote) continue;
          const state = BGP_STATES[identity(leaf(neighbor, "session-state")).toUpperCase()] ?? text(leaf(neighbor, "session-state"));
          peers.push({
            protocol: "bgp",
            source: "gnmi",
            localInterface: "",
            localAddress: canonicalIp(text(leaf(obj(neighbor.transport), "local-address"))),
            remoteAddress: remote,
            remoteId: "",
            localId,
            remoteAs: num(leaf(neighbor, "peer-as")),
            state,
            up: state === "Established",
            vrf,
          });
        }
      }
      if (kind === "ISIS") {
        const isis = obj(protocol.isis);
        const nets = [leaf(obj(isis.global), "net")].flat().map((net) => systemIdOfNet(text(net)));
        const localId = nets.find(Boolean) ?? "";
        const found = new Map<string, RoutingPeerSnapshot>();
        for (const port of list(obj(isis.interfaces).interface)) {
          for (const level of list(obj(port.levels).level)) {
            for (const adjacency of list(obj(level.adjacencies).adjacency)) {
              const remoteId = text(leaf(adjacency, "system-id")).toLowerCase();
              const addressed = [leaf(adjacency, "neighbor-ipv4-address"), leaf(adjacency, "neighbor-ipv6-address")].map((value) => canonicalIp(text(value))).find((value) => ipFamily(value) !== 0 && !/^(?:0\.0\.0\.0|::)$/.test(value)) ?? "";
              if (!remoteId && !addressed) continue;
              const state = ISIS_STATES[identity(leaf(adjacency, "adjacency-state")).toUpperCase()] ?? text(leaf(adjacency, "adjacency-state"));
              const localInterface = text(leaf(port, "interface-id"));
              // Level 1 and level 2 on one circuit are two adjacencies with the same router.
              const key = `${localInterface} ${remoteId || addressed}`;
              if (found.get(key)?.up) continue;
              found.set(key, { protocol: "isis", source: "gnmi", localInterface, localAddress: "", remoteAddress: addressed, remoteId, localId, remoteAs: null, state, up: state === "Up", vrf });
            }
          }
        }
        peers.push(...found.values());
      }
      if (kind === "OSPF") {
        const ospf = obj(protocol.ospfv2);
        const localId = text(leaf(obj(ospf.global), "router-id"));
        for (const area of list(obj(ospf.areas).area)) {
          for (const port of list(obj(area.interfaces).interface)) {
            for (const neighbor of list(obj(port.neighbors).neighbor)) {
              const state = OSPF_STATES[identity(leaf(neighbor, "adjacency-state")).toUpperCase()] ?? text(leaf(neighbor, "adjacency-state"));
              peers.push({
                protocol: "ospf",
                source: "gnmi",
                localInterface: text(leaf(port, "id")),
                localAddress: "",
                remoteAddress: canonicalIp(text(leaf(neighbor, "neighbor-address"))),
                remoteId: text(leaf(neighbor, "router-id")),
                localId,
                remoteAs: null,
                state,
                up: state === "Full" || state === "2-Way",
                vrf,
              });
            }
          }
        }
      }
    }
  }
  return { vrfs, vlans: [...vlans].sort(([a], [b]) => a - b).map(([id, name]) => ({ id, name })), peers };
}

// --- Components -----------------------------------------------------------------------------------------------

const COMPONENT_CLASS: Record<string, ComponentClass> = {
  CHASSIS: "chassis", BACKPLANE: "backplane", LINECARD: "module", CONTROLLER_CARD: "module", FABRIC: "module", SUPERVISOR: "module",
  POWER_SUPPLY: "powerSupply", FAN: "fan", FAN_TRAY: "fan", SENSOR: "sensor", PORT: "port", TRANSCEIVER: "module", CPU: "cpu",
  STORAGE: "storageDrive", INTEGRATED_CIRCUIT: "other", OPERATING_SYSTEM: "other", CONTAINER: "container",
};

/** /components as the hardware inventory of #132. The chassis gives the device's model and serial number. */
export function componentsOf(tree: Tree): { components: ComponentSnapshot[]; model: string; serial: string } {
  const entries = list(obj(tree.components).component);
  const index = new Map<string, number>();
  entries.forEach((entry, position) => index.set(text(leaf(entry, "name")), position + 1));
  const components: ComponentSnapshot[] = [];
  let model = "";
  let serial = "";
  entries.forEach((entry, position) => {
    const kind = identity(leaf(entry, "type")).toUpperCase();
    const componentClass = COMPONENT_CLASS[kind] ?? "other";
    // The software image is a component in OpenConfig, but not hardware.
    if (kind === "OPERATING_SYSTEM" || kind === "OPERATING_SYSTEM_UPDATE" || kind === "BOOT_LOADER") return;
    const item: ComponentSnapshot = {
      index: position + 1,
      parent: index.get(text(leaf(entry, "parent"))) ?? 0,
      class: componentClass,
      position: num(leaf(entry, "location")),
      name: text(leaf(entry, "name")).slice(0, 255),
      descr: text(leaf(entry, "description")).slice(0, 255),
      model: text(leaf(entry, "part-no")).slice(0, 255),
      serial: text(leaf(entry, "serial-no")).slice(0, 255),
      hardwareRev: text(leaf(entry, "hardware-version")).slice(0, 255),
      firmwareRev: text(leaf(entry, "firmware-version")).slice(0, 255),
      softwareRev: text(leaf(entry, "software-version")).slice(0, 255),
      manufacturer: text(leaf(entry, "mfg-name")).slice(0, 255),
      fru: typeof leaf(entry, "removable") === "boolean" ? (leaf(entry, "removable") as boolean) : null,
    };
    components.push(item);
    if (componentClass === "chassis" && !model) {
      model = item.model;
      serial = item.serial;
    }
  });
  return { components, model, serial };
}

// --- The snapshot ---------------------------------------------------------------------------------------------

/** What a gNMI poll read, as the neutral model's snapshot, with the device's own words for its platform. */
export function snapshotFromGnmi(ip: string, tree: Tree, capabilities: GnmiCapabilities | null, reads: { arp: boolean; fdb: boolean } = { arp: false, fdb: false }): { snapshot: DeviceSnapshot; identity: GnmiIdentity } {
  const system = obj(obj(tree.system).state);
  const identityRead = identifyGnmi(capabilities, tree);
  const interfaces = interfacesOf(tree);
  const instances = instancesOf(tree);
  for (const item of interfaces) {
    const vrf = instances.vrfs.get(item.name);
    if (vrf) item.vrf = vrf;
  }
  const { components, model, serial } = componentsOf(tree);
  const bootNs = num(system["boot-time"]);
  const uptime = bootNs && bootNs > 0 ? Math.max(0, Math.round(Date.now() / 1000 - bootNs / 1e9)) : null;
  const hostname = text(system.hostname);
  const domain = text(system["domain-name"]);
  return {
    identity: identityRead,
    snapshot: {
      ip,
      sysName: hostname && domain && !hostname.includes(".") ? `${hostname}.${domain}` : hostname,
      sysDescr: [identityRead.platform, identityRead.osVersion].filter(Boolean).join(" ") || "Read over gNMI",
      sysObjectId: "",
      sysContact: "",
      sysLocation: "",
      sysServices: null,
      uptimeSeconds: uptime,
      model,
      serial,
      components,
      interfaces,
      neighbors: lldpNeighborsOf(tree),
      routingPeers: instances.peers,
      arp: reads.arp ? addressTableOf(tree) : [],
      vlans: instances.vlans,
      // Only for a network that collects endpoints, and only when the device answered for its instances.
      ...(reads.fdb && tree["network-instances"] ? { fdb: forwardingOf(tree, interfaces) } : {}),
      ...(tree.interfaces ? { redundancy: { items: vrrpOf(tree), unanswered: ["hsrp", "ha", "mlag"] } } : {}),
    },
  };
}
