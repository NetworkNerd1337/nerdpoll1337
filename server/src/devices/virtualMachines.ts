/**
 * The virtual machines and containers of a hypervisor host (#308), as they are
 * stored and shown. Like an access point of a wireless controller, a virtual
 * machine is part of its host and no device of its own.
 */

/** One network card of a virtual machine. */
export type VirtualMachineNic = {
  name: string;
  mac: string;
  ips: string[];
  /** The port group or bridge it is on. */
  network: string;
  /** 0 when it has no VLAN tag. */
  vlan: number;
  /** The host's interface its traffic leaves by: the physical one when there is only one, else the switch or bridge. */
  uplink: string;
};

export type VirtualMachineSnapshot = {
  /** The same in every scan, on whichever host it runs: vcenter:<instance>:vm-42. */
  id: string;
  name: string;
  kind: "vm" | "container";
  status: "up" | "down" | "";
  guestOs: string;
  hostName: string;
  interfaces: VirtualMachineNic[];
};

/** As the API gives it. deviceId is set when NerdPoll also polls the machine as a device of its own. */
export type PublicVirtualMachine = Omit<VirtualMachineSnapshot, "interfaces"> & { interfaces: Omit<VirtualMachineNic, "uplink">[]; deviceId: number | null };

/** One row of virtual_machines. device_id is the host. */
export type VirtualMachineRow = {
  id: number;
  device_id: number;
  network_id: number | null;
  vm_id: string;
  name: string;
  kind: VirtualMachineSnapshot["kind"];
  status: VirtualMachineSnapshot["status"];
  guest_os: string;
  host_name: string;
};

/** One row of virtual_machine_nics. ips is comma-separated. */
export type VirtualMachineNicRow = { id: number; virtual_machine_id: number; name: string; mac: string; ips: string; network: string; vlan: number; uplink: string };

/** The virtual machine an endpoint or a neighbor is, and the host it is on. */
export type NamedVirtualMachine = { name: string; kind: VirtualMachineSnapshot["kind"]; hostId: number; hostName: string };

/** A MAC address of a host, or of a virtual machine on it, and the host's interface it is behind. */
export type HostMac = { mac: string; hostId: number; interface: string; own: boolean };

/** Where a switch learned a MAC address. */
export type Sighting = { deviceId: number; interface: string; mac: string };

/** A switch port and the host's interface behind it. */
export type HostLink = { switchId: number; switchInterface: string; hostId: number; hostInterface: string };

/**
 * Which switch port each host is on, by the MAC addresses the switches learned. A host's own MAC addresses settle it.
 * Those of its virtual machines count only when no switch learned one of its own. An address that several devices learned,
 * or that several hosts have, says nothing.
 */
export function hostLinks(macs: HostMac[], sightings: Sighting[]): HostLink[] {
  const holders = new Map<string, HostMac | null>();
  for (const item of macs) {
    const held = holders.get(item.mac);
    if (held === undefined) holders.set(item.mac, item);
    else if (held && held.hostId !== item.hostId) holders.set(item.mac, null);
    else if (held && item.own && !held.own) holders.set(item.mac, item);
  }
  const seen = new Map<string, Sighting[]>();
  for (const item of sightings) {
    // A host that is itself a device a switch reads does not see itself.
    if (holders.get(item.mac) && holders.get(item.mac)!.hostId !== item.deviceId) seen.set(item.mac, [...(seen.get(item.mac) ?? []), item]);
  }
  const found: { holder: HostMac; sighting: Sighting }[] = [];
  for (const [mac, list] of seen) {
    const places = new Map(list.map((item) => [`${item.deviceId} ${item.interface}`, item]));
    if (places.size === 1) found.push({ holder: holders.get(mac)!, sighting: list[0]! });
  }
  const settled = new Set(found.filter((item) => item.holder.own).map((item) => item.holder.hostId));
  const links = new Map<string, HostLink>();
  for (const { holder, sighting } of found) {
    if (!holder.own && settled.has(holder.hostId)) continue;
    const key = `${sighting.deviceId} ${sighting.interface} ${holder.hostId}`;
    if (!links.has(key)) links.set(key, { switchId: sighting.deviceId, switchInterface: sighting.interface, hostId: holder.hostId, hostInterface: holder.interface });
  }
  return [...links.values()];
}
