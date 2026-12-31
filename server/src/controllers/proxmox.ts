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
 * Proxmox VE (#308), by its own API with an API token. Any node of a cluster
 * answers for all of them. Every call here is a GET, and the role PVEAuditor
 * is enough.
 */
export const PROXMOX_CALLS = {
  cluster: "/api2/json/cluster/status",
  machines: "/api2/json/cluster/resources",
  nodes: "/api2/json/nodes",
  status: "/api2/json/nodes/{node}/status",
  network: "/api2/json/nodes/{node}/network",
  machineConfig: "/api2/json/nodes/{node}/qemu/{vmid}/config",
  machineAddresses: "/api2/json/nodes/{node}/qemu/{vmid}/agent/network-get-interfaces",
  containerConfig: "/api2/json/nodes/{node}/lxc/{vmid}/config",
  containerAddresses: "/api2/json/nodes/{node}/lxc/{vmid}/interfaces",
} as const;

const WIDTH = 6;

type Cluster = { name: string; members: Json[]; nodes: Json[]; machines: Json[] };

/** credentialId: two clusters can have nodes with the same name, and a node says nothing of its own that is unique. */
export function proxmoxApi(reader: ControllerReader, credentialId: number): ControllerApi {
  const read = async (call: keyof typeof PROXMOX_CALLS, ids: Record<string, string> = {}, query: Record<string, string> = {}): Promise<unknown> =>
    asObject((await reader.get(pathOf(PROXMOX_CALLS[call], ids), query)).data).data;
  /** Null for what the token may not read, and for a machine that does not answer or is gone: Proxmox VE says so with 500. */
  const maybe = async (call: keyof typeof PROXMOX_CALLS, ids: Record<string, string>, refused?: () => void): Promise<unknown> => {
    try {
      return await read(call, ids);
    } catch (error) {
      if (!(error instanceof ControllerError) || ![400, 403, 404, 500, 501, 595, 596].includes(error.status)) throw error;
      if (error.status === 403) refused?.();
      return null;
    }
  };

  let listing: Promise<Cluster> | undefined;
  const listed = () =>
    (listing ??= (async () => {
      const nodes = asList(await read("nodes"));
      const members = asList(await read("cluster"));
      const machines = asList(await read("machines", {}, { type: "vm" }));
      return { name: textOf(members.find((item) => item.type === "cluster")?.name), members: members.filter((item) => item.type === "node"), nodes, machines };
    })());

  return {
    /** The nodes. */
    async scopes() {
      const { nodes } = await listed();
      return nodes.map((item): ControllerScope => ({ id: textOf(item.node), name: textOf(item.node), aliases: [] })).filter((item) => item.id).sort((a, b) => a.name.localeCompare(b.name));
    },
    choose: async (lines, scopes) => chooseNamed(lines, scopes),

    async read(scope, options) {
      const cluster = await listed();
      const node = scope.id;
      const member = asObject(cluster.members.find((item) => textOf(item.name) === node));
      const online = textOf(cluster.nodes.find((item) => textOf(item.node) === node)?.status) === "online";
      let machines: VirtualMachineSnapshot[] = [];
      let status: Json = {};
      let network: NodeNetwork = nodeNetwork([]);
      if (online) {
        status = asObject(await read("status", { node }));
        network = nodeNetwork(asList(await read("network", { node })));
        let silent = false;
        const own = cluster.machines.filter((item) => textOf(item.node) === node && item.template !== 1 && item.template !== true && textOf(item.vmid));
        machines = await eachOf(own, WIDTH, async (item) => {
          const container = textOf(item.type) === "lxc";
          const ids = { node, vmid: textOf(item.vmid) };
          const running = textOf(item.status) === "running";
          // Of the configuration, only what is named here and below: it can hold a password and SSH keys for cloud-init.
          const config = asObject(await maybe(container ? "containerConfig" : "machineConfig", ids));
          const asked = running && (container || agentOn(config.agent));
          const answer = asked ? await maybe(container ? "containerAddresses" : "machineAddresses", ids, () => (silent = true)) : null;
          return {
            id: `proxmox:${credentialId}:${ids.vmid}`,
            name: textOf(item.name) || ids.vmid,
            kind: container ? "container" : "vm",
            status: running ? "up" : ["stopped", "paused", "suspended"].includes(textOf(item.status)) ? "down" : "",
            guestOs: osOf(textOf(config.ostype)),
            hostName: container ? textOf(config.hostname) : "",
            interfaces: machineCards(config, addressesOf(answer), network.uplinks),
          };
        });
        if (silent) options.log(`${scope.name}: the token may not ask the guest agent, so NerdPoll has no addresses of the virtual machines there. In Proxmox VE 9, the role PVEAuditor allows it.`);
      }
      const ip = ipOf(member.ip) || network.ip;
      const version = /^pve-manager\/([^/\s]+)/.exec(textOf(status.pveversion))?.[1] ?? "";
      const device: ControllerDevice = {
        id: `proxmox:${credentialId}:${node}`,
        scope: scope.id,
        site: cluster.name,
        mac: "",
        online,
        noun: "host",
        snapshot: emptySnapshot({
          ip,
          sysName: node,
          sysDescr: ["Proxmox VE", version].filter(Boolean).join(" "),
          uptimeSeconds: numberOf(status.uptime),
          interfaces: network.interfaces,
          virtualMachines: machines,
        }),
        identity: { vendor: "Proxmox", platform: "Proxmox VE", osVersion: version, role: "server", enterprise: null, model: "" },
        clients: [],
      };
      return { devices: [device], scopes: [scope.id] };
    },
  };
}

type NodeNetwork = { interfaces: InterfaceSnapshot[]; uplinks: Map<string, string>; ip: string };

/** A node's interfaces: its cards, bonds, bridges, and VLANs. Proxmox VE does not say their MAC addresses. */
function nodeNetwork(items: Json[]): NodeNetwork {
  const named = items.filter((item) => textOf(item.iface));
  named.sort((a, b) => textOf(a.iface).localeCompare(textOf(b.iface), "en", { numeric: true }));
  const words = (value: unknown) => textOf(value, 2000).split(/[\s,;]+/).filter(Boolean);
  const bondOf = new Map<string, string>();
  const uplinks = new Map<string, string>();
  for (const item of named) {
    const name = textOf(item.iface);
    if (/bond/i.test(textOf(item.type))) for (const member of words(item.slaves ?? item.ovs_bonds)) bondOf.set(member, name);
    if (/bridge/i.test(textOf(item.type))) {
      const ports = words(item.bridge_ports ?? item.ovs_ports).filter((own) => own !== "none" && !/^(tap|veth|fwpr)/.test(own));
      uplinks.set(name, ports.length === 1 ? ports[0]! : name);
    }
  }
  let ip = "";
  const interfaces = named.map((item, i) => {
    const four = ipOf(item.address);
    const mask = textOf(item.netmask);
    const prefix = numberOf(textOf(item.cidr).split("/")[1]) ?? (/^\d+$/.test(mask) ? Number(mask) : prefixOf(mask));
    const six = ipOf(item.address6);
    // The one with the default route is what the node is reached at.
    if (four && (!ip || textOf(item.gateway))) ip = four;
    const up = item.active === 1 || item.active === true;
    const memberOf = bondOf.get(textOf(item.iface));
    return port(i + 1, textOf(item.iface), {
      alias: textOf(item.comments),
      mtu: numberOf(item.mtu),
      operStatus: up ? "up" : "down",
      ipv4: four ? [{ address: four, prefix }] : [],
      ipv6: six ? [{ address: six, prefix: numberOf(item.netmask6) ?? 128 }] : [],
      ...(memberOf ? { memberOf } : {}),
    });
  });
  return { interfaces, uplinks, ip };
}

/** `1`, `enabled=1,type=virtio`: whether the machine is set to have a guest agent. */
const agentOn = (value: unknown): boolean => textOf(value).split(",").some((part) => part === "1" || part === "enabled=1");

/** MAC address to IP addresses, from the guest agent's answer or a container's. */
function addressesOf(answer: unknown): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const list = Array.isArray(answer) ? answer : asObject(answer).result;
  for (const item of asList(list)) {
    const mac = macOf(item["hardware-address"] ?? item.hwaddr);
    const agent = asList(item["ip-addresses"]).map((entry) => entry["ip-address"]);
    const ips = guestIps([...agent, item.inet, item.inet6]);
    if (mac && ips.length > 0) out.set(mac, [...new Set([...(out.get(mac) ?? []), ...ips])]);
  }
  return out;
}

/** The cards of a machine: `net0: virtio=02:00:...,bridge=vmbr0,tag=30`, or a container's `name=eth0,bridge=vmbr0,hwaddr=...`. */
function machineCards(config: Json, ips: Map<string, string[]>, uplinks: Map<string, string>): VirtualMachineNic[] {
  const keys = Object.keys(config).filter((key) => /^net\d+$/.test(key));
  keys.sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
  return keys.flatMap((key): VirtualMachineNic[] => {
    const parts = textOf(config[key], 1000).split(",").map((part) => [part.slice(0, part.indexOf("=")), part.slice(part.indexOf("=") + 1)] as const);
    const get = (name: string) => parts.find(([own]) => own === name)?.[1] ?? "";
    // A virtual machine's first part is its model and MAC address.
    const mac = macOf(get("hwaddr")) || macOf(get("macaddr")) || macOf(parts[0]?.[1]);
    if (!mac) return [];
    const tag = numberOf(get("tag"));
    const bridge = get("bridge");
    // A container's address is in its settings too, unless DHCP gives it.
    const fixed = guestIps([get("ip"), get("ip6")]);
    return [{ name: get("name") || key, mac, ips: ips.get(mac) ?? fixed, network: bridge, vlan: isVlanId(tag) ? tag : 0, uplink: uplinks.get(bridge) ?? bridge }];
  });
}

/** What Proxmox VE calls the guest's kind of system, in words. A distribution's name is its own. */
function osOf(type: string): string {
  const names: Record<string, string> = { l24: "Linux 2.4", l26: "Linux", win11: "Windows 11 or Server 2022", win10: "Windows 10 or Server 2016", win8: "Windows 8 or Server 2012", win7: "Windows 7 or Server 2008 R2", solaris: "Solaris", other: "", unmanaged: "" };
  return names[type] ?? type;
}
