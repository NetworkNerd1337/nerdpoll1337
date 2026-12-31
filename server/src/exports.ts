/**
 * Inventory exports (#104): CSV for a spreadsheet, JSON for a script.
 *
 * Every CSV goes through `toCsv`: RFC 4180, CRLF line ends, and a cell that
 * starts with `=`, `+`, `-`, `@`, a tab, or a carriage return gets a leading
 * `'`, so nothing a device sent (a name, a description, a banner) runs as a
 * spreadsheet formula. No export holds a secret: the credentials export says
 * only whether one is set, and the users export holds no password, MFA
 * secret, or recovery code.
 */
import type { PublicVirtualMachine } from "./devices/virtualMachines.js";
import type { AccessPointSnapshot } from "./discovery/accessPoints.js";
import type { DeviceTunnel } from "./devices/ipsec.js";
import type { DeviceRedundancy } from "./devices/redundancy.js";
import type { Response } from "express";
import { ACCEPTED_COLUMNS, acceptedCells, type Acceptance } from "./acceptances/store.js";
import { toCsv } from "./crypto/csv.js";
import { CHECK_KIND_TEXT, type ListedCheck } from "./consumers/checks.js";
import { problemText, type RuleResult } from "./configs/rules.js";
import type { ConfigMatch } from "./configs/search.js";
import type { PublicCredential } from "./credentials/store.js";
import type { PublicComponent, PublicEndpoint } from "./devices/store.js";
import type { DuplicateAddress, Subnet, VlanUse } from "./devices/subnets.js";
import type { PublicNetwork } from "./networks/store.js";
import type { PublicScanRun } from "./scans/store.js";
import type { PublicUser } from "./users/store.js";

type Cell = string | number | boolean | null | undefined;

/** A CSV file: its column names, then one row of cells each. */
export type Table = { header: string[]; rows: Cell[][] };

/** The most rows one export holds. */
export const EXPORT_MAX = 100_000;

export function sendCsv(res: Response, filename: string, table: Table): void {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(toCsv(table.header, table.rows));
}

export function sendJsonFile(res: Response, filename: string, body: unknown): void {
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.json(body);
}

/** A part of a file name from a name someone chose: letters, digits, dots, dashes, and underscores. */
export function fileStem(name: string, fallback: string): string {
  const stem = name
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60);
  return stem || fallback;
}

type Address = { address: string; prefix: number };
const addresses = (list: Address[]) => list.map((item) => `${item.address}/${item.prefix}`).join(" ");

export type Switchport = { mode: "access" | "trunk"; accessVlan: number | null; nativeVlan: number | null; trunkVlans: number[] | null } | null;

/** A switch port in words: `access 10`, `trunk all`, or `trunk 10 20 native 1`. */
export function switchportCell(port: Switchport): string {
  if (!port) return "";
  if (port.mode === "access") return port.accessVlan === null ? "access" : `access ${port.accessVlan}`;
  const carried = port.trunkVlans === null ? "all" : port.trunkVlans.length === 0 ? "none" : port.trunkVlans.join(" ");
  return `trunk ${carried}${port.nativeVlan === null ? "" : ` native ${port.nativeVlan}`}`;
}

/** An interface as the device page shows it. */
export type ExportInterface = {
  ifIndex: number;
  name: string;
  descr: string;
  alias: string;
  type: number | null;
  mtu: number | null;
  speedMbps: number | null;
  mac: string;
  adminStatus: string;
  operStatus: string;
  ipv4: Address[];
  ipv6: Address[];
  vrf: string;
  memberOf: string;
  switchport: Switchport;
};

/** The device a row of a whole-inventory export belongs to. */
export type ExportDevice = { name: string; managementIp: string; networkName: string };

const INTERFACE_HEADER = ["ifIndex", "name", "description", "alias", "type", "adminStatus", "operStatus", "speedMbps", "mtu", "mac", "ipv4", "ipv6", "vrf", "memberOf", "switchport"];
const interfaceCells = (item: ExportInterface): Cell[] => [
  item.ifIndex,
  item.name,
  item.descr,
  item.alias,
  item.type,
  item.adminStatus,
  item.operStatus,
  item.speedMbps,
  item.mtu,
  item.mac,
  addresses(item.ipv4),
  addresses(item.ipv6),
  item.vrf,
  item.memberOf,
  switchportCell(item.switchport),
];

const ENDPOINT_HEADER = ["interface", "vlan", "mac", "ips", "firstSeenAt", "lastSeenAt"];
const endpointCells = (item: PublicEndpoint): Cell[] => [item.interface, item.vlan || "", item.mac, item.ips.join(" "), item.firstSeenAt, item.lastSeenAt];

const DEVICE_HEADER = ["device", "managementIp", "network"];
const deviceCells = (device: ExportDevice): Cell[] => [device.name, device.managementIp, device.networkName];

/** Every interface of every device a filter matches, one row each. */
export function inventoryInterfacesTable(items: { device: ExportDevice; interface: ExportInterface }[]): Table {
  return { header: [...DEVICE_HEADER, ...INTERFACE_HEADER], rows: items.map((item) => [...deviceCells(item.device), ...interfaceCells(item.interface)]) };
}

/** Every endpoint learned on the access ports of every device a filter matches. */
export function inventoryEndpointsTable(items: { device: ExportDevice; endpoint: PublicEndpoint }[]): Table {
  return { header: [...DEVICE_HEADER, ...ENDPOINT_HEADER], rows: items.map((item) => [...deviceCells(item.device), ...endpointCells(item.endpoint)]) };
}

/** The tables of a device's page that export on their own. */
export const DEVICE_TABLES = ["interfaces", "neighbors", "routingPeers", "links", "vlans", "endpoints", "components", "redundancy", "ipsecTunnels", "accessPoints", "virtualMachines"] as const;
export type DeviceTableName = (typeof DEVICE_TABLES)[number];

export type DeviceTables = {
  interfaces: ExportInterface[];
  neighbors: {
    protocol: string;
    source: string;
    localInterface: string;
    remoteName: string;
    remoteInterface: string;
    remotePlatform: string;
    remoteIp: string;
    remoteChassisId: string;
    remoteCapabilities: string;
  }[];
  routingPeers: {
    protocol: string;
    source: string;
    localInterface: string;
    localAddress: string;
    remoteAddress: string;
    remoteId: string;
    remoteAs: number | null;
    state: string;
    up: boolean;
    vrf: string;
  }[];
  links: {
    kind: string;
    label: string;
    inferred: boolean;
    localInterface: string;
    remoteName: string;
    remoteInterface: string;
    members: { localInterface: string; remoteInterface: string }[];
    blocked: string[];
  }[];
  vlans: { id: number; name: string }[];
  endpoints: PublicEndpoint[];
  components: PublicComponent[];
  redundancy: DeviceRedundancy[];
  ipsecTunnels: DeviceTunnel[];
  accessPoints: AccessPointSnapshot[];
  virtualMachines: PublicVirtualMachine[];
};

/** One table of a device's page. */
export function deviceTable(name: DeviceTableName, data: DeviceTables): Table {
  switch (name) {
    case "interfaces":
      return { header: INTERFACE_HEADER, rows: data.interfaces.map(interfaceCells) };
    case "neighbors":
      return {
        header: ["protocol", "localInterface", "remoteName", "remoteInterface", "remotePlatform", "remoteIp", "remoteChassisId", "remoteCapabilities", "source"],
        rows: data.neighbors.map((item) => [
          item.protocol,
          item.localInterface,
          item.remoteName,
          item.remoteInterface,
          item.remotePlatform,
          item.remoteIp,
          item.remoteChassisId,
          item.remoteCapabilities,
          item.source,
        ]),
      };
    case "routingPeers":
      return {
        header: ["protocol", "localInterface", "localAddress", "remoteAddress", "remoteId", "remoteAs", "state", "up", "vrf", "source"],
        rows: data.routingPeers.map((item) => [
          item.protocol,
          item.localInterface,
          item.localAddress,
          item.remoteAddress,
          item.remoteId,
          item.remoteAs,
          item.state,
          item.up,
          item.vrf,
          item.source,
        ]),
      };
    case "links":
      return {
        header: ["kind", "localInterface", "remoteName", "remoteInterface", "inferred", "label", "members", "blocked"],
        rows: data.links.map((item) => [
          item.kind,
          item.localInterface,
          item.remoteName,
          item.remoteInterface,
          item.inferred,
          item.label,
          item.members.map((pair) => `${pair.localInterface}=${pair.remoteInterface}`).join(" "),
          item.blocked.join(" "),
        ]),
      };
    case "vlans":
      return { header: ["id", "name"], rows: data.vlans.map((item) => [item.id, item.name]) };
    case "endpoints":
      return { header: ENDPOINT_HEADER, rows: data.endpoints.map(endpointCells) };
    case "components":
      return {
        header: ["index", "parent", "class", "position", "name", "description", "manufacturer", "model", "serial", "hardwareRev", "firmwareRev", "softwareRev", "fru", "firstSeenAt", "lastSeenAt"],
        rows: data.components.map((item) => [
          item.index,
          item.parent || "",
          item.class,
          item.position,
          item.name,
          item.descr,
          item.manufacturer,
          item.model,
          item.serial,
          item.hardwareRev,
          item.firmwareRev,
          item.softwareRev,
          item.fru,
          item.firstSeenAt,
          item.lastSeenAt,
        ]),
      };
    case "ipsecTunnels":
      return {
        header: ["name", "interface", "localAddress", "remoteAddress", "remoteDevice", "state", "ikeVersion", "ikeEncryption", "ikeIntegrity", "ikeGroup", "espEncryption", "espIntegrity", "weak"],
        rows: data.ipsecTunnels.map((item) => [
          item.a.name,
          item.a.interface,
          item.a.address,
          item.remoteAddress,
          item.b?.deviceName ?? "",
          item.state,
          item.ikeVersion || "",
          item.ike.encryption,
          item.ike.integrity,
          item.ike.group,
          item.esp.encryption,
          item.esp.integrity,
          item.weak.join("; "),
        ]),
      };
    case "redundancy":
      return {
        header: ["kind", "interface", "group", "addresses", "role", "state", "priority", "unit", "mode", "otherMembers", "ports"],
        rows: data.redundancy.map((item) => [
          item.kind,
          item.interface,
          item.group,
          item.addresses.join(" "),
          item.role,
          item.state,
          item.priority,
          item.unit,
          item.mode,
          [...item.members.map((member) => member.name), ...item.others.map((other) => other.name || other.serial || other.address)].filter(Boolean).join(" "),
          item.ports.join(" "),
        ]),
      };
    case "accessPoints":
      return {
        header: ["name", "model", "serial", "mac", "ethernetMac", "ip", "osVersion", "location", "status"],
        rows: data.accessPoints.map((item) => [item.name, item.model, item.serial, item.mac, item.ethernetMac, item.ip, item.osVersion, item.location, item.status]),
      };
    case "virtualMachines":
      return {
        header: ["name", "kind", "status", "guestOs", "hostName", "macs", "ips", "networks", "vlans"],
        rows: data.virtualMachines.map((item) => [
          item.name,
          item.kind,
          item.status,
          item.guestOs,
          item.hostName,
          item.interfaces.map((nic) => nic.mac).join(" "),
          item.interfaces.flatMap((nic) => nic.ips).join(" "),
          [...new Set(item.interfaces.map((nic) => nic.network).filter(Boolean))].join(" | "),
          [...new Set(item.interfaces.map((nic) => nic.vlan).filter(Boolean))].join(" "),
        ]),
      };
  }
}

/** Networks, with the names of the credentials they use (never a credential itself). */
export function networksTable(networks: PublicNetwork[], credentialName: (id: number) => string): Table {
  const names = (ids: number[]) => ids.map(credentialName).join(" | ");
  return {
    header: [
      "name",
      "kind",
      "site",
      "description",
      "targets",
      "exclusions",
      "cloudScope",
      "snmpCredentials",
      "sshCredentials",
      "cloudCredential",
      "deviceCount",
      "scheduleEnabled",
      "scheduleMinutes",
      "nextRunAt",
      "lastRunAt",
      "lastRunStatus",
      "staleAfterDays",
      "removeAfterDays",
      "cryptoAllowed",
      "cryptoUdp",
      "cryptoPortTier",
      "cryptoAuthorizedBy",
      "rescanOnMessages",
    ],
    rows: networks.map((network) => [
      network.name,
      network.kind,
      network.site,
      network.description,
      network.targets,
      network.exclusions,
      network.cloudScope,
      names(network.snmpCredentialIds),
      names(network.sshCredentialIds),
      network.cloudCredentialId === null ? "" : credentialName(network.cloudCredentialId),
      network.deviceCount,
      network.scheduleEnabled,
      network.scheduleMinutes,
      network.nextRunAt,
      network.lastRunAt,
      network.lastRun?.status ?? "",
      network.staleAfterDays,
      network.removeAfterDays,
      network.cryptoAllowed,
      network.cryptoUdp,
      network.cryptoPortTier,
      network.cryptoAuthorizedBy,
      network.rescanOnMessages,
    ]),
  };
}

export function scansTable(runs: PublicScanRun[]): Table {
  return {
    header: ["id", "network", "trigger", "requestedBy", "status", "createdAt", "startedAt", "finishedAt", "hostsTotal", "hostsDone", "devicesFound", "devicesNew", "changeCount", "changeSummary", "error"],
    rows: runs.map((run) => [
      run.id,
      run.networkName,
      run.trigger,
      run.requestedBy,
      run.status,
      run.createdAt,
      run.startedAt,
      run.finishedAt,
      run.hostsTotal,
      run.hostsDone,
      run.devicesFound,
      run.devicesNew,
      run.changeCount,
      run.changeSummary,
      run.error,
    ]),
  };
}

export function auditTable(entries: { at: string; username: string; action: string; target: string; detail: string; ip: string }[]): Table {
  return { header: ["at", "username", "action", "target", "detail", "ip"], rows: entries.map((entry) => [entry.at, entry.username, entry.action, entry.target, entry.detail, entry.ip]) };
}

/** Users: who they are, their role, and their state. No password, MFA secret, recovery code, or note. */
export function usersTable(users: PublicUser[]): Table {
  return {
    header: ["username", "firstName", "lastName", "email", "phone", "role", "builtin", "disabled", "locked", "mfaEnabled", "mustChangePassword", "lastLoginAt", "passwordChangedAt", "createdAt"],
    rows: users.map((user) => [
      user.username,
      user.firstName,
      user.lastName,
      user.email,
      user.phone,
      user.role,
      user.builtin,
      user.disabled,
      user.locked,
      user.mfaEnabled,
      user.mustChangePassword,
      user.lastLoginAt,
      user.passwordChangedAt,
      user.createdAt,
    ]),
  };
}

/**
 * Credentials: names, kinds, and where each is used. Only an SNMPv3 or SSH user name, and SNMPv3's security level
 * and protocols, are written; a secret only as whether it is set. A cloud credential's key, account, tenant, and
 * project are left out.
 */
export function credentialsTable(credentials: (PublicCredential & { deviceCount: number })[]): Table {
  return {
    header: ["name", "kind", "description", "username", "snmpLevel", "authProtocol", "privProtocol", "secretSet", "usedBy", "createdAt", "updatedAt", "deviceCount", "protection"],
    rows: credentials.map((item) => {
      const named = item.kind === "snmp_v3" || item.kind === "ssh";
      return [
        item.name,
        item.kind,
        item.description,
        named ? item.username : "",
        item.kind === "snmp_v3" ? item.snmpLevel : "",
        item.kind === "snmp_v3" ? item.authProtocol : "",
        item.kind === "snmp_v3" ? item.privProtocol : "",
        Object.values(item.has).some(Boolean),
        item.usedBy.map((network) => network.name).join(" | "),
        item.createdAt,
        item.updatedAt,
        item.deviceCount,
        item.protection?.rating ?? "",
      ];
    }),
  };
}

/** Every difference from NerdGram's plans that a filter matches (#257). */
export function checksTable(rows: ListedCheck[]): Table {
  return {
    header: ["checkedAt", "network", "device", "subject", "planned", "found", "kind", "description", "check", "plan", "planName", "diagrams", "message", ...ACCEPTED_COLUMNS],
    rows: rows.map((row) => [
      row.checkedAt,
      row.networkName,
      row.device,
      row.subject,
      row.planned,
      row.found,
      row.kind,
      CHECK_KIND_TEXT[row.kind],
      row.check,
      row.plan,
      row.planName,
      row.diagrams.map((diagram) => `${diagram.consumerName}: ${diagram.path}`).join("; "),
      row.message,
      ...acceptedCells(row.accepted),
    ]),
  };
}

export function subnetsTable(items: Subnet[]): Table {
  return {
    header: ["network", "vrf", "subnet", "used", "usable", "sharePercent", "devices", "hosts", "gateways", "vlans", "inside"],
    rows: items.map((item) => [item.networkName, item.vrf, item.cidr, item.used, item.usable, item.share, item.devices, item.hosts, item.gateways.map((device) => device.name).join("; "), item.vlans.join(" "), item.inside]),
  };
}

export function vlansTable(items: VlanUse[]): Table {
  return {
    header: ["network", "vlan", "names", "switches", "accessPorts", "trunks", "hosts", "subnets"],
    rows: items.map((item) => [item.networkName, item.vlan, item.names.map((entry) => entry.name).join("; "), item.switches, item.accessPorts, item.trunks, item.hosts, item.subnets.join(" ")]),
  };
}

/** One row per address, with every device that has it. */
export function duplicatesTable(items: DuplicateAddress[]): Table {
  return {
    header: ["network", "vrf", "address", "count", "devices"],
    rows: items.map((item) => [item.networkName, item.vrf, item.address, item.devices.length, item.devices.map((device) => `${device.name} ${device.interface}`.trim()).join("; ")]),
  };
}

/** One row per line that matches; one per device, without a line, for the devices without it. */
export function configMatchesTable(items: ConfigMatch[]): Table {
  return {
    header: ["device", "managementIp", "network", "site", "backup", "takenAt", "line", "text"],
    rows: items
      .flatMap(({ device, backup, lines }) => {
        const start = [device.name, device.managementIp, device.networkName, device.site, backup.id, backup.takenAt];
        return lines.length > 0 ? lines.map((line) => [...start, line.line, line.text]) : [[...start, "", ""]];
      })
      .slice(0, EXPORT_MAX),
  };
}

export function configRuleResultsTable(items: (RuleResult & { accepted: Acceptance | null })[]): Table {
  return {
    header: ["device", "network", "site", "rule", "status", "problems", "backup", "checkedAt", ...ACCEPTED_COLUMNS],
    rows: items.map((item) => [item.device.name, item.device.networkName, item.device.site, item.rule.name, item.status, `${item.problems.map(problemText).join("; ")}${item.more > 0 ? `; and ${item.more} more` : ""}`, item.backupId, item.checkedAt, ...acceptedCells(item.accepted)]),
  };
}
