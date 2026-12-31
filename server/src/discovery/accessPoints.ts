import { underAny } from "../mibs/platforms.js";
import { identify } from "../mibs/vendors.js";
import { asMac, type SnmpClient } from "./snmp.js";
import { addressCell, cell, numberCell, readColumn, readColumns, type Column } from "./tables.js";
import { realSerial } from "./vendorFacts.js";

/**
 * The access points a wireless controller manages (#295), from the
 * controller's own table: an access point behind one usually answers no SNMP
 * itself. Read only from the controllers below, and only with short walks.
 */
export type AccessPointSnapshot = {
  /** The address the controller lists it by: the base radio's on Cisco, the access point's on Aruba. */
  mac: string;
  /** Its Ethernet port's, which switches see. "" when the controller does not say. */
  ethernetMac: string;
  name: string;
  model: string;
  serial: string;
  ip: string;
  osVersion: string;
  location: string;
  status: "up" | "down" | "";
};

/** The most access points read from one controller. The largest ones manage 10,000. */
export const MAX_ACCESS_POINTS = 10_000;

const E = "1.3.6.1.4.1";

type Source = {
  mib: string;
  /** sysObjectID prefixes of the controllers that are asked. */
  oid: readonly string[];
  /** Only the devices on these platforms are asked. */
  platforms?: readonly string[];
  columns: Partial<Record<"ethernetMac" | "model" | "serial" | "ip" | "osVersion" | "location", string>> & { name: string; status: string };
  /** What the status column says of an access point that works. Anything else is down. */
  up: number;
};

/** AIRESPACE-WIRELESS-MIB bsnAPTable. */
const BSN = `${E}.14179.2.2.1.1`;
/** WLSX-WLAN-MIB wlsxWlanAPTable. */
const WLSX = `${E}.14823.2.2.1.5.2.1.4.1`;
/** AI-AP-MIB aiAccessPointTable. */
const INSTANT = `${E}.14823.2.3.3.1.2.1.1`;

export const ACCESS_POINT_SOURCES: readonly Source[] = [
  {
    mib: "AIRESPACE-WIRELESS-MIB",
    oid: [`${E}.14179`, `${E}.9`],
    // An IOS-XE controller is a Catalyst 9800, or a switch with the controller in it. One without answers with nothing.
    platforms: ["Cisco AireOS", "Cisco IOS-XE"],
    // bsnAPOperationStatus: associated(1), disassociating(2), downloading(3).
    columns: { name: `${BSN}.3`, location: `${BSN}.4`, status: `${BSN}.6`, osVersion: `${BSN}.8`, model: `${BSN}.16`, serial: `${BSN}.17`, ip: `${BSN}.19`, ethernetMac: `${BSN}.33` },
    up: 1,
  },
  {
    mib: "WLSX-WLAN-MIB",
    oid: [`${E}.14823.1.1`],
    columns: { name: `${WLSX}.3`, ip: `${WLSX}.2`, serial: `${WLSX}.6`, model: `${WLSX}.13`, location: `${WLSX}.14`, status: `${WLSX}.19`, osVersion: `${WLSX}.34` },
    up: 1,
  },
  {
    mib: "AI-AP-MIB",
    oid: [`${E}.14823.1.2`],
    columns: { name: `${INSTANT}.2`, ip: `${INSTANT}.3`, serial: `${INSTANT}.4`, model: `${INSTANT}.6`, status: `${INSTANT}.11` },
    up: 1,
  },
];

/** The MAC address an index of six arcs is, or "". */
function macOfIndex(index: string): string {
  const arcs = index.split(".").map(Number);
  return arcs.length === 6 && arcs.every((arc) => Number.isInteger(arc) && arc >= 0 && arc <= 255) ? asMac(Buffer.from(arcs)) : "";
}

/** The access points of a wireless controller, or undefined when the device is none, or did not answer for its table. */
export async function collectAccessPoints(client: SnmpClient, system: { sysObjectId: string; sysDescr: string }): Promise<AccessPointSnapshot[] | undefined> {
  const { platform } = identify(system.sysObjectId, system.sysDescr);
  const source = ACCESS_POINT_SOURCES.find((item) => underAny(system.sysObjectId, item.oid) && (!item.platforms || item.platforms.includes(platform)));
  if (!source) return undefined;
  const { name: nameOid, ...others } = source.columns;
  const names = await readColumn(client, nameOid, MAX_ACCESS_POINTS);
  if (names === null) return undefined;
  if (names.size === 0) return [];
  const rest: Partial<Record<keyof Source["columns"], Column>> = await readColumns(client, others as Record<string, string>, MAX_ACCESS_POINTS);
  const out = new Map<string, AccessPointSnapshot>();
  for (const [index, value] of names) {
    const mac = macOfIndex(index);
    if (!mac) continue;
    const at = (column: keyof Source["columns"]) => rest[column]?.get(index);
    const status = numberCell(at("status"));
    out.set(mac, {
      mac,
      ethernetMac: asMac(at("ethernetMac") ?? null),
      name: cell(value),
      model: cell(at("model")),
      serial: realSerial(cell(at("serial"), 64)),
      ip: addressCell(at("ip")),
      osVersion: cell(at("osVersion")),
      location: cell(at("location"), 200),
      status: status === null ? "" : status === source.up ? "up" : "down",
    });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }) || a.mac.localeCompare(b.mac));
}
