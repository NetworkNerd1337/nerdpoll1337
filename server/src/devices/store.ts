import { CLOUD_SQL, type CloudDetails, type CloudProvider, type CloudResource } from "../cloud/model.js";
import type { ControllerDevice } from "../controllers/model.js";
import { CONTROLLER_SQL, HYPERVISOR_SQL, isController, type ControllerKind } from "../controllers/products.js";
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import type { AccessPointSnapshot } from "../discovery/accessPoints.js";
import { PROTOCOL_NAME, type ComponentClass, type ComponentSnapshot, type DeviceSnapshot, type FdbEntry, type RoutingProtocol } from "../discovery/collect.js";
import { canonicalIp, ipFamily, isLocalOnly } from "../discovery/ip.js";
import { compressVlans, mergeVlans } from "../discovery/vlans.js";
import type { RedundancyRead } from "../discovery/redundancy.js";
import type { SpanningTreeSnapshot } from "../discovery/spanningTree.js";
import { httpFail } from "../http.js";
import { enterpriseOf } from "../mibs/platforms.js";
import { roleToStore, type Identity } from "../mibs/vendors.js";
import { accessPointFinder, publicAccessPoint, type AccessPointRow } from "./accessPoints.js";
import { joinHybrid, hybridName, type HybridNote, type HybridResult } from "./hybrid.js";
import { byPort } from "../discovery/endpoints.js";
import type { NetworkState } from "./changes.js";
import { linkKey, linkText } from "./changes.js";
import { DEVICE_FIELDS, deviceFieldSql, FIELD_COLUMN, NOT_SET, type DeviceField, type DeviceFields, type FieldChoices } from "./filter.js";
import { addressesOf, deriveLinks, isPolled, shortName, type DerivedLink, type HostLinkData, type HybridLinkData } from "./links.js";
import { storeTunnels, type IpsecTunnelRow } from "./ipsec.js";
import { redundancyGroups, redundancyOf, redundancyRole, redundancySubject, roleText, type DeviceRedundancy, type RedundancyRow } from "./redundancy.js";
import { spanningTrees, type DeviceSpanningTree, type SpanningTreeRow } from "./spanningTree.js";
import { hostLinks, type HostLink, type HostMac, type NamedVirtualMachine, type PublicVirtualMachine, type Sighting, type VirtualMachineNicRow, type VirtualMachineRow, type VirtualMachineSnapshot } from "./virtualMachines.js";

/**
 * The id a new device gets: above every device there is and every device ever
 * deleted (id_high_water, kept by a trigger), so an id is never used twice.
 */
const NEXT_DEVICE_ID = `(SELECT MAX(COALESCE((SELECT MAX(id) FROM devices), 0), COALESCE((SELECT value FROM id_high_water WHERE name = 'devices'), 0)) + 1)`;

export type DeviceRow = {
  id: number;
  network_id: number | null;
  management_ip: string;
  hostname: string;
  sys_name: string;
  sys_descr: string;
  sys_object_id: string;
  sys_object_name: string;
  sys_location: string;
  sys_contact: string;
  uptime_seconds: number | null;
  vendor: string;
  platform: string;
  os_version: string;
  model: string;
  serial: string;
  role: string;
  site: string;
  status: DeviceStatus;
  snmp_credential_id: number | null;
  ssh_credential_id: number | null;
  /** The gNMI credential that answered, for a device read over gNMI (#156). */
  gnmi_credential_id: number | null;
  snmp_version: string;
  ssh_host_key: string;
  /** When it first presented another SSH host key than the one stored (#254), or "" when it does not. */
  host_key_changed_at: string;
  first_seen_at: string;
  last_seen_at: string;
  last_polled_at: string;
  last_scan_run_id: number | null;
  polled_via: PolledVia;
  /** The node of a cluster that last read the device (#163), or "". */
  polled_node: string;
  cloud_resource_id: string;
  cloud_account: string;
  cloud_region: string;
  /** JSON: CloudDetails. */
  cloud_details: string;
  /** What answered TCP when the device last answered neither SNMP nor SSH ("22 open, 443 refused"); '' otherwise. */
  tcp_answer: string;
  /** When the device went stale (#40): not seen for its network's Stale after days. NULL: not stale. */
  stale_since: string | null;
  /** The device's ID in the controller that manages it (#305), or "". A device NerdPoll polls itself can have one too. */
  controller_id: string;
  /** What the controller has it in: a UniFi site, a Meraki network. */
  controller_scope: string;
  /** That site's or network's name. */
  controller_site: string;
  /** The MAC address the device goes by, as its controller gives it. */
  base_mac: string;
};

/** `reachable`: answers TCP on a management port but neither SNMP nor SSH (shown as "no management access"). */
export type DeviceStatus = "up" | "reachable" | "unreachable";

/** How NerdPoll read a device: from the device itself, or through a cloud provider's or a controller's API. */
export type PolledVia = "snmp" | "ssh" | "gnmi" | CloudProvider | ControllerKind;

/** SQL for devices NerdPoll polls at an address, as opposed to cloud resources and what a controller lists. */
export const POLLED = "polled_via IN ('snmp', 'ssh', 'gnmi')";
const NOT_POLLED = "polled_via NOT IN ('snmp', 'ssh', 'gnmi')";

export type DeclaredLinkRow = {
  id: number;
  device_id: number;
  local_interface: string;
  remote_resource_id: string;
  remote_interface: string;
  remote_name: string;
  remote_platform: string;
  remote_role: string;
  remote_ip: string;
  label: string;
  state: string;
};

export type InterfaceRow = {
  id: number;
  device_id: number;
  if_index: number;
  name: string;
  descr: string;
  alias: string;
  if_type: number | null;
  mtu: number | null;
  speed_mbps: number | null;
  mac: string;
  admin_status: string;
  oper_status: string;
  ipv4: string;
  ipv6: string;
  vrf: string;
  /** The port-channel this interface is a member of, or "". */
  member_of: string;
  /** "access", "trunk", or "" for a routed port or one the device did not place. */
  switchport_mode: string;
  access_vlan: number | null;
  native_vlan: number | null;
  /** A trunk's VLANs as text (10,20,30-32); NULL is every VLAN. */
  trunk_vlans: string | null;
};

export type VlanRow = { id: number; device_id: number; vlan_id: number; name: string };

/** One piece of a device's hardware, from ENTITY-MIB (#132). */
export type ComponentRow = {
  id: number;
  device_id: number;
  ent_index: number;
  parent_index: number;
  class: ComponentClass;
  position: number | null;
  name: string;
  descr: string;
  model: string;
  serial: string;
  hardware_rev: string;
  firmware_rev: string;
  software_rev: string;
  manufacturer: string;
  fru: number | null;
  first_seen_at: string;
  last_seen_at: string;
};

export type PublicComponent = {
  index: number;
  parent: number;
  class: ComponentClass;
  position: number | null;
  name: string;
  descr: string;
  model: string;
  serial: string;
  hardwareRev: string;
  firmwareRev: string;
  softwareRev: string;
  manufacturer: string;
  fru: boolean | null;
  firstSeenAt: string;
  lastSeenAt: string;
};

export const publicComponent = (row: ComponentRow): PublicComponent => ({
  index: row.ent_index,
  parent: row.parent_index,
  class: row.class,
  position: row.position,
  name: row.name,
  descr: row.descr,
  model: row.model,
  serial: row.serial,
  hardwareRev: row.hardware_rev,
  firmwareRev: row.firmware_rev,
  softwareRev: row.software_rev,
  manufacturer: row.manufacturer,
  fru: row.fru === null ? null : row.fru === 1,
  firstSeenAt: row.first_seen_at,
  lastSeenAt: row.last_seen_at,
});

/**
 * A component's identity across polls (#132): its class and name (its
 * description or model when it has no name), and how many before it share
 * that. ENTITY-MIB indexes can renumber after a reload; names do not.
 */
export function componentKeys(items: { class: string; name: string; descr: string; model: string }[]): string[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = `${item.class}|${(item.name || item.descr || item.model).toLowerCase()}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n === 0 ? base : `${base}#${n}`;
  });
}

export type NeighborRow = {
  id: number;
  device_id: number;
  protocol: "cdp" | "lldp";
  source: "snmp" | "ssh" | "gnmi" | "controller";
  local_interface: string;
  remote_name: string;
  remote_interface: string;
  remote_platform: string;
  remote_ip: string;
  remote_chassis_id: string;
  remote_capabilities: string;
  remote_ip_source: "" | "arp" | "dns";
  /** The neighbor's own controller_id, when its controller manages both (#305). */
  remote_controller_id: string;
};

export type RoutingPeerRow = {
  id: number;
  device_id: number;
  protocol: RoutingProtocol;
  /** How the peer was read: from the device, or from a cloud provider's API for a cloud router. */
  source: "snmp" | "ssh" | "gnmi" | CloudProvider;
  local_interface: string;
  local_address: string;
  remote_address: string;
  remote_id: string;
  /** The device's own BGP identifier, OSPF or EIGRP router ID, or IS-IS system ID for the session, or '' when the source does not say. */
  local_id: string;
  remote_as: number | null;
  /** The cloud side's own AS, for a cloud router's session. NULL for a polled device's peers. */
  local_as: number | null;
  state: string;
  up: number;
  /** The VRF the session is in, or '' for the default table (and for a cloud router's sessions). */
  vrf: string;
};

/** The access point a neighbor is (#295), by its controller. */
export type NeighborAccessPoint = { name: string; model: string; serial: string; controllerId: number; controllerName: string };

export type EndpointRow = {
  id: number;
  device_id: number;
  interface: string;
  vlan: number;
  mac: string;
  /** Comma-separated, at most four. */
  ips: string;
  first_seen_at: string;
  last_seen_at: string;
};

/** A MAC address a switch learned on an access port (#34), with the addresses ARP gives it. */
export type PublicEndpoint = {
  interface: string;
  /** 0 when the switch does not say which VLAN. */
  vlan: number;
  mac: string;
  ips: string[];
  firstSeenAt: string;
  lastSeenAt: string;
};

export type PublicDevice = {
  id: number;
  networkId: number | null;
  networkName: string;
  name: string;
  managementIp: string;
  hostname: string;
  sysName: string;
  sysDescr: string;
  sysObjectId: string;
  sysObjectName: string;
  /** The model by the name an imported MIB has for it, without its module. */
  productName: string;
  sysLocation: string;
  sysContact: string;
  uptimeSeconds: number | null;
  vendor: string;
  platform: string;
  osVersion: string;
  model: string;
  serial: string;
  role: string;
  site: string;
  status: DeviceStatus;
  /** With status reachable: the management ports that answered TCP, such as "22 open, 443 refused". */
  tcpAnswer: string;
  snmpVersion: string;
  snmpCredentialName: string;
  /** For a device read over gNMI: the gNMI credential that answered. Empty otherwise. */
  gnmiCredentialName: string;
  /** How NerdPoll read the device: SNMP, SSH alone, or a cloud provider's API. */
  polledVia: PolledVia;
  /** The node of a cluster that last read the device (#163), or "". */
  polledNode: string;
  /** For a cloud resource: its ID (an ARN for some), account or subscription, and region. Empty otherwise. */
  cloudResourceId: string;
  cloudAccount: string;
  cloudRegion: string;
  /** The site or network the device's controller has it in, for a device read through one (#305). */
  controllerSite: string;
  /** The MAC address the device goes by, for one its controller lists (#305). */
  baseMac: string;
  sshHostKey: string;
  /** When the device first presented another SSH host key than the one stored; null when it does not, or none is stored. */
  hostKeyChangedAt: string | null;
  interfaceCount: number;
  neighborCount: number;
  /** Endpoints learned on its access ports, when the network collects them. */
  endpointCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  lastPolledAt: string;
  /** When the device went stale: its network's Stale after days passed without an answer. null: not stale. */
  staleSince: string | null;
};

export type DeviceQuery = DeviceFields & {
  page: number;
  pageSize: number;
  search?: string;
  status?: DeviceStatus;
  networkId?: number;
  /** true: only stale devices; false: only devices that are not stale. */
  stale?: boolean;
  /** true: only devices that presented another SSH host key than the one stored (#254); false: only the others. */
  hostKeyChanged?: boolean;
  /** Only devices that last answered to this credential (#264), or cloud resources read with it. */
  credentialId?: number;
  /** Only devices first found within this many hours. */
  newWithinHours?: number;
  sort?: "name" | "ip" | "vendor" | "platform" | "model" | "status" | "lastSeen" | "network";
  dir?: "asc" | "desc";
};

/**
 * Which devices last answered to which credential (#264), once each. A device read over SNMP that also takes an SSH
 * sign-in has both. A cloud resource is read with its network's credential.
 */
const CREDENTIAL_DEVICES = `
  SELECT id AS device_id, snmp_credential_id AS credential_id FROM devices WHERE snmp_credential_id IS NOT NULL
  UNION SELECT id, ssh_credential_id FROM devices WHERE ssh_credential_id IS NOT NULL
  UNION SELECT id, gnmi_credential_id FROM devices WHERE gnmi_credential_id IS NOT NULL AND polled_via = 'gnmi'
  UNION SELECT d.id, n.cloud_credential_id FROM devices d JOIN networks n ON n.id = d.network_id
         WHERE n.cloud_credential_id IS NOT NULL AND d.${NOT_POLLED}`;

/** A device's model: what it reports, else the name NerdPoll (#291) or an imported MIB (#286) has for it, as modelOf gives it. */
const MODEL_SQL = "COALESCE(NULLIF(d.model, ''), CASE WHEN d.sys_object_name = '' THEN '' ELSE substr(d.sys_object_name, instr(d.sys_object_name, '::') + 2) END)";

export function modelOf(row: { model: string; sys_object_name?: string }): string {
  return row.model || (row.sys_object_name ?? "").slice((row.sys_object_name ?? "").indexOf("::") + 2);
}

const SORT_SQL: Record<NonNullable<DeviceQuery["sort"]>, string> = {
  name: "COALESCE(NULLIF(d.sys_name, ''), d.management_ip) COLLATE NOCASE",
  ip: "d.ip_sort",
  vendor: "d.vendor COLLATE NOCASE",
  platform: "d.platform COLLATE NOCASE",
  model: `${MODEL_SQL} COLLATE NOCASE`,
  status: "d.status",
  lastSeen: "d.last_seen_at",
  network: "n.name COLLATE NOCASE",
};

/** Names devices ship with. Two devices with one of these names are not assumed to be the same device. */
const GENERIC_NAMES = new Set(["", "switch", "router", "localhost", "ap", "firewall", "gateway", "default"]);

export type UpsertContext = {
  networkId: number;
  runId: number;
  site: string;
  snmpCredentialId: number | null;
  snmpVersion: string;
  polledVia: "snmp" | "ssh" | "gnmi";
  /** The node of a cluster that read it (#163). */
  polledNode?: string;
  /** The gNMI credential that answered (#156); null keeps the one stored. */
  gnmiCredentialId?: number | null;
  sshCredentialId: number | null;
  sshHostKey: string;
  identity: Identity;
  productName: string;
};

/** Everything NerdPoll knows about one network, for consumers and link derivation. */
export type NetworkData = {
  devices: DeviceRow[];
  interfaces: InterfaceRow[];
  neighbors: NeighborRow[];
  routingPeers: RoutingPeerRow[];
  declaredLinks: DeclaredLinkRow[];
  /** The polled switches' VLANs. */
  vlans?: VlanRow[];
  /** Gateway groups and firewall pairs (#296). */
  redundancy?: RedundancyRow[];
  /** Each switch's place in its spanning tree (#300). */
  spanningTree?: SpanningTreeRow[];
  /** What the wireless controllers among the devices manage (#295). */
  accessPoints?: AccessPointRow[];
  /** The IPsec tunnels the devices list (#334). */
  ipsecTunnels?: IpsecTunnelRow[];
  /** The virtual machines on the hypervisor hosts among the devices (#308). */
  virtualMachines?: (PublicVirtualMachine & { device_id: number })[];
  /** Hypervisor hosts and the switch ports that learned them (#308), when either end is here. */
  hosts?: HostLinkData;
  /** Devices of other networks that a controller here names as a neighbor (#305). */
  managedElsewhere?: DeviceRow[];
  /** Hybrid joins that touch the network: a cloud link or BGP session that ends on a polled device. */
  hybrid?: HybridLinkData;
};

export type ControllerSyncContext = {
  networkId: number;
  runId: number;
  site: string;
  product: ControllerKind;
  /** Endpoints kept per device, or null when the network does not collect them. */
  endpointCap: number | null;
};

/** What a controller's scan stored. `elsewhere` is what NerdPoll already reads in another network, which was left as it is. */
export type ControllerSyncResult = { found: number; added: number; offline: number; endpoints: number; elsewhere: { name: string; network: string }[] };

export type CloudSyncContext = { networkId: number; runId: number; site: string; provider: CloudProvider };

/**
 * What a cloud scan read whole: AWS regions, Azure subscriptions, or GCP projects. Only
 * resources there that the scan did not find again are removed.
 */
export type CloudReadScope = { column: "cloud_region" | "cloud_account"; values: string[] };

const PROVIDER_NAMES: Record<CloudProvider, string> = { aws: "AWS", azure: "Azure", gcp: "GCP" };

function ipSortKey(ip: string): string {
  const parts = ip.split(".");
  if (parts.length === 4 && parts.every((part) => /^\d+$/.test(part))) return parts.map((part) => part.padStart(3, "0")).join(".");
  return `z${ip}`;
}

/** A search that reads as a MAC address or part of one (aa:bb, aa-bb-cc, aabb.ccdd), in the stored form aa:bb:cc. Else ''. */
/**
 * A network's data without its stale devices (#40), for a consumer that
 * leaves them out: their interfaces, neighbors, routing peers, VLANs, cloud
 * links, and the hybrid joins that end on one go with them. A device that
 * is not stale and still reports a stale one as its neighbor keeps that
 * neighbor, drawn as a device NerdPoll does not poll. leaveOut picks the
 * devices to leave out: every stale one unless it is given.
 */
export function withoutStale(data: NetworkData, leaveOut: (row: DeviceRow) => boolean = (row) => row.stale_since !== null): { data: NetworkData; left: number } {
  const stale = new Set(data.devices.filter(leaveOut).map((row) => row.id));
  for (const row of [...(data.hybrid?.devices ?? []), ...(data.hosts?.devices ?? [])]) if (leaveOut(row)) stale.add(row.id);
  if (stale.size === 0) return { data, left: 0 };
  const keep = <T extends { device_id: number }>(rows: T[]) => rows.filter((row) => !stale.has(row.device_id));
  const out: NetworkData = {
    devices: data.devices.filter((row) => !stale.has(row.id)),
    interfaces: keep(data.interfaces),
    neighbors: keep(data.neighbors),
    routingPeers: keep(data.routingPeers),
    declaredLinks: keep(data.declaredLinks),
  };
  if (data.vlans) out.vlans = keep(data.vlans);
  if (data.redundancy) out.redundancy = keep(data.redundancy);
  if (data.spanningTree) out.spanningTree = keep(data.spanningTree);
  if (data.accessPoints) out.accessPoints = keep(data.accessPoints);
  if (data.ipsecTunnels) out.ipsecTunnels = keep(data.ipsecTunnels);
  if (data.virtualMachines) out.virtualMachines = keep(data.virtualMachines);
  if (data.hosts) {
    const links = data.hosts.links.filter((link) => !stale.has(link.switchId) && !stale.has(link.hostId));
    if (links.length > 0) out.hosts = { links, devices: data.hosts.devices.filter((row) => !stale.has(row.id)) };
  }
  if (data.hybrid) {
    const joins = data.hybrid.joins.filter((join) => !stale.has(join.cloud.deviceId) && !stale.has(join.terrestrial.deviceId));
    if (joins.length > 0) out.hybrid = { joins, devices: data.hybrid.devices.filter((row) => !stale.has(row.id)) };
  }
  return { data: out, left: data.devices.length - out.devices.length };
}

export function macSearch(text: string): string {
  const hex = text.trim().toLowerCase();
  if (!/^[0-9a-f]{2}([:.-]?[0-9a-f]{2})+$/.test(hex)) return "";
  const digits = hex.replace(/[:.-]/g, "");
  // Bare hex reads as a MAC only when it is a whole one: "cafe" is a word, not a MAC.
  if (!/[:.-]/.test(hex) && digits.length !== 12) return "";
  return digits.match(/../g)!.join(":");
}

function likeEscape(text: string): string {
  return text.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/** A search as it is stored: the text, and the MAC or IP address it reads as, in the stored form. */
function searchForms(text: string): { text: string; mac: string; ip: string } {
  return { text, mac: macSearch(text), ip: ipFamily(text) === 0 ? "" : canonicalIp(text) };
}

/** What a device search found the device by, when no column of the list shows it: the first match, and how many more. */
export type SearchMatch = { text: string; more: number };

/** What narrows a list of interfaces or endpoints across the inventory, and its page. */
export type PartQuery = { search?: string; networkId?: number; deviceId?: number; site?: string; dir?: "asc" | "desc"; page: number; pageSize: number };
export const INTERFACE_SORTS = ["device", "name", "description", "status", "speed", "address", "vrf", "vlan", "memberOf"] as const;
export const ENDPOINT_SORTS = ["device", "interface", "vlan", "mac", "ip", "firstSeen", "lastSeen"] as const;
export type InterfacePageQuery = PartQuery & { status?: string; vlan?: number; sort?: (typeof INTERFACE_SORTS)[number] };
export type EndpointPageQuery = PartQuery & { vlan?: number; seenSince?: string; sort?: (typeof ENDPOINT_SORTS)[number] };

/** What each column sorts by; rows without a value come last either way. A port's name sorts by its numbers: Gi1/0/2 before Gi1/0/10. */
const INTERFACE_SORT_SQL: Record<Exclude<InterfacePageQuery["sort"], undefined | "device">, { empty?: string; by: string }> = {
  name: { by: "natural_key(i.name)" },
  description: { empty: "COALESCE(NULLIF(i.alias, ''), i.descr) = ''", by: "COALESCE(NULLIF(i.alias, ''), i.descr) COLLATE NOCASE" },
  status: { empty: "i.oper_status = ''", by: "i.oper_status" },
  speed: { empty: "COALESCE(i.speed_mbps, 0) = 0", by: "i.speed_mbps" },
  address: { empty: "i.ipv4 = '[]' AND i.ipv6 IN ('', '[]')", by: "ip_sort_key(COALESCE(json_extract(i.ipv4, '$[0].address'), json_extract(NULLIF(i.ipv6, ''), '$[0].address')))" },
  vrf: { empty: "i.vrf = ''", by: "i.vrf COLLATE NOCASE" },
  vlan: { empty: "i.switchport_mode = ''", by: "i.switchport_mode, COALESCE(i.access_vlan, i.native_vlan, 0)" },
  memberOf: { empty: "i.member_of = ''", by: "natural_key(i.member_of)" },
};
const ENDPOINT_SORT_SQL: Record<Exclude<EndpointPageQuery["sort"], undefined | "device">, { empty?: string; by: string }> = {
  interface: { by: "natural_key(e.interface)" },
  vlan: { empty: "e.vlan = 0", by: "e.vlan" },
  mac: { by: "e.mac" },
  ip: { empty: "e.ips = ''", by: "ip_sort_key(CASE WHEN instr(e.ips, ',') > 0 THEN substr(e.ips, 1, instr(e.ips, ',') - 1) ELSE e.ips END)" },
  firstSeen: { by: "e.first_seen_at" },
  lastSeen: { by: "e.last_seen_at" },
};
const DEVICE_NAME_SQL = "COALESCE(NULLIF(d.sys_name, ''), NULLIF(d.hostname, ''), d.management_ip)";

/** A name whose numbers sort as numbers. */
function naturalKey(text: string): string {
  return text.toLowerCase().replace(/\d+/g, (digits) => digits.padStart(10, "0"));
}

/** Whether a trunk's stored VLANs (`10,20,30-32`) hold one. */
function vlanInList(list: string, vlan: number): boolean {
  return list.split(",").some((part) => {
    const [from, to] = part.split("-").map(Number);
    return part !== "" && vlan >= from! && vlan <= (to ?? from!);
  });
}
/** The device a row of such a list is of. */
export type PartDevice = { device_id: number; device_name: string; device_ip: string; network_id: number | null; network_name: string };

function partFilter(query: PartQuery, deviceColumn: string): { where: string[]; params: (string | number)[] } {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (query.deviceId !== undefined) {
    where.push(`${deviceColumn} = ?`);
    params.push(query.deviceId);
  }
  if (query.networkId !== undefined) {
    where.push("d.network_id = ?");
    params.push(query.networkId);
  }
  const fields = deviceFieldSql({ site: query.site }, "d");
  where.push(...fields.sql);
  params.push(...fields.params);
  return { where, params };
}

export class DeviceStore {
  constructor(private readonly db: Database) {
    // A sortable IP column without a migration: SQLite computes it per query.
    this.db.raw.function("ip_sort_key", { deterministic: true }, (value) => ipSortKey(String(value ?? "")));
    this.db.raw.function("natural_key", { deterministic: true }, (value) => naturalKey(String(value ?? "")));
    this.db.raw.function("vlan_in_list", { deterministic: true }, (list, vlan) => (vlanInList(String(list ?? ""), Number(vlan)) ? 1 : 0));
  }

  byId(id: number): DeviceRow | undefined {
    return this.db.get<DeviceRow>("SELECT * FROM devices WHERE id = ?", [id]);
  }

  byIp(ip: string): DeviceRow | undefined {
    return this.db.get<DeviceRow>(`SELECT * FROM devices WHERE management_ip = ? AND ${POLLED}`, [ip]);
  }

  /**
   * Find the stored device a fresh snapshot belongs to: same address, else same
   * serial, else same name and type. A device read over SSH has no sysObjectID,
   * so it matches by serial alone, or by name among devices that have none.
   */
  match(snapshot: DeviceSnapshot): DeviceRow | undefined {
    return this.#matchPolled(snapshot) ?? this.#matchController(snapshot);
  }

  /**
   * A device NerdPoll had only from its controller (#305) and now reads itself: one row, by its serial number, its MAC
   * address, or its address and name together. An address alone says nothing: a controller's sites can share a range.
   */
  #matchController(snapshot: DeviceSnapshot): DeviceRow | undefined {
    const macs = [...new Set(snapshot.interfaces.map((item) => item.mac).filter(Boolean))];
    const name = GENERIC_NAMES.has(snapshot.sysName.toLowerCase()) ? "" : shortName(snapshot.sysName).toLowerCase();
    const rows = this.db.all<DeviceRow>(`SELECT * FROM devices WHERE polled_via IN ${CONTROLLER_SQL}`);
    if (rows.length === 0) return undefined;
    for (const same of [
      (row: DeviceRow) => row.serial !== "" && row.serial === snapshot.serial,
      (row: DeviceRow) => row.base_mac !== "" && macs.includes(row.base_mac),
      (row: DeviceRow) => name !== "" && row.management_ip === snapshot.ip && shortName(row.sys_name).toLowerCase() === name,
    ]) {
      const found = rows.filter(same);
      if (found.length === 1) return found[0];
    }
    return undefined;
  }

  #matchPolled(snapshot: DeviceSnapshot): DeviceRow | undefined {
    const byIp = this.byIp(snapshot.ip);
    if (byIp) return byIp;
    if (!snapshot.sysObjectId) {
      if (snapshot.serial) {
        const bySerial = this.db.get<DeviceRow>(`SELECT * FROM devices WHERE serial = ? AND ${POLLED} ORDER BY id LIMIT 1`, [snapshot.serial]);
        if (bySerial) return bySerial;
      }
      if (GENERIC_NAMES.has(snapshot.sysName.toLowerCase())) return undefined;
      return this.db.get<DeviceRow>(
        `SELECT * FROM devices WHERE sys_name = ? COLLATE NOCASE AND sys_object_id = '' AND (serial = '' OR serial = ?) AND ${POLLED} ORDER BY id LIMIT 1`,
        [snapshot.sysName, snapshot.serial],
      );
    }
    if (snapshot.serial && snapshot.sysObjectId) {
      const bySerial = this.db.get<DeviceRow>("SELECT * FROM devices WHERE serial = ? AND sys_object_id = ? ORDER BY id LIMIT 1", [
        snapshot.serial,
        snapshot.sysObjectId,
      ]);
      if (bySerial) return bySerial;
    }
    if (!GENERIC_NAMES.has(snapshot.sysName.toLowerCase()) && snapshot.sysObjectId) {
      return this.db.get<DeviceRow>(
        "SELECT * FROM devices WHERE sys_name = ? COLLATE NOCASE AND sys_object_id = ? AND (serial = '' OR serial = ?) ORDER BY id LIMIT 1",
        [snapshot.sysName, snapshot.sysObjectId, snapshot.serial],
      );
    }
    return undefined;
  }

  /** Store a snapshot. Returns the device id and whether it is new. */
  upsert(snapshot: DeviceSnapshot, context: UpsertContext, existing = this.match(snapshot)): { id: number; isNew: boolean } {
    const now = nowIso();
    const hostname = /^[\d.:]+$/.test(snapshot.sysName) ? "" : snapshot.sysName.split(".")[0] ?? "";
    return this.db.transaction(() => {
      let id: number;
      const values = [
        context.networkId,
        snapshot.ip,
        hostname,
        snapshot.sysName,
        snapshot.sysDescr.slice(0, 2000),
        snapshot.sysObjectId,
        context.productName,
        snapshot.sysLocation,
        snapshot.sysContact,
        snapshot.uptimeSeconds,
        context.identity.vendor,
        context.identity.platform,
        context.identity.osVersion,
        snapshot.model,
        snapshot.serial,
        context.snmpCredentialId,
        context.snmpVersion,
        context.sshCredentialId,
        now,
        now,
        context.runId,
        context.polledVia,
      ];
      if (existing) {
        id = existing.id;
        // Only from one SNMP read to the next: SSH and gNMI name some platforms otherwise.
        const role = existing.polled_via === "snmp" && context.polledVia === "snmp" ? roleToStore(existing, context.identity) : existing.role || context.identity.role;
        this.db.run(
          `UPDATE devices SET network_id = ?, management_ip = ?, hostname = ?, sys_name = ?, sys_descr = ?, sys_object_id = ?,
             sys_object_name = ?, sys_location = ?, sys_contact = ?, uptime_seconds = ?, vendor = ?, platform = ?, os_version = ?,
             model = ?, serial = ?, snmp_credential_id = ?, snmp_version = ?, ssh_credential_id = COALESCE(?, ssh_credential_id),
             last_seen_at = ?, last_polled_at = ?, last_scan_run_id = ?, polled_via = ?, status = 'up', tcp_answer = '', stale_since = NULL,
             role = CASE WHEN ? = 'power' AND role IN ('router', 'switch') THEN 'power' ELSE ? END,
             site = CASE WHEN site = '' THEN ? ELSE site END,
             ssh_host_key = CASE WHEN ? <> '' THEN ? ELSE ssh_host_key END,
             host_key_changed_at = CASE WHEN ? <> '' THEN '' ELSE host_key_changed_at END
           WHERE id = ?`,
          // A UPS or PDU that an earlier version called a router or switch from its sysServices (#115) becomes power.
          // One identified as something else before is corrected (#282); any other role already stored, a hand-set one included, stays.
          [...values, context.identity.role, role, context.site, context.sshHostKey, context.sshHostKey, context.sshHostKey, id] as never[],
        );
      } else {
        id = this.db.run(
          `INSERT INTO devices (id, network_id, management_ip, hostname, sys_name, sys_descr, sys_object_id, sys_object_name, sys_location,
             sys_contact, uptime_seconds, vendor, platform, os_version, model, serial, snmp_credential_id, snmp_version,
             ssh_credential_id, last_seen_at, last_polled_at, last_scan_run_id, polled_via, role, site, ssh_host_key, first_seen_at, status)
           VALUES (${NEXT_DEVICE_ID}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'up')`,
          [...values, context.identity.role, context.site, context.sshHostKey, now] as never[],
        ).lastInsertRowid;
      }
      this.db.run("UPDATE devices SET polled_node = ? WHERE id = ?", [context.polledNode ?? "", id]);
      // Kept when a later scan reads the device another way: the next gNMI attempt tries this credential first.
      if (context.gnmiCredentialId) this.db.run("UPDATE devices SET gnmi_credential_id = ? WHERE id = ?", [context.gnmiCredentialId, id]);
      this.#storeSnapshot(id, snapshot, now);
      return { id, isNew: !existing };
    });
  }

  /** Replace what is stored of a device's interfaces, VLANs, neighbors, and the rest with a snapshot's. */
  #storeSnapshot(id: number, snapshot: DeviceSnapshot, now: string): void {
      this.db.run("DELETE FROM interfaces WHERE device_id = ?", [id]);
      for (const item of snapshot.interfaces) {
        this.db.run(
          `INSERT OR REPLACE INTO interfaces (device_id, if_index, name, descr, alias, if_type, mtu, speed_mbps, mac, admin_status, oper_status, ipv4, ipv6, member_of, vrf,
             switchport_mode, access_vlan, native_vlan, trunk_vlans)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            item.ifIndex,
            item.name,
            item.descr,
            item.alias,
            item.type,
            item.mtu,
            item.speedMbps,
            item.mac,
            item.adminStatus,
            item.operStatus,
            JSON.stringify(item.ipv4),
            JSON.stringify(item.ipv6 ?? []),
            item.memberOf ?? "",
            item.vrf ?? "",
            item.switchport?.mode ?? "",
            item.switchport?.mode === "access" ? item.switchport.accessVlan : null,
            item.switchport?.mode === "trunk" ? item.switchport.nativeVlan : null,
            item.switchport?.mode === "trunk" && item.switchport.trunkVlans ? compressVlans(item.switchport.trunkVlans) : null,
          ],
        );
      }
      this.db.run("DELETE FROM vlans WHERE device_id = ?", [id]);
      for (const vlan of mergeVlans(snapshot.vlans ?? [])) {
        this.db.run("INSERT INTO vlans (device_id, vlan_id, name) VALUES (?, ?, ?)", [id, vlan.id, vlan.name]);
      }
      this.db.run("DELETE FROM neighbors WHERE device_id = ?", [id]);
      for (const neighbor of snapshot.neighbors) {
        this.db.run(
          `INSERT INTO neighbors (device_id, protocol, source, local_interface, remote_name, remote_interface, remote_platform, remote_ip,
             remote_chassis_id, remote_capabilities, remote_ip_source, remote_controller_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            neighbor.protocol,
            neighbor.source,
            neighbor.localInterface,
            neighbor.remoteName,
            neighbor.remoteInterface,
            neighbor.remotePlatform.slice(0, 300),
            neighbor.remoteIp,
            neighbor.remoteChassisId,
            neighbor.remoteCapabilities,
            neighbor.remoteIpSource ?? "",
            neighbor.remoteControllerId ?? "",
          ],
        );
      }
      this.db.run("DELETE FROM routing_peers WHERE device_id = ?", [id]);
      for (const peer of snapshot.routingPeers ?? []) {
        this.db.run(
          `INSERT INTO routing_peers (device_id, protocol, source, local_interface, local_address, remote_address, remote_id, local_id, remote_as, state, up, vrf)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, peer.protocol, peer.source, peer.localInterface, peer.localAddress, peer.remoteAddress, peer.remoteId, peer.localId ?? "", peer.remoteAs, peer.state.slice(0, 40), peer.up ? 1 : 0, peer.vrf ?? ""],
        );
      }
      this.storeComponents(id, snapshot.components ?? [], now);
      if (snapshot.redundancy) this.storeRedundancy(id, snapshot.redundancy);
      if (snapshot.spanningTree !== undefined) this.storeSpanningTree(id, snapshot.spanningTree);
      if (snapshot.accessPoints) this.storeAccessPoints(id, snapshot.accessPoints);
      if (snapshot.ipsecTunnels) storeTunnels(this.db, id, snapshot.ipsecTunnels);
      if (snapshot.virtualMachines) this.storeVirtualMachines(id, null, snapshot.virtualMachines);
  }

  /**
   * Store what a controller lists (#305). A device is matched by its ID in the controller. One that NerdPoll polls
   * itself, or reads in another network, stays as it is there: it gets the ID, so that links to it are found, and no
   * second row. One the controller does not hear from keeps what is stored of it and is unreachable.
   */
  syncController(devices: ControllerDevice[], context: ControllerSyncContext): ControllerSyncResult {
    const now = nowIso();
    const result: ControllerSyncResult = { found: 0, added: 0, offline: 0, endpoints: 0, elsewhere: [] };
    const networks = new Map(this.db.all<{ id: number; name: string }>("SELECT id, name FROM networks").map((row) => [row.id, row.name]));
    const polled = this.#polledIndex();
    return this.db.transaction(() => {
      for (const device of devices) {
        const { snapshot, identity } = device;
        let existing = this.db.get<DeviceRow>("SELECT * FROM devices WHERE controller_id = ?", [device.id]);
        if (!existing) {
          existing = polled(device);
          if (existing) this.db.run("UPDATE devices SET controller_id = ?, base_mac = ? WHERE id = ?", [device.id, device.mac, existing.id]);
        }
        const home = existing?.network_id === null ? undefined : existing && networks.get(existing.network_id!);
        if (existing && home !== undefined && (existing.polled_via !== context.product || existing.network_id !== context.networkId)) {
          result.elsewhere.push({ name: existing.sys_name || snapshot.sysName, network: home });
          // Only the hypervisor's manager knows them (#308).
          if (device.online && snapshot.virtualMachines) this.storeVirtualMachines(existing.id, context.networkId, snapshot.virtualMachines);
          continue;
        }
        result.found += 1;
        if (!device.online) result.offline += 1;
        const site = context.site || device.site;
        let id: number;
        if (existing && !device.online) {
          id = existing.id;
          this.db.run("UPDATE devices SET network_id = ?, sys_name = ?, status = 'unreachable', last_polled_at = ?, last_scan_run_id = ?, controller_scope = ?, controller_site = ?, polled_via = ? WHERE id = ?", [
            context.networkId,
            snapshot.sysName,
            now,
            context.runId,
            device.scope,
            device.site,
            context.product,
            id,
          ]);
          continue;
        }
        const values = [
          context.networkId,
          snapshot.ip,
          snapshot.sysName,
          snapshot.sysDescr.slice(0, 2000),
          snapshot.uptimeSeconds,
          identity.vendor,
          identity.platform,
          identity.osVersion,
          snapshot.model,
          snapshot.serial,
          now,
          context.runId,
          context.product,
          device.scope,
          device.site,
          device.mac,
        ];
        if (existing) {
          id = existing.id;
          this.db.run(
            `UPDATE devices SET network_id = ?, management_ip = ?, sys_name = ?, sys_descr = ?, uptime_seconds = ?, vendor = ?, platform = ?, os_version = ?,
               model = ?, serial = ?, last_polled_at = ?, last_scan_run_id = ?, polled_via = ?, controller_scope = ?, controller_site = ?, base_mac = ?, last_seen_at = ?,
               status = 'up', tcp_answer = '', stale_since = NULL, snmp_credential_id = NULL, snmp_version = '', ssh_credential_id = NULL,
               role = CASE WHEN role = '' THEN ? ELSE role END, site = CASE WHEN site = '' THEN ? ELSE site END
             WHERE id = ?`,
            [...values, now, identity.role, site, id] as never[],
          );
        } else {
          id = this.db.run(
            `INSERT INTO devices (id, network_id, management_ip, sys_name, sys_descr, uptime_seconds, vendor, platform, os_version, model, serial,
               last_polled_at, last_scan_run_id, polled_via, controller_scope, controller_site, base_mac, last_seen_at, first_seen_at, role, site, controller_id, status)
             VALUES (${NEXT_DEVICE_ID}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [...values, now, now, identity.role, site, device.id, device.online ? "up" : "unreachable"] as never[],
          ).lastInsertRowid;
          result.added += 1;
        }
        this.#storeSnapshot(id, snapshot, now);
        if (snapshot.virtualMachines) this.db.run("UPDATE virtual_machines SET network_id = ? WHERE device_id = ?", [context.networkId, id]);
        if (context.endpointCap !== null) {
          const hosts = [...device.clients].sort(byPort);
          result.endpoints += this.storeEndpoints(id, hosts, context.endpointCap);
          this.fillEndpointAddresses([id], new Map(hosts.filter((host) => host.ips.length > 0).map((host) => [host.mac, host.ips])));
        }
      }
      return result;
    });
  }

  /**
   * Remove the devices a controller no longer has: those last in one of the scopes that were read in full, and in none of
   * what the scan read; or in any scope, when `scopes` is null. After every scope is read, so that a device that moved to another one is not taken for gone.
   */
  removeGoneFromController(networkId: number, product: ControllerKind, scopes: string[] | null, seen: ReadonlySet<string>): number {
    const whole = scopes && new Set(scopes);
    const gone = this.db
      .all<{ id: number; controller_id: string; controller_scope: string }>("SELECT id, controller_id, controller_scope FROM devices WHERE network_id = ? AND polled_via = ?", [networkId, product])
      .filter((row) => (!whole || whole.has(row.controller_scope)) && !seen.has(row.controller_id));
    this.db.transaction(() => {
      for (const row of gone) this.db.run("DELETE FROM devices WHERE id = ?", [row.id]);
      // A host that NerdPoll polls itself stays when it leaves its manager (#308); what was read there does not.
      if (scopes === null) {
        const left = this.db.all<{ id: number; controller_id: string }>("SELECT DISTINCT d.id, d.controller_id FROM virtual_machines vm JOIN devices d ON d.id = vm.device_id WHERE vm.network_id = ?", [networkId]);
        for (const row of left) if (!seen.has(row.controller_id)) this.db.run("DELETE FROM virtual_machines WHERE device_id = ?", [row.id]);
      }
    });
    return gone.length;
  }

  /** Finds the device NerdPoll polls itself that a controller lists too: by serial number, MAC address, or address and name. None when two fit. */
  #polledIndex(): (device: ControllerDevice) => DeviceRow | undefined {
    const rows = this.db.all<DeviceRow>(`SELECT * FROM devices WHERE ${POLLED} AND controller_id = ''`);
    const byKey = new Map<string, Set<DeviceRow>>();
    const add = (key: string, row: DeviceRow) => byKey.set(key, (byKey.get(key) ?? new Set()).add(row));
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const row of rows) {
      if (row.serial) add(`serial ${row.serial.toLowerCase()}`, row);
      if (row.management_ip && !GENERIC_NAMES.has(row.sys_name.toLowerCase())) add(`at ${row.management_ip} ${shortName(row.sys_name).toLowerCase()}`, row);
    }
    for (const { device_id: id, mac } of this.db.all<{ device_id: number; mac: string }>("SELECT DISTINCT device_id, mac FROM interfaces WHERE mac <> ''")) {
      const row = byId.get(id);
      if (row) add(`mac ${mac}`, row);
    }
    return ({ mac, snapshot }) => {
      const keys = [snapshot.serial && `serial ${snapshot.serial.toLowerCase()}`, mac && `mac ${mac}`, snapshot.ip && `at ${snapshot.ip} ${shortName(snapshot.sysName).toLowerCase()}`];
      for (const key of keys) {
        const found = key ? byKey.get(key) : undefined;
        if (found?.size === 1) return [...found][0];
      }
      return undefined;
    };
  }

  /**
   * Replace a device's hardware with what a poll read (#132). A poll that
   * lists none keeps what is stored: an agent that stops answering ENTITY-MIB
   * does not empty the inventory. A component keeps its first_seen_at while
   * its class, name, and serial stay the same.
   */
  private storeComponents(deviceId: number, components: ComponentSnapshot[], now: string): void {
    if (components.length === 0) return;
    const before = this.db.all<ComponentRow>("SELECT * FROM device_components WHERE device_id = ? ORDER BY ent_index", [deviceId]);
    const firstSeen = new Map<string, string>();
    componentKeys(before).forEach((key, i) => firstSeen.set(`${key}|${before[i]!.serial}`, before[i]!.first_seen_at));
    this.db.run("DELETE FROM device_components WHERE device_id = ?", [deviceId]);
    const keys = componentKeys(components);
    components.forEach((item, i) => {
      this.db.run(
        `INSERT OR REPLACE INTO device_components (device_id, ent_index, parent_index, class, position, name, descr, model, serial, hardware_rev, firmware_rev,
           software_rev, manufacturer, fru, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          deviceId,
          item.index,
          item.parent,
          item.class,
          item.position,
          item.name,
          item.descr,
          item.model,
          item.serial,
          item.hardwareRev,
          item.firmwareRev,
          item.softwareRev,
          item.manufacturer,
          item.fru === null ? null : item.fru ? 1 : 0,
          firstSeen.get(`${keys[i]}|${item.serial}`) ?? now,
          now,
        ],
      );
    });
  }

  /** Replace what a poll read of a device's redundancy (#296). A kind it did not answer for stays as it was. */
  private storeRedundancy(deviceId: number, read: RedundancyRead): void {
    const kept = read.unanswered;
    this.db.run(`DELETE FROM redundancy WHERE device_id = ? AND kind NOT IN (${kept.map(() => "?").join(", ") || "''"})`, [deviceId, ...kept]);
    for (const item of read.items) {
      this.db.run("INSERT INTO redundancy (device_id, kind, interface, group_id, addresses, role, state, priority, unit, mode, peers, ports) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
        deviceId,
        item.kind,
        item.interface,
        item.group,
        JSON.stringify(item.addresses),
        item.role,
        item.state,
        item.priority,
        item.unit,
        item.mode,
        JSON.stringify(item.peers),
        JSON.stringify(item.ports ?? []),
      ]);
    }
  }

  /** Replace what a poll read of a switch's spanning tree (#300). null is a device that runs none. */
  private storeSpanningTree(deviceId: number, tree: SpanningTreeSnapshot | null): void {
    this.db.run("DELETE FROM spanning_tree WHERE device_id = ?", [deviceId]);
    if (!tree) return;
    this.db.run("INSERT INTO spanning_tree (device_id, bridge_mac, root_mac, root_priority, root_cost, root_port, blocked) VALUES (?, ?, ?, ?, ?, ?, ?)", [
      deviceId,
      tree.bridgeMac,
      tree.rootMac,
      tree.rootPriority,
      tree.rootCost,
      tree.rootPort,
      JSON.stringify(tree.blocked),
    ]);
  }

  /** A switch's place in its spanning tree (#300), its root by name when it is a device of the same network, or null for none. */
  spanningTree(deviceId: number): DeviceSpanningTree | null {
    const own = this.byId(deviceId) ?? httpFail("not_found", "Device not found.");
    const row = this.db.get<SpanningTreeRow>("SELECT * FROM spanning_tree WHERE device_id = ?", [deviceId]);
    if (!row) return null;
    const holders = this.db.all<DeviceRow>("SELECT d.* FROM devices d JOIN spanning_tree t ON t.device_id = d.id WHERE t.bridge_mac = ? AND d.network_id IS ? AND d.id <> ?", [row.root_mac, own.network_id, deviceId]);
    return spanningTrees([own, ...holders], [row, ...holders.map((device) => ({ ...row, device_id: device.id, bridge_mac: row.root_mac }))]).get(deviceId) ?? null;
  }

  /** Replace the access points a controller listed (#295). One that left it leaves the list. */
  private storeAccessPoints(deviceId: number, items: AccessPointSnapshot[]): void {
    this.db.run("DELETE FROM access_points WHERE device_id = ?", [deviceId]);
    for (const item of items) {
      this.db.run("INSERT INTO access_points (device_id, mac, ethernet_mac, name, model, serial, ip, os_version, location, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
        deviceId,
        item.mac,
        item.ethernetMac,
        item.name,
        item.model,
        item.serial,
        item.ip,
        item.osVersion,
        item.location,
        item.status,
      ]);
    }
  }

  /** Replace the virtual machines of a host (#308). One that moved here leaves the host it was on. */
  private storeVirtualMachines(deviceId: number, networkId: number | null, items: VirtualMachineSnapshot[]): void {
    this.db.run("DELETE FROM virtual_machines WHERE device_id = ?", [deviceId]);
    for (const item of items) {
      this.db.run("DELETE FROM virtual_machines WHERE vm_id = ?", [item.id]);
      const id = this.db.run("INSERT INTO virtual_machines (device_id, network_id, vm_id, name, kind, status, guest_os, host_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
        deviceId,
        networkId,
        item.id,
        item.name,
        item.kind,
        item.status,
        item.guestOs,
        item.hostName,
      ]).lastInsertRowid;
      for (const nic of item.interfaces) {
        this.db.run("INSERT INTO virtual_machine_nics (virtual_machine_id, name, mac, ips, network, vlan, uplink) VALUES (?, ?, ?, ?, ?, ?, ?)", [id, nic.name, nic.mac, nic.ips.join(","), nic.network, nic.vlan, nic.uplink]);
      }
    }
  }

  /** The virtual machines on these hosts (#308), by name. */
  virtualMachinesOf(deviceIds: number[]): (PublicVirtualMachine & { device_id: number })[] {
    if (deviceIds.length === 0) return [];
    const marks = deviceIds.map(() => "?").join(", ");
    const rows = this.db.all<VirtualMachineRow>(`SELECT * FROM virtual_machines WHERE device_id IN (${marks}) ORDER BY device_id, name COLLATE NOCASE, id`, deviceIds);
    if (rows.length === 0) return [];
    const nics = new Map<number, (VirtualMachineNicRow & { known: number | null })[]>();
    // A machine that NerdPoll polls too, such as a virtual firewall, is found by its MAC address.
    const own = new Map(
      this.db
        .all<{ mac: string; id: number }>(`SELECT i.mac, MIN(d.id) AS id FROM interfaces i JOIN devices d ON d.id = i.device_id WHERE i.mac IN (SELECT mac FROM virtual_machine_nics) AND d.${POLLED} GROUP BY i.mac HAVING COUNT(DISTINCT d.id) = 1`)
        .map((row) => [row.mac, row.id]),
    );
    for (const nic of this.db.all<VirtualMachineNicRow>(`SELECT n.* FROM virtual_machine_nics n JOIN virtual_machines vm ON vm.id = n.virtual_machine_id WHERE vm.device_id IN (${marks}) ORDER BY n.id`, deviceIds)) {
      const list = nics.get(nic.virtual_machine_id) ?? [];
      list.push({ ...nic, known: own.get(nic.mac) ?? null });
      nics.set(nic.virtual_machine_id, list);
    }
    return rows.map((row) => {
      const cards = nics.get(row.id) ?? [];
      return {
        device_id: row.device_id,
        id: row.vm_id,
        name: row.name,
        kind: row.kind,
        status: row.status,
        guestOs: row.guest_os,
        hostName: row.host_name,
        interfaces: cards.map((nic) => ({ name: nic.name, mac: nic.mac, ips: nic.ips ? nic.ips.split(",") : [], network: nic.network, vlan: nic.vlan })),
        deviceId: cards.map((nic) => nic.known).find((id) => id !== null && id !== row.device_id) ?? null,
      };
    });
  }

  virtualMachines(deviceId: number): PublicVirtualMachine[] {
    if (!this.byId(deviceId)) httpFail("not_found", "Device not found.");
    return this.virtualMachinesOf([deviceId]).map(({ device_id: _host, ...item }) => item);
  }

  /** How many virtual machines and containers a host has, and how many of them do not run. */
  virtualMachineCounts(deviceId: number): { total: number; down: number } {
    return this.db.get<{ total: number; down: number }>("SELECT COUNT(*) AS total, COALESCE(SUM(status = 'down'), 0) AS down FROM virtual_machines WHERE device_id = ?", [deviceId]) ?? { total: 0, down: 0 };
  }

  /** Which virtual machine each of these MAC addresses is, on whichever host. An address that two have is none. */
  virtualMachinesByMac(macs: string[]): Map<string, NamedVirtualMachine> {
    const wanted = JSON.stringify([...new Set(macs.filter(Boolean))]);
    const out = new Map<string, NamedVirtualMachine>();
    const twice = new Set<string>();
    const rows = this.db.all<{ mac: string; vm: number; name: string; kind: VirtualMachineRow["kind"]; host_id: number; host: string }>(
      `SELECT DISTINCT n.mac, vm.id AS vm, vm.name, vm.kind, d.id AS host_id, ${DEVICE_NAME_SQL} AS host
       FROM virtual_machine_nics n JOIN virtual_machines vm ON vm.id = n.virtual_machine_id JOIN devices d ON d.id = vm.device_id WHERE n.mac IN (SELECT value FROM json_each(?))`,
      [wanted],
    );
    for (const row of rows) {
      if (out.has(row.mac)) twice.add(row.mac);
      out.set(row.mac, { name: row.name, kind: row.kind, hostId: row.host_id, hostName: row.host });
    }
    for (const mac of twice) out.delete(mac);
    return out;
  }

  /** The access points a wireless controller manages (#295), by name. */
  accessPoints(deviceId: number): AccessPointSnapshot[] {
    if (!this.byId(deviceId)) httpFail("not_found", "Device not found.");
    return this.db.all<AccessPointRow>("SELECT * FROM access_points WHERE device_id = ? ORDER BY id", [deviceId]).map(publicAccessPoint);
  }

  /** How many access points a device manages, and how many of them are down. */
  accessPointCounts(deviceId: number): { total: number; down: number } {
    return this.db.get<{ total: number; down: number }>("SELECT COUNT(*) AS total, COALESCE(SUM(status = 'down'), 0) AS down FROM access_points WHERE device_id = ?", [deviceId]) ?? { total: 0, down: 0 };
  }

  /** A device's gateway groups and firewall pair (#296), each with its other members in the device's network. */
  redundancy(deviceId: number): DeviceRedundancy[] {
    const row = this.byId(deviceId) ?? httpFail("not_found", "Device not found.");
    if (!this.db.get("SELECT 1 FROM redundancy WHERE device_id = ? LIMIT 1", [deviceId])) return [];
    const devices = this.db.all<DeviceRow>("SELECT * FROM devices WHERE id = ? OR (network_id = ? AND id IN (SELECT device_id FROM redundancy)) ORDER BY id", [deviceId, row.network_id]);
    const ids = devices.map((device) => device.id);
    const redundancy = this.db.all<RedundancyRow>(`SELECT * FROM redundancy WHERE device_id IN (${ids.map(() => "?").join(", ")}) ORDER BY device_id, id`, ids);
    return redundancyOf(deviceId, redundancyGroups({ devices, interfaces: this.interfacesOf(ids), redundancy }));
  }

  /** A device's hardware, in ENTITY-MIB order (#132). */
  components(deviceId: number): PublicComponent[] {
    if (!this.byId(deviceId)) httpFail("not_found", "Device not found.");
    return this.db.all<ComponentRow>("SELECT * FROM device_components WHERE device_id = ? ORDER BY ent_index", [deviceId]).map(publicComponent);
  }

  /** How many components a device has (#132). */
  componentCount(deviceId: number): number {
    return this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM device_components WHERE device_id = ?", [deviceId])?.n ?? 0;
  }

  /** The hardware of several devices, for the topology export (#132). */
  componentsOf(deviceIds: number[]): ComponentRow[] {
    if (deviceIds.length === 0) return [];
    const out: ComponentRow[] = [];
    for (let at = 0; at < deviceIds.length; at += 500) {
      const ids = deviceIds.slice(at, at + 500);
      out.push(...this.db.all<ComponentRow>(`SELECT * FROM device_components WHERE device_id IN (${ids.map(() => "?").join(", ")}) ORDER BY device_id, ent_index`, ids));
    }
    return out;
  }

  /**
   * Store what a cloud scan read. Resources are matched by their ID. A
   * resource that is gone from a region that was read whole is removed; one
   * in a region that could not be read is kept as it was.
   */
  syncCloud(resources: CloudResource[], read: CloudReadScope, context: CloudSyncContext): { found: number; added: number; removed: number } {
    const now = nowIso();
    let added = 0;
    return this.db.transaction(() => {
      for (const resource of resources) {
        const existing = this.db.get<{ id: number }>("SELECT id FROM devices WHERE cloud_resource_id = ?", [resource.resourceId]);
        const values = [
          context.networkId,
          resource.managementIp,
          resource.name.slice(0, 255),
          resource.description.slice(0, 2000),
          resource.vendor,
          resource.platform,
          resource.model,
          now,
          now,
          context.runId,
          context.provider,
          resource.account,
          resource.region,
          JSON.stringify(resource.details satisfies CloudDetails),
        ];
        let id: number;
        if (existing) {
          id = existing.id;
          this.db.run(
            `UPDATE devices SET network_id = ?, management_ip = ?, sys_name = ?, sys_descr = ?, vendor = ?, platform = ?, model = ?,
               last_seen_at = ?, last_polled_at = ?, last_scan_run_id = ?, polled_via = ?, cloud_account = ?, cloud_region = ?, cloud_details = ?,
               status = 'up', stale_since = NULL, role = CASE WHEN role = '' THEN ? ELSE role END, site = CASE WHEN site = '' THEN ? ELSE site END
             WHERE id = ?`,
            [...values, resource.role, context.site || resource.region, id] as never[],
          );
        } else {
          id = this.db.run(
            `INSERT INTO devices (id, network_id, management_ip, sys_name, sys_descr, vendor, platform, model, last_seen_at, last_polled_at,
               last_scan_run_id, polled_via, cloud_account, cloud_region, cloud_details, role, site, cloud_resource_id, first_seen_at, status)
             VALUES (${NEXT_DEVICE_ID}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'up')`,
            [...values, resource.role, context.site || resource.region, resource.resourceId, now] as never[],
          ).lastInsertRowid;
          added += 1;
        }
        this.db.run("DELETE FROM interfaces WHERE device_id = ?", [id]);
        resource.interfaces.forEach((item, index) => {
          this.db.run(
            `INSERT INTO interfaces (device_id, if_index, name, descr, alias, admin_status, oper_status, ipv4, ipv6, vrf)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, index + 1, item.name, item.name, item.description.slice(0, 255), item.operStatus ? "up" : "", item.operStatus, JSON.stringify(item.ipv4), JSON.stringify(item.ipv6), item.vrf],
          );
        });
        this.db.run("DELETE FROM neighbors WHERE device_id = ?", [id]);
        this.db.run("DELETE FROM routing_peers WHERE device_id = ?", [id]);
        for (const peer of resource.routingPeers ?? []) {
          this.db.run(
            `INSERT INTO routing_peers (device_id, protocol, source, local_interface, local_address, remote_address, remote_id, remote_as, local_as, state, up)
             VALUES (?, 'bgp', ?, ?, ?, ?, '', ?, ?, ?, ?)`,
            [id, context.provider, peer.localInterface, peer.localAddress, peer.remoteAddress, peer.remoteAs, peer.localAs, peer.state.slice(0, 40), peer.up ? 1 : 0],
          );
        }
        this.db.run("DELETE FROM declared_links WHERE device_id = ?", [id]);
        for (const entry of resource.links) {
          this.db.run(
            `INSERT INTO declared_links (device_id, local_interface, remote_resource_id, remote_interface, remote_name, remote_platform, remote_role,
               remote_ip, label, state, ike) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              id,
              entry.localInterface,
              entry.remoteResourceId,
              entry.remoteInterface,
              entry.remoteName,
              entry.remotePlatform.slice(0, 200),
              entry.remoteRole,
              entry.remoteIp,
              entry.label,
              entry.state,
              entry.ike ? JSON.stringify(entry.ike) : "",
            ],
          );
        }
      }
      let removed = 0;
      if (read.values.length > 0) {
        const seen = new Set(resources.map((resource) => resource.resourceId));
        const stale = this.db
          .all<{ id: number; cloud_resource_id: string }>(
            `SELECT id, cloud_resource_id FROM devices WHERE network_id = ? AND polled_via = ? AND ${read.column} IN (${read.values.map(() => "?").join(",")})`,
            [context.networkId, context.provider, ...read.values],
          )
          .filter((row) => !seen.has(row.cloud_resource_id));
        for (const row of stale) this.db.run("DELETE FROM devices WHERE id = ?", [row.id]);
        removed = stale.length;
      }
      return { found: resources.length, added, removed };
    });
  }

  /**
   * A device that answered SNMP but could not be read in full (#107): it is up
   * and was seen in this run, and everything stored about it stays as it was.
   */
  markAnswered(id: number, runId: number): void {
    const now = nowIso();
    this.db.run(
      "UPDATE devices SET status = 'up', tcp_answer = '', stale_since = NULL, last_seen_at = ?, last_polled_at = ?, last_scan_run_id = ? WHERE id = ?",
      [now, now, runId, id],
    );
  }

  /**
   * Set the status of this network's polled devices that were probed in this
   * run and answered neither SNMP nor SSH: `reachable` (no management access)
   * when they answer TCP (tcpAnswers, by address), else `unreachable`.
   * Returns the reachable ones and how many are unreachable.
   */
  markSilent(
    networkId: number,
    probed: Set<string>,
    answered: Set<number>,
    tcpAnswers: Map<string, string>,
  ): { reachable: { ip: string; name: string; answer: string }[]; unreachable: number } {
    const rows = this.db.all<{ id: number; management_ip: string; sys_name: string }>(
      `SELECT id, management_ip, sys_name FROM devices WHERE network_id = ? AND ${POLLED} ORDER BY id`,
      [networkId],
    );
    const reachable: { ip: string; name: string; answer: string }[] = [];
    let unreachable = 0;
    const now = nowIso();
    this.db.transaction(() => {
      for (const row of rows) {
        if (!probed.has(row.management_ip) || answered.has(row.id)) continue;
        const answer = tcpAnswers.get(row.management_ip) ?? "";
        // A device that answers TCP is still there: it is not stale (#40).
        this.db.run(
          `UPDATE devices SET status = ?, tcp_answer = ?, last_polled_at = ?, stale_since = CASE WHEN ? <> '' THEN NULL ELSE stale_since END WHERE id = ?`,
          [answer ? "reachable" : "unreachable", answer, now, answer, row.id],
        );
        if (answer) reachable.push({ ip: row.management_ip, name: row.sys_name || row.management_ip, answer });
        else unreachable += 1;
      }
    });
    return { reachable, unreachable };
  }

  /**
   * Keep the addresses that answered TCP in this scan and are no device (#238): AI identification lists them. One that
   * was probed and no longer does, or is polled now, goes; one outside the scan goes after `days` days.
   */
  storeAnswering(networkId: number, probed: ReadonlySet<string>, answers: ReadonlyMap<string, string>, days: number): void {
    const now = nowIso();
    this.db.transaction(() => {
      for (const { address } of this.db.all<{ address: string }>("SELECT address FROM answering_hosts WHERE network_id = ?", [networkId])) {
        if (probed.has(address) && !answers.has(address)) this.db.run("DELETE FROM answering_hosts WHERE network_id = ? AND address = ?", [networkId, address]);
      }
      for (const [address, answer] of answers) {
        this.db.run(
          `INSERT INTO answering_hosts (network_id, address, answer, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (network_id, address) DO UPDATE SET answer = excluded.answer, last_seen_at = excluded.last_seen_at`,
          [networkId, address, answer, now, now],
        );
      }
      this.db.run("DELETE FROM answering_hosts WHERE network_id = ? AND last_seen_at < ?", [networkId, new Date(Date.now() - days * 86_400_000).toISOString()]);
    });
  }

  /**
   * Store the endpoints a switch's access ports learned in this scan: at most
   * `cap`, in port order. One seen again keeps its first-seen time and takes
   * its new port; one not seen stays until the retention removes it. When the
   * device then holds more than `cap`, the ones seen longest ago go. Returns
   * how many of this scan's endpoints were kept.
   */
  storeEndpoints(deviceId: number, entries: FdbEntry[], cap: number): number {
    const kept = entries.slice(0, cap);
    const now = nowIso();
    this.db.transaction(() => {
      for (const entry of kept) {
        this.db.run(
          `INSERT INTO endpoints (device_id, interface, vlan, mac, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (device_id, mac, vlan) DO UPDATE SET interface = excluded.interface, last_seen_at = excluded.last_seen_at`,
          [deviceId, entry.interface, entry.vlan, entry.mac, now, now],
        );
      }
      this.db.run(
        `DELETE FROM endpoints WHERE device_id = ? AND id NOT IN
           (SELECT id FROM endpoints WHERE device_id = ? ORDER BY last_seen_at DESC, id ASC LIMIT ?)`,
        [deviceId, deviceId, cap],
      );
    });
    return kept.length;
  }

  /** Give these devices' endpoints the addresses ARP had for their MACs. Returns how many of them have an address. */
  fillEndpointAddresses(deviceIds: number[], addresses: Map<string, string[]>): number {
    if (deviceIds.length === 0) return 0;
    const marks = deviceIds.map(() => "?").join(", ");
    const rows = this.db.all<{ id: number; mac: string; ips: string }>(`SELECT id, mac, ips FROM endpoints WHERE device_id IN (${marks})`, deviceIds);
    let named = 0;
    this.db.transaction(() => {
      for (const row of rows) {
        const ips = addresses.get(row.mac)?.join(",");
        if (ips && ips !== row.ips) this.db.run("UPDATE endpoints SET ips = ? WHERE id = ?", [ips, row.id]);
        if (ips || row.ips) named += 1;
      }
    });
    return named;
  }

  /** Every MAC address of a hypervisor's hosts and their virtual machines (#308): what a scan looks for on a switch's ports. */
  hostMacs(): Set<string> {
    return new Set(this.#hostMacs().map((item) => item.mac));
  }

  #hostMacs(): HostMac[] {
    return [
      ...this.db
        .all<{ mac: string; device_id: number; name: string }>(
          `SELECT i.mac, i.device_id, i.name FROM interfaces i JOIN devices d ON d.id = i.device_id
           WHERE i.mac <> '' AND (d.polled_via IN ${HYPERVISOR_SQL} OR d.id IN (SELECT device_id FROM virtual_machines)) ORDER BY i.device_id, i.if_index`,
        )
        .map((row) => ({ mac: row.mac, hostId: row.device_id, interface: row.name, own: true })),
      ...this.db
        .all<{ mac: string; device_id: number; uplink: string }>(
          "SELECT n.mac, vm.device_id, n.uplink FROM virtual_machine_nics n JOIN virtual_machines vm ON vm.id = n.virtual_machine_id ORDER BY vm.device_id, n.id",
        )
        .map((row) => ({ mac: row.mac, hostId: row.device_id, interface: row.uplink, own: false })),
    ];
  }

  /** Replace where a switch learned the hosts and their virtual machines. */
  storeSightings(deviceId: number, items: { interface: string; mac: string }[]): void {
    this.db.transaction(() => {
      this.db.run("DELETE FROM host_sightings WHERE device_id = ?", [deviceId]);
      for (const item of items) this.db.run("INSERT INTO host_sightings (device_id, interface, mac) VALUES (?, ?, ?)", [deviceId, item.interface, item.mac]);
    });
  }

  /** Which switch port each hypervisor host is on, across the inventory (#308): from the endpoints, and what the switches' other ports learned. */
  hostLinks(): HostLink[] {
    const hosts = this.db.all<{ id: number; management_ip: string; own: number }>(
      `SELECT d.id, d.management_ip, EXISTS (SELECT 1 FROM interfaces i WHERE i.device_id = d.id AND i.mac <> '') AS own
       FROM devices d WHERE d.polled_via IN ${HYPERVISOR_SQL} OR d.id IN (SELECT device_id FROM virtual_machines)`,
    );
    if (hosts.length === 0) return [];
    const macs = this.#hostMacs();
    const sightings = this.db.all<Sighting>(
      `SELECT device_id AS deviceId, interface, mac FROM host_sightings
       UNION SELECT device_id, interface, mac FROM endpoints WHERE mac IN (SELECT mac FROM virtual_machine_nics UNION
         SELECT i.mac FROM interfaces i JOIN devices d ON d.id = i.device_id WHERE i.mac <> '' AND (d.polled_via IN ${HYPERVISOR_SQL} OR d.id IN (SELECT device_id FROM virtual_machines)))
       ORDER BY 1, 2, 3`,
    );
    // Proxmox VE does not say its hosts' MAC addresses: the address a host is managed at finds it among the endpoints.
    for (const host of hosts) {
      if (host.own || !host.management_ip) continue;
      const found = this.db.all<Sighting>("SELECT device_id AS deviceId, interface, mac FROM endpoints WHERE instr(',' || ips || ',', ?) > 0", [`,${host.management_ip},`]);
      if (new Set(found.map((item) => item.mac)).size !== 1) continue;
      const holder = this.interfacesOf([host.id]).find((item) => addressesOf(item).some((entry) => entry.address === host.management_ip));
      macs.push({ mac: found[0]!.mac, hostId: host.id, interface: holder?.name ?? "", own: true });
      sightings.push(...found);
    }
    return hostLinks(macs, sightings);
  }

  /** How many of these a network's hosts have, for its scan's log. */
  hostLinkCount(networkId: number): number {
    const own = new Set(this.db.all<{ id: number }>("SELECT id FROM devices WHERE network_id = ?", [networkId]).map((row) => row.id));
    return this.hostLinks().filter((link) => own.has(link.hostId)).length;
  }

  /** How many endpoints these devices hold, and how many of the devices hold one. */
  endpointTotals(deviceIds: number[]): { endpoints: number; devices: number } {
    if (deviceIds.length === 0) return { endpoints: 0, devices: 0 };
    const row = this.db.get<{ endpoints: number; devices: number }>(
      `SELECT COUNT(*) AS endpoints, COUNT(DISTINCT device_id) AS devices FROM endpoints WHERE device_id IN (${deviceIds.map(() => "?").join(", ")})`,
      deviceIds,
    );
    return { endpoints: row?.endpoints ?? 0, devices: row?.devices ?? 0 };
  }

  /** Delete endpoints not seen for `days` days. Returns how many. */
  pruneEndpoints(days: number): number {
    const cutoff = new Date(Date.now() - days * 86400000).toISOString();
    return Number(this.db.run("DELETE FROM endpoints WHERE last_seen_at < ?", [cutoff]).changes);
  }

  /** Delete the endpoints of a network's devices, when the network stops collecting them. Returns how many. */
  purgeEndpoints(networkId: number): number {
    this.db.run("DELETE FROM host_sightings WHERE device_id IN (SELECT id FROM devices WHERE network_id = ?)", [networkId]);
    return Number(this.db.run("DELETE FROM endpoints WHERE device_id IN (SELECT id FROM devices WHERE network_id = ?)", [networkId]).changes);
  }

  endpoints(deviceId: number): PublicEndpoint[] {
    if (!this.byId(deviceId)) httpFail("not_found", "Device not found.");
    return this.db
      .all<EndpointRow>("SELECT * FROM endpoints WHERE device_id = ?", [deviceId])
      .map((row) => ({
        interface: row.interface,
        vlan: row.vlan,
        mac: row.mac,
        ips: row.ips ? row.ips.split(",") : [],
        firstSeenAt: row.first_seen_at,
        lastSeenAt: row.last_seen_at,
      }))
      .sort((a, b) => byPort(a, b));
  }

  /** A node was renamed (#163): the devices it read say so. */
  renamePolledNode(from: string, to: string): void {
    this.db.run("UPDATE devices SET polled_node = ? WHERE polled_node = ?", [to, from]);
  }

  /** Store the SSH host key a device presented, or "" to forget it. Either ends a changed key (#254). */
  setHostKey(id: number, hostKey: string): void {
    this.db.run("UPDATE devices SET ssh_host_key = ?, host_key_changed_at = '' WHERE id = ?", [hostKey, id]);
  }

  /** The device at this address presented another SSH host key than the one stored: note when that began. */
  noteHostKeyChanged(address: string): void {
    this.db.run("UPDATE devices SET host_key_changed_at = ? WHERE management_ip = ? AND ssh_host_key <> '' AND host_key_changed_at = ''", [nowIso(), address]);
  }

  update(id: number, fields: { role?: string; site?: string }): DeviceRow {
    const row = this.byId(id) ?? httpFail("not_found", "Device not found.");
    this.db.run("UPDATE devices SET role = ?, site = ? WHERE id = ?", [fields.role ?? row.role, fields.site ?? row.site, id]);
    return this.byId(id)!;
  }

  /**
   * Age a network's devices after a completed scan (#40). Removal first: a
   * device not seen for removeDays is deleted. Then one not seen for
   * staleDays is marked stale. A device that answers TCP (status reachable)
   * is still there and is neither. 0 turns a timer off. Returns the ids
   * removed and marked.
   */
  age(networkId: number, staleDays: number, removeDays: number, now = Date.now()): { removed: number[]; stale: number[] } {
    const cutoff = (days: number) => new Date(now - days * 86_400_000).toISOString();
    return this.db.transaction(() => {
      const removed =
        removeDays > 0
          ? this.db
              .all<{ id: number }>("SELECT id FROM devices WHERE network_id = ? AND status <> 'reachable' AND last_seen_at < ? ORDER BY id", [
                networkId,
                cutoff(removeDays),
              ])
              .map((row) => row.id)
          : [];
      const at = new Date(now).toISOString();
      for (const id of removed) {
        // Kept so a NetBox output (#75) can tell a device Remove after took out from one removed another way.
        const row = this.byId(id);
        this.db.run("INSERT OR REPLACE INTO aged_out_devices (device_id, network_id, name, removed_at) VALUES (?, ?, ?, ?)", [
          id,
          networkId,
          row ? row.sys_name || row.management_ip : "",
          at,
        ]);
        this.db.run("DELETE FROM devices WHERE id = ?", [id]);
      }
      const stale =
        staleDays > 0
          ? this.db
              .all<{ id: number }>(
                "SELECT id FROM devices WHERE network_id = ? AND stale_since IS NULL AND status <> 'reachable' AND last_seen_at < ? ORDER BY id",
                [networkId, cutoff(staleDays)],
              )
              .map((row) => row.id)
          : [];
      for (const id of stale) this.db.run("UPDATE devices SET stale_since = ? WHERE id = ?", [at, id]);
      return { removed, stale };
    });
  }

  /** Whether a network's Remove after timer removed this device (#40), not a person or a deleted network. */
  agedOut(id: number): boolean {
    return this.db.get("SELECT device_id FROM aged_out_devices WHERE device_id = ?", [id]) !== undefined;
  }

  /** Forget aged-out devices removed more than `days` ago, with the change history. */
  pruneAgedOut(days: number, now = Date.now()): number {
    return Number(this.db.run("DELETE FROM aged_out_devices WHERE removed_at < ?", [new Date(now - days * 86_400_000).toISOString()]).changes);
  }

  /**
   * After a network's Stale after changes: a device that would not be stale
   * under the new timer (off, or seen within it) is not stale any more.
   */
  unstale(networkId: number, staleDays: number, now = Date.now()): number {
    if (staleDays === 0) return Number(this.db.run("UPDATE devices SET stale_since = NULL WHERE network_id = ? AND stale_since IS NOT NULL", [networkId]).changes);
    const cutoff = new Date(now - staleDays * 86_400_000).toISOString();
    return Number(
      this.db.run("UPDATE devices SET stale_since = NULL WHERE network_id = ? AND stale_since IS NOT NULL AND last_seen_at >= ?", [networkId, cutoff]).changes,
    );
  }

  delete(id: number): DeviceRow {
    const row = this.byId(id) ?? httpFail("not_found", "Device not found.");
    this.db.run("DELETE FROM devices WHERE id = ?", [id]);
    return row;
  }

  /**
   * Give every device the model and vendor NerdPoll and the MIBs name it by now (#286, #291), without a scan. `before` has the
   * vendors' names until now: only a vendor known by its number or by such a name changes. Returns the devices that got
   * a name.
   */
  nameByMibs(names: (sysObjectId: string) => { product: string; vendor: string }, before: ReadonlyMap<number, string>): number[] {
    const rows = this.db.all<{ id: number; sys_object_id: string; sys_object_name: string; vendor: string }>(
      "SELECT id, sys_object_id, sys_object_name, vendor FROM devices WHERE sys_object_id <> ''",
    );
    const named: number[] = [];
    this.db.transaction(() => {
      for (const row of rows) {
        const now = names(row.sys_object_id);
        const enterprise = enterpriseOf(row.sys_object_id) ?? 0;
        const number = `Enterprise ${enterprise}`;
        const vendor = row.vendor === number || (row.vendor !== "" && row.vendor === before.get(enterprise)) ? now.vendor || number : row.vendor;
        if (now.product === row.sys_object_name && vendor === row.vendor) continue;
        this.db.run("UPDATE devices SET sys_object_name = ?, vendor = ? WHERE id = ?", [now.product, vendor, row.id]);
        if ((now.product && now.product !== row.sys_object_name) || (vendor !== row.vendor && vendor !== number)) named.push(row.id);
      }
    });
    return named;
  }

  toPublic(
    row: DeviceRow & { network_name?: string | null; interface_count?: number; neighbor_count?: number; endpoint_count?: number; snmp_credential_name?: string | null; gnmi_credential_name?: string | null },
  ): PublicDevice {
    return {
      id: row.id,
      networkId: row.network_id,
      networkName: row.network_name ?? "",
      name: row.sys_name || row.management_ip || row.cloud_resource_id,
      managementIp: row.management_ip,
      hostname: row.hostname,
      sysName: row.sys_name,
      sysDescr: row.sys_descr,
      sysObjectId: row.sys_object_id,
      // The MIB object, so nothing for a name from NerdPoll's own list.
      sysObjectName: row.sys_object_name.startsWith("::") ? "" : row.sys_object_name,
      productName: modelOf({ model: "", sys_object_name: row.sys_object_name }),
      sysLocation: row.sys_location,
      sysContact: row.sys_contact,
      uptimeSeconds: row.uptime_seconds,
      vendor: row.vendor,
      platform: row.platform,
      osVersion: row.os_version,
      model: row.model,
      serial: row.serial,
      role: row.role,
      site: row.site,
      status: row.status,
      tcpAnswer: row.tcp_answer ?? "",
      snmpVersion: row.snmp_version,
      snmpCredentialName: row.snmp_credential_name ?? "",
      gnmiCredentialName: row.gnmi_credential_name ?? "",
      polledVia: row.polled_via ?? "snmp",
      polledNode: row.polled_node ?? "",
      cloudResourceId: row.cloud_resource_id ?? "",
      cloudAccount: row.cloud_account ?? "",
      cloudRegion: row.cloud_region ?? "",
      controllerSite: isController(row.polled_via) ? row.controller_site ?? "" : "",
      baseMac: isController(row.polled_via) ? row.base_mac ?? "" : "",
      sshHostKey: row.ssh_host_key,
      hostKeyChangedAt: row.host_key_changed_at || null,
      interfaceCount: row.interface_count ?? 0,
      neighborCount: row.neighbor_count ?? 0,
      endpointCount: row.endpoint_count ?? 0,
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
      lastPolledAt: row.last_polled_at,
      staleSince: row.stale_since ?? null,
    };
  }

  private static SELECT = `
    SELECT d.*, n.name AS network_name, c.name AS snmp_credential_name, g.name AS gnmi_credential_name,
      (SELECT COUNT(*) FROM interfaces i WHERE i.device_id = d.id) AS interface_count,
      (SELECT COUNT(*) FROM neighbors nb WHERE nb.device_id = d.id) AS neighbor_count,
      (SELECT COUNT(*) FROM endpoints e WHERE e.device_id = d.id) AS endpoint_count
    FROM (SELECT *, ip_sort_key(management_ip) AS ip_sort FROM devices) d
    LEFT JOIN networks n ON n.id = d.network_id
    LEFT JOIN credentials c ON c.id = d.snmp_credential_id
    LEFT JOIN credentials g ON g.id = d.gnmi_credential_id AND d.polled_via = 'gnmi'`;

  /** How many devices the filters match: the total of the list they open. */
  count(filter: Omit<DeviceQuery, "page" | "pageSize">): number {
    return this.page({ ...filter, page: 1, pageSize: 1 }).total;
  }

  /** How many devices last answered to each credential (#264): the total of the list with that credentialId. */
  credentialCounts(): Map<number, number> {
    return new Map(
      this.db.all<{ credential_id: number; n: number }>(`SELECT credential_id, COUNT(*) AS n FROM (${CREDENTIAL_DEVICES}) GROUP BY credential_id`).map((row) => [row.credential_id, row.n]),
    );
  }

  /** The credentials one device last answered to, by name. */
  credentialsOf(id: number): { id: number; name: string; kind: string }[] {
    return this.db.all(`SELECT c.id, c.name, c.kind FROM credentials c JOIN (${CREDENTIAL_DEVICES}) u ON u.credential_id = c.id WHERE u.device_id = ? ORDER BY c.kind, c.name COLLATE NOCASE`, [id]);
  }

  page(query: DeviceQuery): { items: PublicDevice[]; total: number; page: number; pageSize: number; pages: number } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (query.search) {
      const forms = searchForms(query.search);
      const like = `%${likeEscape(query.search)}%`;
      where.push(
        `(d.sys_name LIKE ? ESCAPE '\\' OR d.management_ip LIKE ? ESCAPE '\\' OR d.vendor LIKE ? ESCAPE '\\' OR d.platform LIKE ? ESCAPE '\\'
          OR ${MODEL_SQL} LIKE ? ESCAPE '\\' OR d.serial LIKE ? ESCAPE '\\' OR d.sys_location LIKE ? ESCAPE '\\' OR d.site LIKE ? ESCAPE '\\'
          OR d.hostname LIKE ? ESCAPE '\\' OR d.role LIKE ? ESCAPE '\\' OR d.os_version LIKE ? ESCAPE '\\'
          OR d.id IN (SELECT i.device_id FROM interfaces i WHERE i.name LIKE ? ESCAPE '\\' OR i.descr LIKE ? ESCAPE '\\' OR i.alias LIKE ? ESCAPE '\\' OR i.mac LIKE ? ESCAPE '\\')
          OR d.id IN (SELECT a.device_id FROM device_addresses a WHERE a.address LIKE ? ESCAPE '\\')
          OR d.id IN (SELECT e.device_id FROM endpoints e WHERE e.mac LIKE ? ESCAPE '\\' OR e.ips LIKE ? ESCAPE '\\')
          OR d.id IN (SELECT dc.device_id FROM device_components dc WHERE dc.serial LIKE ? ESCAPE '\\')
          OR d.id IN (SELECT ap.device_id FROM access_points ap WHERE ap.name LIKE ? ESCAPE '\\' OR ap.serial LIKE ? ESCAPE '\\' OR ap.ip LIKE ? ESCAPE '\\'
            OR ap.mac LIKE ? ESCAPE '\\' OR ap.ethernet_mac LIKE ? ESCAPE '\\')
          OR d.id IN (SELECT vm.device_id FROM virtual_machines vm LEFT JOIN virtual_machine_nics n ON n.virtual_machine_id = vm.id
            WHERE vm.name LIKE ? ESCAPE '\\' OR vm.host_name LIKE ? ESCAPE '\\' OR n.mac LIKE ? ESCAPE '\\' OR n.ips LIKE ? ESCAPE '\\'))`,
      );
      // An endpoint's MAC matches in any common form: aa:bb:cc, aa-bb-cc, aabb.cc. A component's serial number finds its device (#132), an access point its controller (#295), and a virtual machine its host (#308).
      const mac = forms.mac ? `%${likeEscape(forms.mac)}%` : like;
      const ip = forms.ip ? `%${likeEscape(forms.ip)}%` : like;
      params.push(like, ip, like, like, like, like, like, like, like, like, like, like, like, like, mac, ip, mac, ip, like, like, like, ip, mac, mac, like, like, mac, ip);
    }
    if (query.status) {
      where.push("d.status = ?");
      params.push(query.status);
    }
    if (query.networkId) {
      where.push("d.network_id = ?");
      params.push(query.networkId);
    }
    const fields = deviceFieldSql(query, "d");
    where.push(...fields.sql);
    params.push(...fields.params);
    if (query.stale !== undefined) where.push(query.stale ? "d.stale_since IS NOT NULL" : "d.stale_since IS NULL");
    if (query.hostKeyChanged !== undefined) where.push(query.hostKeyChanged ? "COALESCE(d.host_key_changed_at, '') <> ''" : "COALESCE(d.host_key_changed_at, '') = ''");
    if (query.credentialId) {
      where.push(`d.id IN (SELECT device_id FROM (${CREDENTIAL_DEVICES}) WHERE credential_id = ?)`);
      params.push(query.credentialId);
    }
    if (query.newWithinHours) {
      where.push("d.first_seen_at >= ?");
      params.push(new Date(Date.now() - query.newWithinHours * 3600_000).toISOString());
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total =
      this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM (SELECT *, ip_sort_key(management_ip) AS ip_sort FROM devices) d ${clause}`, params)?.n ?? 0;
    const pages = Math.max(1, Math.ceil(total / query.pageSize));
    const page = Math.min(Math.max(1, query.page), pages);
    // With no sort chosen, the device a search names exactly comes first (#252).
    const exact: (string | number)[] = [];
    let first = "";
    if (query.search && !query.sort) {
      const forms = searchForms(query.search);
      first = `CASE WHEN d.sys_name = ? COLLATE NOCASE OR d.hostname = ? COLLATE NOCASE OR d.serial = ? COLLATE NOCASE OR d.management_ip = ?
        OR d.id IN (SELECT a.device_id FROM device_addresses a WHERE a.address = ?) OR d.id IN (SELECT i.device_id FROM interfaces i WHERE i.mac = ?) THEN 0 ELSE 1 END, `;
      exact.push(query.search, query.search, query.search, forms.ip || query.search, forms.ip || query.search, forms.mac || query.search);
    }
    const order = `${first}${SORT_SQL[query.sort ?? "name"]} ${query.dir === "desc" ? "DESC" : "ASC"}, d.id ASC`;
    const rows = this.db.all<DeviceRow & { network_name: string | null }>(
      `${DeviceStore.SELECT} ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`,
      [...params, ...exact, query.pageSize, (page - 1) * query.pageSize],
    );
    return { items: rows.map((row) => this.toPublic(row)), total, page, pageSize: query.pageSize, pages };
  }

  /**
   * Why a search found each device (#252), by device id: a serial number, a site, a port with its address or
   * description, or a host on a port. Nothing for a device whose match a column of the list shows.
   */
  searchMatches(devices: PublicDevice[], search: string | undefined): Map<number, SearchMatch> {
    const out = new Map<number, SearchMatch>();
    if (!search) return out;
    const forms = searchForms(search);
    const text = search.toLowerCase();
    const holds = (value: string) => value !== "" && (value.toLowerCase().includes(text) || (forms.mac !== "" && value.includes(forms.mac)) || (forms.ip !== "" && value.includes(forms.ip)));
    const left = devices.filter((device) => ![device.name, device.managementIp, device.vendor, device.platform, device.osVersion, device.model || device.productName, device.role].some(holds));
    if (left.length === 0) return out;
    const ids = left.map((device) => device.id);
    const marks = ids.map(() => "?").join(", ");
    const found = new Map<number, string[]>();
    const add = (id: number, match: string) => found.set(id, [...(found.get(id) ?? []), match]);
    for (const device of left) {
      if (holds(device.serial)) add(device.id, `Serial number ${device.serial}`);
      if (holds(device.site)) add(device.id, `Site ${device.site}`);
      if (holds(device.sysLocation)) add(device.id, `Location ${device.sysLocation}`);
    }
    for (const row of this.interfacesOf(ids)) {
      const value = [...addressesOf(row).map((entry) => entry.address), row.mac, row.alias, row.descr === row.name ? "" : row.descr].find(holds);
      if (value !== undefined || holds(row.name)) add(row.device_id, value === undefined ? row.name : `${row.name} · ${value}`);
    }
    for (const row of this.db.all<{ device_id: number; interface: string; mac: string; ips: string }>(`SELECT device_id, interface, mac, ips FROM endpoints WHERE device_id IN (${marks}) ORDER BY id`, ids)) {
      const value = [...row.ips.split(","), row.mac].find(holds);
      if (value !== undefined) add(row.device_id, `Host on ${row.interface} · ${value}`);
    }
    for (const row of this.componentsOf(ids)) if (holds(row.serial)) add(row.device_id, `${row.name || row.descr || row.model || "Part"} · serial number ${row.serial}`);
    for (const row of this.db.all<AccessPointRow>(`SELECT * FROM access_points WHERE device_id IN (${marks}) ORDER BY id`, ids)) {
      const value = [row.serial, row.ip, row.mac, row.ethernet_mac].find(holds);
      if (value !== undefined || holds(row.name)) add(row.device_id, `Access point ${row.name || row.mac}${value === undefined ? "" : ` · ${value}`}`);
    }
    for (const item of this.virtualMachinesOf(ids)) {
      const value = [item.hostName, ...item.interfaces.flatMap((nic) => [...nic.ips, nic.mac])].find(holds);
      if (value !== undefined || holds(item.name)) add(item.device_id, `${item.kind === "container" ? "Container" : "Virtual machine"} ${item.name}${value === undefined ? "" : ` · ${value}`}`);
    }
    for (const [id, matches] of found) out.set(id, { text: matches[0]!, more: matches.length - 1 });
    return out;
  }

  /** The device that owns an address: its management address, or an address on one of its interfaces. */
  idByAddress(address: string): number | null {
    if (!address) return null;
    const needle = `"address":${JSON.stringify(address)}`;
    const row =
      this.db.get<{ id: number }>(`SELECT id FROM devices WHERE management_ip = ? AND ${POLLED}`, [address]) ??
      this.db.get<{ id: number }>("SELECT device_id AS id FROM interfaces WHERE instr(ipv4, ?) > 0 OR instr(ipv6, ?) > 0 ORDER BY device_id LIMIT 1", [needle, needle]);
    return row?.id ?? null;
  }

  /**
   * The device that holds an address on an interface in a VRF, or in no VRF:
   * a peer in a VRF may share its address with a device in another one. When
   * several do, only one in the same VRF counts.
   */
  idByAddressInVrf(address: string, vrf: string, exceptId: number): number | null {
    if (!address) return null;
    const needle = `"address":${JSON.stringify(address)}`;
    const rows = this.db
      .all<{ id: number; vrf: string }>("SELECT device_id AS id, vrf FROM interfaces WHERE (instr(ipv4, ?) > 0 OR instr(ipv6, ?) > 0) AND device_id <> ?", [needle, needle, exceptId])
      .filter((row) => row.vrf === vrf || row.vrf === "");
    const pick = (list: { id: number }[]) => [...new Set(list.map((row) => row.id))];
    const all = pick(rows);
    if (all.length === 1) return all[0]!;
    const same = pick(rows.filter((row) => row.vrf === vrf));
    return same.length === 1 ? same[0]! : null;
  }

  /**
   * The router with a router ID, for a peer with no address of its own to go
   * by (an OSPFv3 neighbor, or a session over link-local addresses): the one
   * device whose sessions report that ID as their own, else the device that
   * holds it as an address (a loopback).
   */
  idByRouterId(routerId: string, exceptId: number): number | null {
    if (!routerId) return null;
    const own = this.db.all<{ id: number }>("SELECT DISTINCT device_id AS id FROM routing_peers WHERE local_id = ? AND device_id <> ?", [routerId, exceptId]);
    if (own.length > 0) return own.length === 1 ? own[0]!.id : null;
    const holder = this.idByAddress(routerId);
    return holder === exceptId ? null : holder;
  }

  /**
   * The device at the far end of each routing peer, by peer id; null when NerdPoll holds none.
   * The device page and the topology export (#72) both name peers this way.
   */
  knownPeerDevices(peers: RoutingPeerRow[]): Map<number, number | null> {
    // A peer that a hybrid join pairs with a session on another device is that device. A link-local
    // address (a tunnel's inside address) is reused across tunnels and clouds: on its own it names no device.
    const joined = new Map<number, number>();
    if (peers.some((peer) => peer.protocol === "bgp")) {
      for (const join of this.hybrid().joins) {
        if (join.cloudPeerId !== undefined) joined.set(join.cloudPeerId, join.terrestrial.deviceId);
        if (join.polledPeerId !== undefined) joined.set(join.polledPeerId, join.cloud.deviceId);
      }
    }
    const out = new Map<number, number | null>();
    for (const peer of peers) {
      out.set(
        peer.id,
        joined.get(peer.id) ??
          (!peer.remote_address || (isLocalOnly(peer.remote_address) && ipFamily(peer.remote_address) === 6)
            ? this.idByRouterId(peer.remote_id, peer.device_id)
            : isLocalOnly(peer.remote_address)
              ? null
              : peer.vrf
                ? this.idByAddressInVrf(peer.remote_address, peer.vrf, peer.device_id)
                : this.idByAddress(peer.remote_address)),
      );
    }
    return out;
  }

  /** Every endpoint these devices hold, in port order within each device. */
  /** The interfaces of several devices, by device and then by ifIndex. */
  interfacesOf(deviceIds: number[]): InterfaceRow[] {
    if (deviceIds.length === 0) return [];
    const rows: InterfaceRow[] = [];
    // SQLite allows 32766 parameters; a whole-inventory export can name more devices than that.
    for (let at = 0; at < deviceIds.length; at += 10_000) {
      const part = deviceIds.slice(at, at + 10_000);
      rows.push(...this.db.all<InterfaceRow>(`SELECT * FROM interfaces WHERE device_id IN (${part.map(() => "?").join(",")}) ORDER BY device_id, if_index`, part));
    }
    return rows;
  }

  /** Interfaces across the inventory, a page at a time: by device name, then ifIndex. */
  interfacePage(query: InterfacePageQuery): { items: (InterfaceRow & PartDevice)[]; total: number } {
    const { where, params } = partFilter(query, "i.device_id");
    if (query.status) {
      where.push("i.oper_status = ?");
      params.push(query.status);
    }
    if (query.vlan !== undefined) {
      // As the device page shows them: an access port in the VLAN, and a trunk that carries it, where no list means every VLAN.
      where.push(
        `((i.switchport_mode = 'access' AND i.access_vlan = ?)
          OR (i.switchport_mode = 'trunk' AND (i.trunk_vlans IS NULL OR i.native_vlan = ? OR vlan_in_list(i.trunk_vlans, ?) = 1)))`,
      );
      params.push(query.vlan, query.vlan, query.vlan);
    }
    if (query.search) {
      const like = `%${likeEscape(query.search)}%`;
      const forms = searchForms(query.search);
      where.push(
        `(i.name LIKE ? ESCAPE '\\' OR i.descr LIKE ? ESCAPE '\\' OR i.alias LIKE ? ESCAPE '\\' OR i.vrf LIKE ? ESCAPE '\\' OR i.mac LIKE ? ESCAPE '\\'
          OR (i.device_id, i.if_index) IN (SELECT a.device_id, a.if_index FROM device_addresses a WHERE a.address LIKE ? ESCAPE '\\'))`,
      );
      params.push(like, like, like, like, forms.mac ? `%${likeEscape(forms.mac)}%` : like, forms.ip ? `%${likeEscape(forms.ip)}%` : like);
    }
    return this.partPage<InterfaceRow>("interfaces i", "i.*", "i.device_id", "i.if_index", where, params, query, query.sort && query.sort !== "device" ? INTERFACE_SORT_SQL[query.sort] : undefined);
  }

  /** Endpoints across the inventory, a page at a time: by device name, then port, VLAN, and MAC. */
  endpointPage(query: EndpointPageQuery): { items: (PublicEndpoint & PartDevice)[]; total: number } {
    const { where, params } = partFilter(query, "e.device_id");
    if (query.vlan !== undefined) {
      where.push("e.vlan = ?");
      params.push(query.vlan);
    }
    if (query.seenSince) {
      where.push("e.last_seen_at >= ?");
      params.push(query.seenSince);
    }
    if (query.search) {
      const like = `%${likeEscape(query.search)}%`;
      const forms = searchForms(query.search);
      where.push("(e.interface LIKE ? ESCAPE '\\' OR e.mac LIKE ? ESCAPE '\\' OR e.ips LIKE ? ESCAPE '\\')");
      params.push(like, forms.mac ? `%${likeEscape(forms.mac)}%` : like, forms.ip ? `%${likeEscape(forms.ip)}%` : like);
    }
    const { items, total } = this.partPage<EndpointRow>("endpoints e", "e.*", "e.device_id", "e.interface, e.vlan, e.mac", where, params, query, query.sort && query.sort !== "device" ? ENDPOINT_SORT_SQL[query.sort] : undefined);
    return {
      items: items.map((row) => ({
        device_id: row.device_id,
        device_name: row.device_name,
        device_ip: row.device_ip,
        network_id: row.network_id,
        network_name: row.network_name,
        interface: row.interface,
        vlan: row.vlan,
        mac: row.mac,
        ips: row.ips ? row.ips.split(",") : [],
        firstSeenAt: row.first_seen_at,
        lastSeenAt: row.last_seen_at,
      })),
      total,
    };
  }

  private partPage<T>(table: string, columns: string, deviceColumn: string, order: string, where: string[], params: (string | number)[], query: PartQuery, sort?: { empty?: string; by: string }): { items: (T & PartDevice)[]; total: number } {
    const from = `FROM ${table} JOIN devices d ON d.id = ${deviceColumn} LEFT JOIN networks n ON n.id = d.network_id ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`;
    const total = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n ${from}`, params)?.n ?? 0;
    const dir = query.dir === "desc" ? "DESC" : "ASC";
    const first = sort ? `${sort.empty ? `(${sort.empty}), ` : ""}${sort.by.split(/, (?=COALESCE)/).map((part) => `${part} ${dir}`).join(", ")}, device_name COLLATE NOCASE` : `device_name COLLATE NOCASE ${dir}`;
    const items = this.db.all<T & PartDevice>(
      `SELECT ${columns}, d.id AS device_id, ${DEVICE_NAME_SQL} AS device_name, d.management_ip AS device_ip, d.network_id AS network_id, COALESCE(n.name, '') AS network_name
       ${from} ORDER BY ${first}, d.id, ${order} LIMIT ? OFFSET ?`,
      [...params, query.pageSize, (query.page - 1) * query.pageSize],
    );
    return { items, total };
  }

  endpointsOf(deviceIds: number[]): (PublicEndpoint & { deviceId: number })[] {
    if (deviceIds.length === 0) return [];
    const rows = this.db.all<EndpointRow>(`SELECT * FROM endpoints WHERE device_id IN (${deviceIds.map(() => "?").join(",")})`, deviceIds);
    return rows
      .map((row) => ({
        deviceId: row.device_id,
        interface: row.interface,
        vlan: row.vlan,
        mac: row.mac,
        ips: row.ips ? row.ips.split(",") : [],
        firstSeenAt: row.first_seen_at,
        lastSeenAt: row.last_seen_at,
      }))
      .sort((a, b) => a.deviceId - b.deviceId || byPort(a, b));
  }

  detail(id: number): {
    device: PublicDevice;
    cloud: CloudDetails | null;
    interfaces: InterfaceRow[];
    vlans: VlanRow[];
    neighbors: (NeighborRow & { known_device_id: number | null; access_point: NeighborAccessPoint | null; virtual_machine: NamedVirtualMachine | null })[];
    routingPeers: (RoutingPeerRow & { known_device_id: number | null })[];
  } {
    const row = this.db.get<DeviceRow>(`${DeviceStore.SELECT} WHERE d.id = ?`, [id]) ?? httpFail("not_found", "Device not found.");
    const interfaces = this.db.all<InterfaceRow>("SELECT * FROM interfaces WHERE device_id = ? ORDER BY if_index", [id]);
    const neighbors = this.db.all<NeighborRow & { known_device_id: number | null }>(
      `SELECT nb.*, (SELECT d.id FROM devices d WHERE (nb.remote_ip <> '' AND d.management_ip = nb.remote_ip)
          OR (nb.remote_name <> '' AND (d.sys_name = nb.remote_name COLLATE NOCASE OR d.hostname = nb.remote_name COLLATE NOCASE)) LIMIT 1) AS known_device_id
       FROM neighbors nb WHERE nb.device_id = ? ORDER BY nb.local_interface, nb.protocol`,
      [id],
    );
    const accessPoints = this.db.all<AccessPointRow & { controller: string }>(
      `SELECT ap.*, ${DEVICE_NAME_SQL} AS controller FROM access_points ap JOIN devices d ON d.id = ap.device_id WHERE d.network_id = ? ORDER BY ap.id`,
      [row.network_id],
    );
    const accessPointOf = accessPointFinder(accessPoints, () => row.network_id);
    const machines = this.virtualMachinesByMac(neighbors.map((neighbor) => neighbor.remote_chassis_id));
    const named = neighbors.map((neighbor) => {
      const found = neighbor.known_device_id === null ? (accessPointOf(neighbor) as (typeof accessPoints)[number] | undefined) : undefined;
      return { ...neighbor, access_point: found ? { name: found.name, model: found.model, serial: found.serial, controllerId: found.device_id, controllerName: found.controller } : null, virtual_machine: machines.get(neighbor.remote_chassis_id) ?? null };
    });
    const peers = this.db.all<RoutingPeerRow>("SELECT * FROM routing_peers WHERE device_id = ? ORDER BY protocol, remote_address", [id]);
    const known = this.knownPeerDevices(peers);
    const routingPeers = peers.map((peer) => ({ ...peer, known_device_id: known.get(peer.id) ?? null }));
    let cloud: CloudDetails | null = null;
    if (row.cloud_resource_id) {
      try {
        cloud = JSON.parse(row.cloud_details) as CloudDetails;
      } catch {
        cloud = { facts: {}, routes: [] };
      }
    }
    const vlans = this.db.all<VlanRow>("SELECT * FROM vlans WHERE device_id = ? ORDER BY vlan_id", [id]);
    return { device: this.toPublic(row), cloud, interfaces, vlans, neighbors: named, routingPeers };
  }

  /** The links a device takes part in, as the consumers draw them, seen from this device. */
  linksOf(id: number): {
    kind: string;
    label: string;
    inferred: boolean;
    localInterface: string;
    remoteDeviceId: number | null;
    remoteName: string;
    remoteInterface: string;
    members: { localInterface: string; remoteInterface: string }[];
    /** The ends where spanning tree does not forward (#300). */
    blocked: ("local" | "remote")[];
  }[] {
    const row = this.byId(id) ?? httpFail("not_found", "Device not found.");
    const data = this.forNetwork(row.network_id, id);
    const names = new Map(data.devices.map((device) => [device.id, device.sys_name || device.management_ip || device.cloud_resource_id]));
    const out = [];
    for (const link of deriveLinks(data)) {
      const sides =
        link.a.deviceId === id ? [link.a, link.b] : link.b.deviceId === id ? [link.b, link.a] : null;
      if (!sides) continue;
      const [local, remote] = sides as [DerivedLink["a"], DerivedLink["b"]];
      out.push({
        kind: link.kind,
        label: link.label,
        inferred: link.inferred,
        localInterface: local.interface,
        remoteDeviceId: remote.deviceId ?? remote.external?.deviceId ?? null,
        remoteName: remote.deviceId !== null ? (names.get(remote.deviceId) ?? "") : (remote.external?.label ?? ""),
        remoteInterface: remote.interface,
        members: (link.members ?? []).map((pair) =>
          link.a.deviceId === id ? { localInterface: pair.a, remoteInterface: pair.b } : { localInterface: pair.b, remoteInterface: pair.a },
        ),
        blocked: (link.blocked ?? []).map((end) => ((end === "a") === (link.a.deviceId === id) ? "local" : "remote")),
      });
    }
    return out;
  }

  /**
   * What change history compares (#36): the network's devices, their
   * interfaces and routing peers, and its links as the consumers draw them.
   */
  networkState(networkId: number): NetworkState {
    const data = this.forNetwork(networkId);
    const names = new Map(data.devices.map((row) => [row.id, row.sys_name || row.management_ip || row.cloud_resource_id || `device ${row.id}`]));
    const state: NetworkState = { devices: new Map(), interfaces: new Map(), links: new Map(), peers: new Map(), components: new Map(), redundancy: new Map(), spanningTree: new Map() };
    for (const row of data.devices) {
      state.devices.set(row.id, {
        name: names.get(row.id)!,
        status: row.status,
        osVersion: row.os_version,
        serial: row.serial,
        firstSeenAt: row.first_seen_at,
        stale: row.stale_since !== null,
        hostKeyChanged: row.host_key_changed_at !== "",
      });
    }
    for (const item of data.interfaces) {
      const addresses = addressesOf(item)
        .map((entry) => `${entry.address}/${entry.prefix}`)
        .sort()
        .join(", ");
      state.interfaces.set(`${item.device_id}|${item.name}`, { deviceId: item.device_id, name: item.name, oper: item.oper_status, addresses });
    }
    // Hardware (#132), keyed as componentKeys names it within each device.
    const byDevice = new Map<number, ComponentRow[]>();
    for (const row of this.componentsOf(data.devices.map((device) => device.id))) {
      const list = byDevice.get(row.device_id) ?? [];
      list.push(row);
      byDevice.set(row.device_id, list);
    }
    for (const [deviceId, rows] of byDevice) {
      componentKeys(rows).forEach((key, i) => {
        const row = rows[i]!;
        state.components!.set(`${deviceId}|${key}`, {
          deviceId,
          label: row.name || row.descr || row.model || `${row.class} ${row.ent_index}`,
          model: row.model,
          serial: row.serial,
          chassis: row.class === "chassis",
        });
      });
    }
    for (const peer of data.routingPeers) {
      const remote = peer.protocol === "ospf" || peer.protocol === "isis" ? peer.remote_id || peer.remote_address : peer.remote_address || peer.remote_id;
      const text = `${PROTOCOL_NAME[peer.protocol]} ${remote}${peer.remote_as ? ` AS ${peer.remote_as}` : ""}${peer.vrf ? ` in VRF ${peer.vrf}` : ""}`;
      state.peers.set(`${peer.device_id}|${peer.protocol}|${peer.vrf}|${remote}`, { deviceId: peer.device_id, text, up: peer.up === 1 });
    }
    for (const row of data.redundancy ?? []) {
      state.redundancy!.set(`${row.device_id}|${row.kind}|${row.interface}|${row.group_id}`, { deviceId: row.device_id, text: redundancySubject(row), role: redundancyRole(row), state: roleText(row), unit: row.unit });
    }
    for (const [deviceId, tree] of spanningTrees(data.devices, data.spanningTree)) {
      state.spanningTree!.set(deviceId, { rootMac: tree.root.mac, root: tree.root.name || tree.root.mac, blocked: tree.blocked });
    }
    for (const link of deriveLinks(data)) {
      // A switch forgets a quiet MAC address in minutes: that is no change to the network (#308).
      if (link.kind === "mac") continue;
      const other = link.b.deviceId ?? link.b.external?.deviceId ?? null;
      state.links.set(linkKey(link), {
        a: link.a.deviceId,
        b: link.b.deviceId,
        other,
        text: linkText(link, names),
        hybrid: link.b.deviceId === null && link.b.external?.deviceId !== undefined,
      });
    }
    // Each device's newest configuration backup (#134): a newer one after a scan is a configuration change.
    state.configs = new Map();
    const ids = data.devices.map((device) => device.id);
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const rows = this.db.all<{ device_id: number; id: number; lines_added: number | null; lines_removed: number | null }>(
        `SELECT device_id, id, lines_added, lines_removed FROM config_backups
         WHERE id IN (SELECT MAX(id) FROM config_backups WHERE device_id IN (${chunk.map(() => "?").join(", ")}) GROUP BY device_id)`,
        chunk,
      );
      for (const row of rows) state.configs.set(row.device_id, { backupId: row.id, added: row.lines_added, removed: row.lines_removed });
    }
    return state;
  }

  /** Everything the consumers need for one network. */
  forNetwork(networkId: number | null, onlyDeviceId?: number): NetworkData {
    const devices =
      networkId === null
        ? this.db.all<DeviceRow>("SELECT * FROM devices WHERE id = ?", [onlyDeviceId ?? 0])
        : this.db.all<DeviceRow>("SELECT * FROM devices WHERE network_id = ? ORDER BY sys_name COLLATE NOCASE, management_ip", [networkId]);
    return this.#dataFor(devices);
  }

  /**
   * Several networks as one (#54), for a combined diagram: their devices
   * together, so links between them, hybrid joins included, end on real
   * devices. Joins to a network outside the list keep their far end at the edge.
   */
  forNetworks(networkIds: number[]): NetworkData {
    if (networkIds.length === 0) return { devices: [], interfaces: [], neighbors: [], routingPeers: [], declaredLinks: [] };
    const devices = this.db.all<DeviceRow>(
      `SELECT * FROM devices WHERE network_id IN (${networkIds.map(() => "?").join(",")}) ORDER BY sys_name COLLATE NOCASE, management_ip`,
      networkIds,
    );
    return this.#dataFor(devices);
  }

  #dataFor(devices: DeviceRow[]): NetworkData {
    const ids = devices.map((device) => device.id);
    if (ids.length === 0) return { devices, interfaces: [], neighbors: [], routingPeers: [], declaredLinks: [] };
    const marks = ids.map(() => "?").join(",");
    const data: NetworkData = {
      devices,
      interfaces: this.db.all<InterfaceRow>(`SELECT * FROM interfaces WHERE device_id IN (${marks}) ORDER BY device_id, if_index`, ids),
      neighbors: this.db.all<NeighborRow>(`SELECT * FROM neighbors WHERE device_id IN (${marks}) ORDER BY device_id, id`, ids),
      routingPeers: this.db.all<RoutingPeerRow>(`SELECT * FROM routing_peers WHERE device_id IN (${marks}) ORDER BY device_id, id`, ids),
      declaredLinks: this.db.all<DeclaredLinkRow>(`SELECT * FROM declared_links WHERE device_id IN (${marks}) ORDER BY device_id, id`, ids),
      vlans: this.db.all<VlanRow>(`SELECT * FROM vlans WHERE device_id IN (${marks}) ORDER BY device_id, vlan_id`, ids),
      redundancy: this.db.all<RedundancyRow>(`SELECT * FROM redundancy WHERE device_id IN (${marks}) ORDER BY device_id, id`, ids),
      spanningTree: this.db.all<SpanningTreeRow>(`SELECT * FROM spanning_tree WHERE device_id IN (${marks}) ORDER BY device_id`, ids),
      accessPoints: this.db.all<AccessPointRow>(`SELECT * FROM access_points WHERE device_id IN (${marks}) ORDER BY device_id, id`, ids),
      ipsecTunnels: this.db.all<IpsecTunnelRow>(`SELECT * FROM ipsec_tunnels WHERE device_id IN (${marks}) ORDER BY device_id, id`, ids),
    };
    const here = new Set(ids);
    const machines = this.virtualMachinesOf(ids);
    if (machines.length > 0) data.virtualMachines = machines;
    const placed = this.hostLinks().filter((link) => here.has(link.switchId) || here.has(link.hostId));
    if (placed.length > 0) {
      const away = [...new Set(placed.flatMap((link) => [link.switchId, link.hostId]))].filter((id) => !here.has(id));
      data.hosts = { links: placed, devices: away.length > 0 ? this.db.all<DeviceRow>(`SELECT * FROM devices WHERE id IN (${away.map(() => "?").join(",")})`, away) : [] };
    }
    const named = [...new Set(data.neighbors.map((item) => item.remote_controller_id).filter(Boolean))].filter((id) => !devices.some((device) => device.controller_id === id));
    if (named.length > 0) {
      data.managedElsewhere = this.db.all<DeviceRow>(`SELECT * FROM devices WHERE controller_id IN (${named.map(() => "?").join(",")})`, named);
    }
    const { joins, devices: rows } = this.hybrid();
    const own = new Set(ids);
    const touching = joins.filter((join) => own.has(join.cloud.deviceId) || own.has(join.terrestrial.deviceId));
    if (touching.length > 0) {
      const far = new Set(touching.flatMap((join) => [join.cloud.deviceId, join.terrestrial.deviceId]).filter((id) => !own.has(id)));
      data.hybrid = { joins: touching, devices: [...far].map((id) => rows.get(id)).filter((row): row is DeviceRow => row !== undefined) };
    }
    return data;
  }

  /**
   * Hybrid joins across the whole inventory: cloud links and BGP sessions that
   * end on a polled device (devices/hybrid.ts). Worked out from what is stored,
   * each time it is asked for, so they follow every scan of either side.
   */
  hybrid(): HybridResult & { devices: Map<number, DeviceRow> } {
    const cloudCount = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM devices WHERE polled_via IN ${CLOUD_SQL}`)?.n ?? 0;
    if (cloudCount === 0) return { joins: [], notes: [], devices: new Map() };
    // Polled devices' interfaces with an address: ipv4 and ipv6 hold JSON arrays, "[]" when empty.
    const devices = this.db.all<DeviceRow>("SELECT * FROM devices");
    const interfaces = this.db.all<InterfaceRow>(
      `SELECT i.* FROM interfaces i JOIN devices d ON d.id = i.device_id WHERE d.polled_via NOT IN ${CLOUD_SQL} AND (i.ipv4 NOT IN ('', '[]') OR i.ipv6 NOT IN ('', '[]'))`,
    );
    const declaredLinks = this.db.all<DeclaredLinkRow>("SELECT * FROM declared_links ORDER BY device_id, id");
    const routingPeers = this.db.all<RoutingPeerRow>("SELECT * FROM routing_peers WHERE protocol = 'bgp' ORDER BY device_id, id");
    const result = joinHybrid({ devices, interfaces, declaredLinks, routingPeers });
    return { ...result, devices: new Map(devices.map((device) => [device.id, device])) };
  }

  /**
   * What a scan of a network logs about hybrid links: the devices in other
   * networks its devices are joined to, and each match NerdPoll could not settle.
   */
  hybridLog(networkId: number): string[] {
    const { joins, notes, devices } = this.hybrid();
    const own = (id: number) => devices.get(id)?.network_id === networkId;
    const far = new Set<string>();
    for (const join of joins) {
      const [here, there] = [join.cloud.deviceId, join.terrestrial.deviceId].sort((a, b) => Number(own(b)) - Number(own(a)));
      if (here === undefined || there === undefined || !own(here) || own(there)) continue;
      const device = devices.get(there);
      if (device) far.add(`${hybridName(device)}${isPolled(device) ? "" : ` (${PROVIDER_NAMES[device.polled_via as CloudProvider]})`}`);
    }
    const lines: string[] = [];
    if (far.size > 0) lines.push(`Hybrid links: joined to ${[...far].sort().join(", ")} in other networks.`);
    for (const entry of notes as HybridNote[]) if (entry.deviceIds.some(own)) lines.push(`Hybrid links: ${entry.text}`);
    return lines;
  }

  summary(): {
    total: number;
    up: number;
    /** Devices that answer TCP but neither SNMP nor SSH. */
    reachable: number;
    unreachable: number;
    newLast24h: number;
    vendors: { vendor: string; count: number }[];
    platforms: { platform: string; count: number }[];
  } {
    const counts = this.db.get<{ total: number; up: number; reachable: number; unreachable: number; fresh: number }>(
      `SELECT COUNT(*) AS total, SUM(status = 'up') AS up, SUM(status = 'reachable') AS reachable, SUM(status = 'unreachable') AS unreachable,
         SUM(first_seen_at >= ?) AS fresh FROM devices`,
      [new Date(Date.now() - 24 * 3600 * 1000).toISOString()],
    );
    return {
      total: counts?.total ?? 0,
      up: counts?.up ?? 0,
      reachable: counts?.reachable ?? 0,
      unreachable: counts?.unreachable ?? 0,
      newLast24h: counts?.fresh ?? 0,
      vendors: this.db.all<{ vendor: string; count: number }>(
        "SELECT CASE WHEN vendor = '' THEN 'Unknown' ELSE vendor END AS vendor, COUNT(*) AS count FROM devices GROUP BY 1 ORDER BY count DESC, vendor LIMIT 8",
      ),
      platforms: this.db.all<{ platform: string; count: number }>(
        "SELECT CASE WHEN platform = '' THEN 'Unknown' ELSE platform END AS platform, COUNT(*) AS count FROM devices GROUP BY 1 ORDER BY count DESC, platform LIMIT 8",
      ),
    };
  }

  /**
   * The values in use for each shared filter (#262), in one network or all: a filter offers nothing that finds no
   * device. OS versions are those of the platform chosen.
   */
  filterChoices(options: { networkId?: number; platform?: string } = {}): Record<DeviceField, FieldChoices> {
    const choices = (field: DeviceField): FieldChoices => {
      const where = deviceFieldSql(field === "osVersion" ? { platform: options.platform } : {}, "d");
      if (options.networkId !== undefined) where.sql.push("d.network_id = ?");
      const rows = this.db.all<{ value: string }>(
        `SELECT DISTINCT COALESCE(d.${FIELD_COLUMN[field]}, '') AS value FROM devices d ${where.sql.length ? `WHERE ${where.sql.join(" AND ")}` : ""}`,
        [...where.params, ...(options.networkId === undefined ? [] : [options.networkId])],
      );
      const values = rows.map((row) => row.value).filter((value) => value !== "" && value !== NOT_SET);
      return { values: values.sort((a, b) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" })), none: values.length < rows.length };
    };
    return Object.fromEntries(DEVICE_FIELDS.map((field) => [field, choices(field)])) as Record<DeviceField, FieldChoices>;
  }

  vendors(): string[] {
    return this.db.all<{ vendor: string }>("SELECT DISTINCT vendor FROM devices WHERE vendor <> '' ORDER BY vendor COLLATE NOCASE").map((row) => row.vendor);
  }
}
