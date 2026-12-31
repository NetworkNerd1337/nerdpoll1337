import type { InterfaceSnapshot } from "../discovery/collect.js";
import { isVlanId } from "../discovery/vlans.js";
import type { VirtualMachineNic, VirtualMachineSnapshot } from "../devices/virtualMachines.js";
import { ControllerError, type ControllerReader } from "./http.js";
import {
  asList,
  asObject,
  chooseNamed,
  eachOf,
  emptySnapshot,
  guestIps,
  ipOf,
  macOf,
  numberOf,
  optionally,
  pathOf,
  port,
  prefixOf,
  textOf,
  type ControllerApi,
  type ControllerDevice,
  type ControllerScope,
  type Json,
} from "./model.js";

/**
 * VMware vCenter (#308), by the VI JSON API that vCenter has from 8.0 Update
 * 1. Every call reads one property of one object: vCenter answers a property
 * that is not set with nothing. Only the sign-in is a POST (signIn.ts).
 */
const RELEASE = "/sdk/vim25/8.0.1.0";
export const VCENTER_CALLS = {
  content: `${RELEASE}/ServiceInstance/ServiceInstance/content`,
  children: `${RELEASE}/Folder/{id}/childEntity`,
  datacenterName: `${RELEASE}/Datacenter/{id}/name`,
  hostFolder: `${RELEASE}/Datacenter/{id}/hostFolder`,
  computeHosts: `${RELEASE}/ComputeResource/{id}/host`,
  clusterHosts: `${RELEASE}/ClusterComputeResource/{id}/host`,
  hostSummary: `${RELEASE}/HostSystem/{id}/summary`,
  hostManagers: `${RELEASE}/HostSystem/{id}/configManager`,
  hostNetwork: `${RELEASE}/HostNetworkSystem/{id}/networkInfo`,
  hostMachines: `${RELEASE}/HostSystem/{id}/vm`,
  machineConfig: `${RELEASE}/VirtualMachine/{id}/config`,
  machineGuest: `${RELEASE}/VirtualMachine/{id}/guest`,
  machineRuntime: `${RELEASE}/VirtualMachine/{id}/runtime`,
  portgroup: `${RELEASE}/DistributedVirtualPortgroup/{id}/config`,
} as const;

/** How many objects are read at the same time. */
const WIDTH = 8;

type Reference = { type: string; id: string };
const referenceOf = (value: unknown): Reference => ({ type: textOf(asObject(value).type), id: textOf(asObject(value).value) });
const referencesOf = (value: unknown): Reference[] => asList(value).map(referenceOf).filter((item) => item.id);

type Portgroup = { name: string; vlan: number };

export function vcenterApi(reader: ControllerReader): ControllerApi {
  const read = async (call: keyof typeof VCENTER_CALLS, id = ""): Promise<unknown> => (await reader.get(pathOf(VCENTER_CALLS[call], { id }))).data;
  /** Null for an object that was removed since it was listed, or that the user may not see. */
  const maybe = (call: keyof typeof VCENTER_CALLS, id: string) => optionally(() => read(call, id));

  let service: Promise<Json> | undefined;
  const content = () =>
    (service ??= read("content").then(asObject, (error: unknown) => {
      if (error instanceof ControllerError && error.status === 404) throw new ControllerError(`${error.message} NerdPoll reads vCenter 8.0 Update 1 and later.`, 404);
      throw error;
    }));

  /** Everything of a type in a folder and the folders in it. */
  const within = async (folder: Reference, types: string[]): Promise<Reference[]> => {
    const out: Reference[] = [];
    const done = new Set<string>();
    let level = [folder];
    while (level.length > 0) {
      for (const item of level) done.add(item.id);
      const children = (await eachOf(level, WIDTH, (item) => maybe("children", item.id))).flatMap(referencesOf);
      out.push(...children.filter((item) => types.includes(item.type)));
      level = children.filter((item) => item.type === "Folder" && !done.has(item.id));
    }
    return out;
  };

  const portgroups = new Map<string, Promise<Portgroup>>();
  /** A distributed port group, read once however many machines are on it. */
  const portgroupOf = (id: string): Promise<Portgroup> => {
    let found = portgroups.get(id);
    if (!found) {
      found = maybe("portgroup", id).then((value) => {
        const config = asObject(value);
        const vlan = numberOf(asObject(asObject(config.defaultPortConfig).vlan).vlanId);
        return { name: textOf(config.name), vlan: isVlanId(vlan) ? vlan : 0 };
      });
      portgroups.set(id, found);
    }
    return found;
  };

  const machineOf = async (instance: string, id: string, network: HostNetwork): Promise<VirtualMachineSnapshot | null> => {
    const [config, runtime] = [asObject(await maybe("machineConfig", id)), asObject(await maybe("machineRuntime", id))];
    // Of the configuration, only what is named here: extraConfig and vAppConfig can hold passwords.
    const name = textOf(config.name);
    if (!name || config.template === true) return null;
    const power = textOf(runtime.powerState);
    const guest = power === "poweredOn" ? asObject(await maybe("machineGuest", id)) : {};
    const ips = new Map<string, string[]>();
    for (const card of asList(guest.net)) {
      if (macOf(card.macAddress)) ips.set(macOf(card.macAddress), guestIps(Array.isArray(card.ipAddress) ? card.ipAddress : []));
    }
    const cards = asList(asObject(config.hardware).device).filter((item) => macOf(item.macAddress));
    const interfaces: VirtualMachineNic[] = [];
    for (const card of cards) {
      const backing = asObject(card.backing);
      const key = textOf(asObject(backing.port).portgroupKey);
      const group = key ? await portgroupOf(key) : (network.portgroups.get(textOf(backing.deviceName)) ?? { name: textOf(backing.deviceName), vlan: 0 });
      const mac = macOf(card.macAddress);
      const on = key ? network.switchById.get(textOf(asObject(backing.port).switchUuid)) : network.switchOf.get(group.name);
      interfaces.push({ name: textOf(asObject(card.deviceInfo).label), mac, ips: ips.get(mac) ?? [], network: group.name, vlan: group.vlan, uplink: on?.uplink ?? "" });
    }
    return {
      id: `vcenter:${instance}:${id}`,
      name,
      kind: "vm",
      status: power === "poweredOn" ? "up" : power === "poweredOff" || power === "suspended" ? "down" : "",
      guestOs: textOf(config.guestFullName),
      hostName: textOf(guest.hostName),
      interfaces,
    };
  };

  return {
    /** The datacenters. */
    async scopes() {
      const root = referenceOf((await content()).rootFolder);
      const found = root.id ? await within(root, ["Datacenter"]) : [];
      const named = await eachOf(found, WIDTH, async ({ id }): Promise<ControllerScope> => ({ id, name: textOf(await maybe("datacenterName", id)) || id, aliases: [] }));
      return named.sort((a, b) => a.name.localeCompare(b.name));
    },
    choose: async (lines, scopes) => chooseNamed(lines, scopes),

    async read(scope, options) {
      const instance = textOf(asObject((await content()).about).instanceUuid) || "vcenter";
      const folder = referenceOf(await read("hostFolder", scope.id));
      const compute = await within(folder, ["ComputeResource", "ClusterComputeResource"]);
      const hosts = (await eachOf(compute, WIDTH, (item) => maybe(item.type === "ClusterComputeResource" ? "clusterHosts" : "computeHosts", item.id))).flatMap(referencesOf);
      const devices: ControllerDevice[] = [];
      for (const { id } of hosts) {
        const summary = asObject(await maybe("hostSummary", id));
        const name = textOf(asObject(summary.config).name);
        if (!name) {
          options.log(`${scope.name}: the user cannot read the host ${id}.`);
          continue;
        }
        const system = referenceOf(asObject(await maybe("hostManagers", id)).networkSystem);
        const network = hostNetwork(system.id ? await maybe("hostNetwork", system.id) : null);
        const listed = referencesOf(await maybe("hostMachines", id));
        const machines = (await eachOf(listed, WIDTH, (item) => machineOf(instance, item.id, network))).filter((item) => item !== null);
        devices.push(esxiHost(`vcenter:${instance}:${id}`, scope, summary, network, machines));
      }
      return { devices, scopes: [scope.id] };
    },
  };
}

type VirtualSwitch = { name: string; uplink: string };
type HostNetwork = { interfaces: InterfaceSnapshot[]; portgroups: Map<string, Portgroup>; switchOf: Map<string, VirtualSwitch>; switchById: Map<string, VirtualSwitch>; ip: string };

/** A host's physical cards, its VMkernel interfaces with their addresses, and which card each port group leaves by. */
function hostNetwork(value: unknown): HostNetwork {
  const info = asObject(value);
  const cards = asList(info.pnic).filter((item) => textOf(item.device));
  const cardByKey = new Map(cards.map((item) => [textOf(item.key), textOf(item.device)]));
  const switched = (item: Json, name: string): VirtualSwitch => {
    const own = (Array.isArray(item.pnic) ? item.pnic : []).map((key) => cardByKey.get(textOf(key)) ?? "").filter(Boolean);
    return { name, uplink: own.length === 1 ? own[0]! : name };
  };
  const switches = new Map(asList(info.vswitch).map((item) => [textOf(item.name), switched(item, textOf(item.name))]));
  const switchById = new Map(asList(info.proxySwitch).map((item) => [textOf(item.dvsUuid), switched(item, textOf(item.dvsName))]));
  const portgroups = new Map<string, Portgroup>();
  const switchOf = new Map<string, VirtualSwitch>();
  for (const { spec } of asList(info.portgroup)) {
    const { name: rawName, vlanId, vswitchName } = asObject(spec);
    const name = textOf(rawName);
    const vlan = numberOf(vlanId);
    // 4095 passes every VLAN on to the machine.
    portgroups.set(name, { name, vlan: isVlanId(vlan) ? vlan : 0 });
    const on = switches.get(textOf(vswitchName));
    if (on) switchOf.set(name, on);
  }
  const interfaces: InterfaceSnapshot[] = [];
  for (const card of cards) {
    const speed = numberOf(asObject(card.linkSpeed).speedMb);
    // A card without a link has no speed.
    interfaces.push(port(interfaces.length + 1, textOf(card.device), { mac: macOf(card.mac), speedMbps: speed || null, adminStatus: "up", operStatus: speed ? "up" : "down" }));
  }
  let ip = "";
  for (const nic of asList(info.vnic)) {
    const spec = asObject(nic.spec);
    const address = asObject(spec.ip);
    const own = ipOf(address.ipAddress);
    const six = asList(asObject(address.ipV6Config).ipV6Address).flatMap((item) => (ipOf(item.ipAddress) ? [{ address: ipOf(item.ipAddress), prefix: numberOf(item.prefixLength) ?? 128 }] : []));
    if (!ip || textOf(nic.device) === "vmk0") ip = own || six[0]?.address || ip;
    interfaces.push(
      port(interfaces.length + 1, textOf(nic.device), {
        alias: textOf(nic.portgroup),
        mac: macOf(spec.mac),
        mtu: numberOf(spec.mtu),
        adminStatus: "up",
        operStatus: "up",
        ipv4: own ? [{ address: own, prefix: prefixOf(address.subnetMask) }] : [],
        ipv6: six,
      }),
    );
  }
  return { interfaces: interfaces.filter((item) => item.name), portgroups, switchOf, switchById, ip };
}

function esxiHost(id: string, scope: ControllerScope, summary: Json, network: HostNetwork, virtualMachines: VirtualMachineSnapshot[]): ControllerDevice {
  const config = asObject(summary.config);
  const product = asObject(config.product);
  const hardware = asObject(summary.hardware);
  const runtime = asObject(summary.runtime);
  const model = textOf(hardware.model);
  // A server's serial number is among its other identities, as a service or serial number tag.
  const tags = new Map(asList(hardware.otherIdentifyingInfo).map((item) => [textOf(asObject(item.identifierType).key), textOf(item.identifierValue)]));
  const serial = tags.get("SerialNumberTag") || tags.get("ServiceTag") || "";
  const version = textOf(product.version);
  return {
    id,
    scope: scope.id,
    site: scope.name,
    mac: network.interfaces.find((item) => item.mac)?.mac ?? "",
    online: textOf(runtime.connectionState) === "connected" && textOf(runtime.powerState) !== "poweredOff",
    noun: "host",
    snapshot: emptySnapshot({
      ip: network.ip,
      sysName: textOf(config.name),
      sysDescr: textOf(product.fullName, 1000),
      model,
      serial: /^(none|unknown|to be filled.*|default string|0+|n\/a)$/i.test(serial) ? "" : serial,
      uptimeSeconds: numberOf(asObject(summary.quickStats).uptime),
      interfaces: network.interfaces,
      virtualMachines,
    }),
    identity: { vendor: "VMware", platform: "VMware ESXi", osVersion: version, role: "server", enterprise: null, model },
    clients: [],
  };
}
