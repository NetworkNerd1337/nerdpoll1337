// A vCenter and a Proxmox VE cluster behind the controller seams (#308), answered from memory. vCenter gives a session for a
// sign-in, and one property of one object for each GET; Proxmox VE takes an API token. Field names follow VMware's VI JSON
// API description and Proxmox VE's API description. What NerdPoll must not keep (a cloud-init password, a machine's extra
// configuration) is in the answers, so a test can look for it.
import type { ControllerRequest, ControllerResponse } from "../src/controllers/http.js";

type Json = Record<string, unknown>;

export const LAB_VCENTER_URL = "https://vcenter.example.com";
export const LAB_VCENTER_USER = "nerdpoll@vsphere.local";
export const LAB_VCENTER_PASSWORD = "placeholder-vcenter-password-0001";
export const LAB_VCENTER_ID = "00000000-0000-4000-8000-0000000000c1";
export const LAB_PROXMOX_URL = "https://pve.example.com:8006";
export const LAB_PROXMOX_TOKEN = "nerdpoll@pve!discovery";
export const LAB_PROXMOX_SECRET = "00000000-0000-4000-8000-0000000000d1";
/** Something each product says that NerdPoll has no use for and must not store. */
export const LAB_GUEST_SECRET = "placeholder-guest-password-0001";

export const esxMac = (n: number) => `02:00:5e:00:97:${n.toString(16).padStart(2, "0")}`;
export const pveMac = (n: number) => `02:00:5e:00:98:${n.toString(16).padStart(2, "0")}`;

const R = "/sdk/vim25/8.0.1.0";
const ref = (type: string, value: string): Json => ({ _typeName: "ManagedObjectReference", type, value });

type Card = { mac: string; group?: string; dv?: string; ips?: string[] };
function machine(objects: Record<string, unknown>, id: string, name: string, cards: Card[], fields: { off?: boolean; template?: boolean; os?: string; host?: string } = {}): void {
  objects[`VirtualMachine/${id}/config`] = {
    _typeName: "VirtualMachineConfigInfo",
    name,
    template: fields.template ?? false,
    guestFullName: fields.os ?? "Ubuntu Linux (64-bit)",
    extraConfig: [{ _typeName: "OptionValue", key: "guestinfo.password", value: LAB_GUEST_SECRET }],
    hardware: {
      device: [
        { _typeName: "VirtualDisk", key: 2000, deviceInfo: { label: "Hard disk 1" } },
        ...cards.map((card, i) => ({
          _typeName: "VirtualVmxnet3",
          key: 4000 + i,
          deviceInfo: { label: `Network adapter ${i + 1}`, summary: card.group ?? "" },
          macAddress: card.mac,
          backing: card.dv
            ? { _typeName: "VirtualEthernetCardDistributedVirtualPortBackingInfo", port: { switchUuid: "50 2a", portgroupKey: card.dv, portKey: "10" } }
            : { _typeName: "VirtualEthernetCardNetworkBackingInfo", deviceName: card.group },
        })),
      ],
    },
  };
  objects[`VirtualMachine/${id}/runtime`] = { _typeName: "VirtualMachineRuntimeInfo", powerState: fields.off ? "poweredOff" : "poweredOn", connectionState: "connected" };
  if (!fields.off) {
    objects[`VirtualMachine/${id}/guest`] = {
      _typeName: "GuestInfo",
      hostName: fields.host ?? "",
      net: cards.map((card, i) => ({ _typeName: "GuestNicInfo", macAddress: card.mac, connected: true, deviceConfigId: 4000 + i, network: card.group, ...(card.ips ? { ipAddress: card.ips } : {}) })),
    };
  }
}

function host(objects: Record<string, unknown>, id: string, name: string, state: string, serial: string, network: Json | null, machines: string[]): void {
  objects[`HostSystem/${id}/summary`] = {
    _typeName: "HostListSummary",
    hardware: { vendor: "Example Inc.", model: "Server R650", uuid: "x", otherIdentifyingInfo: [{ identifierValue: " unknown", identifierType: { key: "AssetTag" } }, { identifierValue: serial, identifierType: { key: "SerialNumberTag" } }] },
    runtime: { connectionState: state, powerState: state === "connected" ? "poweredOn" : "unknown" },
    config: { name, port: 443, product: { name: "VMware ESXi", fullName: "VMware ESXi 8.0.2 build-22380479", version: "8.0.2", build: "22380479" } },
    quickStats: { uptime: 864000 },
  };
  objects[`HostSystem/${id}/configManager`] = { _typeName: "HostConfigManager", networkSystem: ref("HostNetworkSystem", `networkSystem-${id}`) };
  objects[`HostNetworkSystem/networkSystem-${id}/networkInfo`] = network;
  objects[`HostSystem/${id}/vm`] = machines.map((item) => ref("VirtualMachine", item));
}

const pnic = (n: number, mac: string, speedMb = 10000): Json => ({ device: `vmnic${n}`, key: `key-vim.host.PhysicalNic-vmnic${n}`, mac, ...(speedMb ? { linkSpeed: { speedMb, duplex: true } } : {}) });
const vmk = (n: number, portgroup: string, mac: string, ipAddress: string): Json => ({
  device: `vmk${n}`,
  key: `key-vim.host.VirtualNic-vmk${n}`,
  portgroup,
  spec: { mac, mtu: 1500, ip: { dhcp: false, ipAddress, subnetMask: "255.255.255.224", ipV6Config: { ipV6Address: [{ ipAddress: "fe80::1", prefixLength: 64 }, { ipAddress: `2001:db8:97::${n + 1}`, prefixLength: 64 }] } } },
});

/** Every property of the lab's vCenter, by the end of its path. */
export function labVcenter(): Record<string, unknown> {
  const objects: Record<string, unknown> = {
    "ServiceInstance/ServiceInstance/content": { _typeName: "ServiceContent", rootFolder: ref("Folder", "group-d1"), about: { name: "VMware vCenter Server", version: "8.0.2", instanceUuid: LAB_VCENTER_ID } },
    "Folder/group-d1/childEntity": [ref("Folder", "group-d9"), ref("Datacenter", "datacenter-2")],
    // A datacenter can be in a folder of its own.
    "Folder/group-d9/childEntity": [ref("Datacenter", "datacenter-3")],
    "Datacenter/datacenter-2/name": "Example East",
    "Datacenter/datacenter-3/name": "Example West",
    "Datacenter/datacenter-2/hostFolder": ref("Folder", "group-h4"),
    "Datacenter/datacenter-3/hostFolder": ref("Folder", "group-h5"),
    "Folder/group-h4/childEntity": [ref("ClusterComputeResource", "domain-c8")],
    "Folder/group-h5/childEntity": [ref("Folder", "group-h6")],
    "Folder/group-h6/childEntity": [ref("ComputeResource", "domain-s20")],
    "ClusterComputeResource/domain-c8/host": [ref("HostSystem", "host-10"), ref("HostSystem", "host-11")],
    "ComputeResource/domain-s20/host": [ref("HostSystem", "host-21")],
    "DistributedVirtualPortgroup/dvportgroup-30/config": { _typeName: "DVPortgroupConfigInfo", name: "dv-servers", defaultPortConfig: { _typeName: "VMwareDVSPortSetting", vlan: { _typeName: "VmwareDistributedVirtualSwitchVlanIdSpec", vlanId: 30 } } },
    "DistributedVirtualPortgroup/dvportgroup-31/config": { _typeName: "DVPortgroupConfigInfo", name: "dv-trunk", defaultPortConfig: { _typeName: "VMwareDVSPortSetting", vlan: { _typeName: "VmwareDistributedVirtualSwitchTrunkVlanSpec", vlanId: [{ start: 0, end: 4094 }] } } },
  };
  host(
    objects,
    "host-10",
    "esx1.example.com",
    "connected",
    "LABESX00001",
    {
      pnic: [pnic(0, esxMac(1)), pnic(1, esxMac(2)), pnic(2, esxMac(3), 0)],
      vswitch: [{ name: "vSwitch0", key: "s0", mtu: 1500, pnic: ["key-vim.host.PhysicalNic-vmnic0"] }],
      proxySwitch: [{ dvsUuid: "50 2a", dvsName: "dvs-east", key: "p0", pnic: ["key-vim.host.PhysicalNic-vmnic1", "key-vim.host.PhysicalNic-vmnic2"] }],
      portgroup: [{ spec: { name: "Management Network", vlanId: 0, vswitchName: "vSwitch0" } }, { spec: { name: "VM Network", vlanId: 210, vswitchName: "vSwitch0" } }],
      // VMware gives the first VMkernel interface the MAC address of the first card.
      vnic: [vmk(0, "Management Network", esxMac(1), "198.51.100.41")],
    },
    ["vm-101", "vm-102", "vm-103", "vm-104"],
  );
  host(objects, "host-11", "esx2.example.com", "notResponding", "LABESX00002", null, ["vm-105"]);
  host(objects, "host-21", "esx3.example.com", "connected", "None", { pnic: [pnic(0, esxMac(9))], vnic: [vmk(0, "Management Network", esxMac(9), "198.51.100.43")] }, []);
  machine(objects, "vm-101", "web-01", [{ mac: esxMac(0x21), group: "VM Network", ips: ["198.51.100.45", "fe80::21"] }, { mac: esxMac(0x22), dv: "dvportgroup-30" }], { host: "web-01.example.com" });
  machine(objects, "vm-102", "db-01", [{ mac: esxMac(0x23), dv: "dvportgroup-30", ips: ["198.51.100.46"] }], { os: "Microsoft Windows Server 2022 (64-bit)" });
  machine(objects, "vm-103", "old-app", [{ mac: esxMac(0x24), group: "VM Network" }], { off: true });
  machine(objects, "vm-104", "ubuntu-template", [{ mac: esxMac(0x25), group: "VM Network" }], { off: true, template: true });
  machine(objects, "vm-105", "lost-01", [{ mac: esxMac(0x26), group: "VM Network" }]);
  return objects;
}

export type ProxmoxLab = { answers: Record<string, unknown>; /** Paths that answer with a status instead. */ refused: Record<string, number> };

export function labProxmox(): ProxmoxLab {
  const N = "/nodes/pve1";
  return {
    refused: { [`${N}/qemu/203/agent/network-get-interfaces`]: 500 },
    answers: {
      "/cluster/status": [
        { type: "cluster", id: "cluster", name: "example-lab", nodes: 2, quorate: 1, version: 2 },
        { type: "node", id: "node/pve1", name: "pve1", ip: "198.51.100.51", online: 1, local: 1, nodeid: 1 },
        { type: "node", id: "node/pve2", name: "pve2", ip: "198.51.100.52", online: 0, nodeid: 2 },
      ],
      "/nodes": [
        { node: "pve2", status: "offline", type: "node" },
        { node: "pve1", status: "online", type: "node", uptime: 5000, ssl_fingerprint: "AA:BB" },
      ],
      "/cluster/resources": [
        { id: "qemu/201", type: "qemu", vmid: 201, name: "mail-01", node: "pve1", status: "running", template: 0 },
        { id: "lxc/202", type: "lxc", vmid: 202, name: "dns-01", node: "pve1", status: "running", template: 0 },
        { id: "qemu/203", type: "qemu", vmid: 203, name: "backup-01", node: "pve1", status: "running", template: 0 },
        { id: "qemu/204", type: "qemu", vmid: 204, name: "debian-template", node: "pve1", status: "stopped", template: 1 },
        { id: "lxc/205", type: "lxc", vmid: 205, name: "spare", node: "pve1", status: "stopped", template: 0 },
        { id: "qemu/206", type: "qemu", vmid: 206, name: "away-01", node: "pve2", status: "unknown", template: 0 },
      ],
      [`${N}/status`]: { pveversion: "pve-manager/9.0.3/025864202ebb6109", kversion: "Linux 6.14", uptime: 86400, cpuinfo: { model: "Example CPU" } },
      [`${N}/network`]: [
        { iface: "vmbr0", type: "bridge", active: 1, autostart: 1, bridge_ports: "bond0", cidr: "198.51.100.51/27", address: "198.51.100.51", netmask: "27", gateway: "198.51.100.33", cidr6: "2001:db8:98::51/64", address6: "2001:db8:98::51", netmask6: "64", comments: "Servers\n" },
        { iface: "bond0", type: "bond", active: 1, bond_mode: "802.3ad", slaves: "eno1 eno2" },
        { iface: "eno1", type: "eth", active: 1, exists: 1 },
        { iface: "eno2", type: "eth", exists: 1 },
        { iface: "vmbr1", type: "bridge", active: 1, bridge_ports: "none" },
      ],
      [`${N}/qemu/201/config`]: { name: "mail-01", ostype: "l26", agent: "1", net0: `virtio=${pveMac(1).toUpperCase()},bridge=vmbr0,firewall=1,tag=210`, net1: `e1000=${pveMac(2)},bridge=vmbr1`, cipassword: LAB_GUEST_SECRET, sshkeys: LAB_GUEST_SECRET },
      [`${N}/qemu/201/agent/network-get-interfaces`]: {
        result: [
          { name: "lo", "hardware-address": "00:00:00:00:00:00", "ip-addresses": [{ "ip-address": "127.0.0.1", "ip-address-type": "ipv4", prefix: 8 }] },
          { name: "eth0", "hardware-address": pveMac(1), "ip-addresses": [{ "ip-address": "198.51.100.55", "ip-address-type": "ipv4", prefix: 27 }, { "ip-address": "fe80::1", "ip-address-type": "ipv6", prefix: 64 }] },
        ],
      },
      [`${N}/lxc/202/config`]: { hostname: "dns-01", ostype: "debian", net0: `name=eth0,bridge=vmbr0,gw=198.51.100.33,hwaddr=${pveMac(3).toUpperCase()},ip=198.51.100.56/27,type=veth` },
      [`${N}/lxc/202/interfaces`]: [
        { name: "lo", hwaddr: "00:00:00:00:00:00", inet: "127.0.0.1/8", inet6: "::1/128" },
        { name: "eth0", hwaddr: pveMac(3), inet: "198.51.100.56/27", inet6: "2001:db8:98::56/64" },
      ],
      [`${N}/qemu/203/config`]: { name: "backup-01", ostype: "win11", agent: "enabled=1,fstrim_cloned_disks=1", net0: `virtio=${pveMac(4)},bridge=vmbr0` },
      [`${N}/lxc/205/config`]: { hostname: "spare", ostype: "alpine", net0: `name=eth0,bridge=vmbr0,hwaddr=${pveMac(5)},ip=dhcp` },
    },
  };
}

export type FakeHypervisors = { vcenter: Record<string, unknown>; proxmox: ProxmoxLab; /** The session given last; an older one is refused. */ session: string; signIns: string[]; sessionsExpire: number };
export const fakeHypervisors = (): FakeHypervisors => ({ vcenter: labVcenter(), proxmox: labProxmox(), session: "", signIns: [], sessionsExpire: 0 });

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): ControllerResponse => ({ status, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const fault = (name: string): ControllerResponse => json({ _typeName: name, faultstring: "", localizedMessage: name }, 500);

/** Undefined for a host that is neither. */
export function hypervisorSignIn(fake: FakeHypervisors, request: ControllerRequest & { body: string }): ControllerResponse | undefined {
  if (request.url.origin !== LAB_VCENTER_URL) return undefined;
  if (request.url.pathname !== `${R}/SessionManager/SessionManager/Login`) return json({}, 404);
  fake.signIns.push(request.url.href);
  const { userName, password } = JSON.parse(request.body) as Json;
  if (userName !== LAB_VCENTER_USER || password !== LAB_VCENTER_PASSWORD) return fault("InvalidLogin");
  fake.session = `placeholder-session-${fake.signIns.length}`;
  return json({ _typeName: "UserSession", userName }, 200, { "vmware-api-session-id": fake.session });
}

export function hypervisorGet(fake: FakeHypervisors, { url, headers }: ControllerRequest): ControllerResponse | undefined {
  if (url.origin === LAB_VCENTER_URL) {
    if (fake.sessionsExpire > 0) {
      fake.sessionsExpire -= 1;
      fake.session = "";
    }
    if (!fake.session || headers["vmware-api-session-id"] !== fake.session) return fault("NotAuthenticated");
    const key = url.pathname.slice(R.length + 1);
    if (!(key in fake.vcenter)) return fault("ManagedObjectNotFound");
    // A property that is not set has no content.
    return fake.vcenter[key] === null ? { status: 200, headers: {}, body: "" } : json(fake.vcenter[key]);
  }
  if (url.origin === LAB_PROXMOX_URL) {
    if (headers.authorization !== `PVEAPIToken=${LAB_PROXMOX_TOKEN}=${LAB_PROXMOX_SECRET}`) return json({ data: null }, 401);
    const key = url.pathname.replace(/^\/api2\/json/, "");
    const status = fake.proxmox.refused[key];
    if (status) return json({ data: null, message: "refused" }, status);
    return key in fake.proxmox.answers ? json({ data: fake.proxmox.answers[key] }) : json({ data: null }, 501);
  }
  return undefined;
}
