import { capture, GENERIC, underAny } from "../mibs/platforms.js";
import { identify, type Identity } from "../mibs/vendors.js";
import { asText, type SnmpClient } from "./snmp.js";

/**
 * Facts a device keeps in its vendor's own MIB (#283): the model, the OS
 * version, and the serial number, for devices that leave them out of ENTITY-MIB
 * and sysDescr. Read after the standard MIBs, for the vendors below only, and
 * only with GET and short walks. A device that does not answer loses nothing.
 */
export type VendorFacts = {
  model: string;
  osVersion: string;
  serial: string;
  /** Set when these objects say what a device with a generic agent is. */
  vendor?: string;
  platform?: string;
  role?: string;
};

type Source = {
  /** The vendor's MIB, for the guide and for whoever reads this. */
  mib: string;
  /** sysObjectID prefixes of the devices that are asked. */
  oid: readonly string[];
  /** The vendor whose devices are asked too, when one with a generic agent names itself in sysDescr. */
  vendor?: string;
  /** Scalars with their instance. The first with a value counts. */
  model?: readonly string[];
  version?: readonly string[];
  serial?: readonly string[];
  /** Table columns, where the instance is not fixed: the first row with a value counts. */
  modelColumn?: string;
  versionColumn?: string;
  serialColumn?: string;
  /** What to keep of the text, in group 1. A text that does not match is left out. */
  modelText?: RegExp;
  versionText?: RegExp;
  /** The device is this when its model, or its version for lack of one, has a value. */
  is?: (model: string) => Pick<VendorFacts, "vendor" | "platform" | "role"> | undefined;
};

const E = "1.3.6.1.4.1";
/** IEEE802dot11-MIB, by which Ubiquiti's radios name themselves. */
const DOT11 = "1.2.840.10036.3.1.2.1";

const ubiquitiRadio = (model: string) =>
  /^(?:UAP|U6|U7|E7)\b/.test(model) ? { vendor: "Ubiquiti", platform: "UniFi", role: "wireless" } : { vendor: "Ubiquiti", platform: "airOS", role: "wireless" };

const SOURCES: readonly Source[] = [
  { mib: "FORTINET-FORTIGATE-MIB", oid: [`${E}.12356.101.1`, `${E}.12356.15`], version: [`${E}.12356.101.4.1.1.0`], versionText: /v?(\d+\.\d+\.\d+)/, serial: [`${E}.12356.100.1.1.1.0`] },
  { mib: "FORTINET-FORTISWITCH-MIB", oid: [`${E}.12356.106`], model: [`${E}.12356.106.4.1.1.0`], modelText: /^(\S+)\s+v\d/, version: [`${E}.12356.106.4.1.1.0`], versionText: /v(\d+\.\d+\.\d+)/, serial: [`${E}.12356.100.1.1.1.0`] },
  { mib: "FORTINET-FORTIAP-MIB", oid: [`${E}.12356.120`], model: [`${E}.12356.120.1.1.0`], modelText: /^(FP\d+\w*)/, version: [`${E}.12356.120.1.1.0`], versionText: /v(\d+\.\d+(?:\.\d+)?)/, serial: [`${E}.12356.120.1.2.0`] },
  { mib: "FORTINET-FORTIMANAGER-FORTIANALYZER-MIB", oid: [`${E}.12356.103`], version: [`${E}.12356.103.2.1.7.0`], versionText: /v?(\d+\.\d+\.\d+)/, serial: [`${E}.12356.100.1.1.1.0`] },
  {
    mib: "CHECKPOINT-MIB",
    oid: [`${E}.2620`, GENERIC],
    model: [`${E}.2620.1.6.16.7.0`],
    version: [`${E}.2620.1.6.4.1.0`],
    serial: [`${E}.2620.1.6.16.3.0`],
    is: () => ({ vendor: "Check Point", platform: "Check Point Gaia", role: "firewall" }),
  },
  { mib: "UBNT-UniFi-MIB", oid: [`${E}.41112`, `${E}.10002`, GENERIC], model: [`${E}.41112.1.6.3.3.0`], version: [`${E}.41112.1.6.3.6.0`], is: () => ({ vendor: "Ubiquiti", platform: "UniFi", role: "wireless" }) },
  {
    mib: "UBNT-EdgeMAX-MIB",
    oid: [`${E}.41112`, `${E}.10002`],
    model: [`${E}.41112.1.5.1.1.0`],
    version: [`${E}.41112.1.5.1.3.0`],
    versionText: /v(\d+\.\d+\.\d+)/,
    serial: [`${E}.41112.1.5.1.2.0`],
    is: (model) => (model.startsWith("EP-") ? { vendor: "Ubiquiti", platform: "EdgePower", role: "power" } : undefined),
  },
  { mib: "UI-AF60-MIB", oid: [`${E}.41112`, `${E}.10002`], model: [`${E}.41112.1.11.1.2.2.1`], version: [`${E}.41112.1.11.1.2.4.1`], versionText: /v(\d+\.\d+\.\d+)/, is: ubiquitiRadio },
  { mib: "UBNT-AFLTU-MIB", oid: [GENERIC], model: [`${E}.41112.1.10.1.3.2.0`], version: [`${E}.41112.1.10.1.3.4.0`], versionText: /v(\d+\.\d+\.\d+)/, is: ubiquitiRadio },
  { mib: "IEEE802dot11-MIB", oid: [`${E}.41112`, `${E}.10002`], modelColumn: `${DOT11}.3`, versionColumn: `${DOT11}.4`, versionText: /v(\d+\.\d+\.\d+)/, is: ubiquitiRadio },
  { mib: "EdgeSwitch-SWITCHING-MIB", oid: [`${E}.4413`], version: [`${E}.4413.1.1.1.1.1.13.0`], versionText: /^(\d+(?:\.\d+)+)/, serial: [`${E}.4413.1.1.1.1.1.4.0`] },
  {
    mib: "NETGEAR-SWITCHING-MIB",
    oid: [`${E}.4526.100`],
    model: [`${E}.4526.10.1.1.1.3.0`, `${E}.4526.11.1.1.1.3.0`],
    version: [`${E}.4526.10.1.1.1.13.0`, `${E}.4526.11.1.1.1.13.0`],
    versionText: /^(\d+(?:\.\d+)+)/,
    serial: [`${E}.4526.10.1.1.1.4.0`, `${E}.4526.11.1.1.1.4.0`],
  },
  {
    // The hardware version follows the model, as in "SG2218P 1.20". RMON2-MIB probeConfig has the same on older switches.
    mib: "TPLINK-SYSINFO-MIB",
    oid: [`${E}.11863`, `${E}.16972`],
    model: [`${E}.11863.6.1.1.5.0`, "1.3.6.1.2.1.16.19.3.0"],
    modelText: /^(\S.*?)(?:\s+v?\d+(?:\.\d+)+)?$/i,
    version: [`${E}.11863.6.1.1.6.0`, "1.3.6.1.2.1.16.19.2.0"],
    versionText: /^(\d+(?:\.\d+)+(?: Build \d+)?)/,
    serial: [`${E}.11863.6.1.1.8.0`],
  },
  { mib: "SEMI-MIB", oid: [`${E}.11.2.3.7.11`, `${E}.11.2.3.7.8.5`], version: [`${E}.11.2.14.11.5.1.1.3.0`], versionText: /^([A-Z]{1,3}\.\d[\w.]*)/, serial: [`${E}.11.2.36.1.1.2.9.0`] },
  { mib: "WLSX-SWITCH-MIB", oid: [`${E}.14823.1.1`], serial: [`${E}.14823.2.2.1.1.1.12.0`] },
  {
    mib: "Dell-Vendor-MIB",
    oid: [`${E}.674.10895`],
    version: [`${E}.674.10895.3000.1.2.100.4.0`],
    versionText: /^(\d+(?:\.\d+)+)/,
    // The service tag is what Dell asks for; the serial number of the first unit where there is none.
    serial: [`${E}.674.10895.3000.1.2.100.8.1.4.1`, `${E}.674.10895.3000.1.2.100.8.1.2.1`],
  },
  { mib: "DELL-NETWORKING-CHASSIS-MIB", oid: [`${E}.6027.1`], version: [`${E}.6027.3.26.1.3.4.1.10.1`], serial: [`${E}.6027.3.26.1.3.4.1.23.1`, `${E}.6027.3.26.1.3.4.1.11.1`] },
  { mib: "DELLEMC-OS10-CHASSIS-MIB", oid: [`${E}.674.11000.5000.100`], serial: [`${E}.674.11000.5000.100.4.1.1.3.1.7.1`, `${E}.674.11000.5000.100.4.1.1.3.1.13.1`] },
  { mib: "F5-BIGIP-SYSTEM-MIB", oid: [`${E}.3375.2.1`], model: [`${E}.3375.2.1.3.5.2.0`], version: [`${E}.3375.2.1.4.2.0`], serial: [`${E}.3375.2.1.3.3.3.0`] },
  {
    mib: "ZYXEL-ES-COMMON",
    oid: [`${E}.890`],
    vendor: "Zyxel",
    model: [`${E}.890.1.15.3.1.11.0`],
    version: [`${E}.890.1.15.3.1.6.0`],
    versionText: /^V?([^\s|]+)/,
    serial: [`${E}.890.1.15.3.1.12.0`],
  },
  { mib: "GRANDSTREAM-GWN-PRODUCTS-AP-MIB", oid: [`${E}.42397`, GENERIC], model: [`${E}.42397.1.1.2.1.0`], version: [`${E}.42397.1.1.2.4.0`], is: () => ({ vendor: "Grandstream", platform: "Grandstream wireless", role: "wireless" }) },
  { mib: "GS-UCM63XX-SNMP-MIB", oid: [GENERIC], model: [`${E}.12581.2.2.1.0`], version: [`${E}.12581.2.2.3.0`], serial: [`${E}.12581.2.2.4.0`], is: () => ({ vendor: "Grandstream", platform: "Grandstream voice", role: "server" }) },
  { mib: "DEVICE (Peplink)", oid: [`${E}.23695`, `${E}.27662`], model: [`${E}.23695.200.1.1.1.1.1.0`], version: [`${E}.23695.200.1.1.1.1.3.0`], serial: [`${E}.23695.200.1.1.1.1.2.0`] },
  {
    mib: "SFOS-FIREWALL-MIB",
    oid: [`${E}.2604.5`],
    model: [`${E}.2604.5.1.1.2.0`],
    // Such as XGS2100_RL01_SFOS.
    modelText: /^([^_\s]+)/,
    version: [`${E}.2604.5.1.1.3.0`],
    serial: [`${E}.2604.5.1.1.4.0`],
  },
  // The first board is the base unit's.
  { mib: "AT-RESOURCE-MIB", oid: [`${E}.207`], modelColumn: `${E}.207.8.4.4.3.21.1.1.4`, version: [`${E}.207.8.4.4.4.500.2.1.1.0`], serialColumn: `${E}.207.8.4.4.3.21.1.1.8` },
  { mib: "WIPIPE-MIB", oid: [`${E}.20992`], version: [`${E}.20992.1.1.1.0`], versionText: /(\d+\.\d+\.\d+)/ },
];

/** ATEN-IPMI-MIB, of Supermicro's management controllers: the firmware's version is in three numbers. */
const BMC = { major: `${E}.21317.1.5.1.0`, minor: `${E}.21317.1.5.2.0`, build: `${E}.21317.1.5.7.0`, maker: `${E}.21317.1.16.3.2.0`, model: `${E}.21317.1.16.3.4.0`, serial: `${E}.21317.1.16.3.6.0`, board: `${E}.21317.1.16.2.5.0` };
const BMC_AGENTS = [`${E}.21317`, `${E}.10876`, GENERIC];

/** The most rows read of a table column. */
const MAX_ROWS = 32;

/**
 * A serial number, or empty for a placeholder. DeviceStore.match recognizes a
 * device by its serial number, so two devices must not share a made-up one.
 */
export function realSerial(text: string): string {
  const serial = text.trim().slice(0, 64);
  if (/^(?:n\/?a|none|null|unknown|default(?: string)?|not (?:specified|available|applicable|present)|to be filled.*|system mac\b.*|serial ?number|0123456789|123456789\d*)$/i.test(serial)) return "";
  return /^[\s0xX.:_*-]*$/.test(serial) ? "" : serial;
}

async function first(read: Promise<string[]>): Promise<string> {
  // Whatever goes wrong here, the device was read: it only does not have this. A device that went quiet is noted by the ReadTracker.
  return (await read.catch(() => [])).find((text) => text !== "") ?? "";
}

/** Read a device's facts from its vendor's MIB, or null when NerdPoll knows none to read or there is none. */
export async function collectVendorFacts(client: SnmpClient, system: { sysObjectId: string; sysDescr: string; sysServices?: number | null }): Promise<VendorFacts | null> {
  const known = identify(system.sysObjectId, system.sysDescr);
  // A generic agent whose description names the product is not asked for what other makers have. One that gives its kernel is.
  const named = known.platform !== "" && !/^\s*Linux\b/i.test(system.sysDescr);
  const sources = SOURCES.filter((source) => (named && source.vendor === known.vendor) || underAny(system.sysObjectId, named ? source.oid.filter((prefix) => prefix !== GENERIC) : source.oid));
  const scalars = [...new Set(sources.flatMap((source) => [...(source.model ?? []), ...(source.version ?? []), ...(source.serial ?? [])]))];
  const bmc = !named && underAny(system.sysObjectId, BMC_AGENTS);
  if (bmc) scalars.push(...Object.values(BMC));
  if (scalars.length === 0 && sources.length === 0) return null;
  const values = new Map<string, string>();
  // A few at a time: small agents refuse a large answer.
  for (let at = 0; at < scalars.length; at += 8) {
    const oids = scalars.slice(at, at + 8);
    const read = await client.get(oids).catch(() => []);
    read.forEach((value, index) => values.set(oids[index]!, asText(value).replace(/\s+/g, " ").trim()));
  }
  const column = (oid: string | undefined) => (oid ? first(client.walk(oid, MAX_ROWS).then((rows) => rows.map((row) => asText(row.value)))) : Promise.resolve(""));
  const scalar = (oids: readonly string[] | undefined, keep: (text: string) => string) => (oids ?? []).map((oid) => keep(values.get(oid) ?? "")).find((text) => text !== "") ?? "";
  if (bmc && /^\d+$/.test(values.get(BMC.major) ?? "")) {
    const maker = values.get(BMC.maker) ?? "";
    return {
      vendor: !maker || /super ?micro/i.test(maker) ? "Supermicro" : maker.slice(0, 64),
      platform: "Supermicro BMC",
      role: "server",
      model: (values.get(BMC.model) || values.get(BMC.board) || "").slice(0, 100),
      osVersion: [BMC.major, BMC.minor, BMC.build].map((oid) => values.get(oid) ?? "").filter((text) => /^\d+$/.test(text)).join("."),
      serial: realSerial(values.get(BMC.serial) ?? ""),
    };
  }
  const facts: VendorFacts = { model: "", osVersion: "", serial: "" };
  for (const source of sources) {
    const part = (expression?: RegExp) => (text: string) => (expression ? capture(expression, text) : text);
    const keepModel = part(source.modelText);
    const keepVersion = part(source.versionText);
    const model = (scalar(source.model, keepModel) || keepModel(await column(source.modelColumn))).slice(0, 100);
    const version = (scalar(source.version, keepVersion) || keepVersion(await column(source.versionColumn))).slice(0, 100);
    const serial = scalar(source.serial, realSerial) || realSerial(await column(source.serialColumn));
    if (!model && !version && !serial) continue;
    const what = !named && (model || version) ? source.is?.(model) : undefined;
    facts.model ||= model;
    facts.osVersion ||= version;
    facts.serial ||= serial;
    if (what && !facts.platform) Object.assign(facts, what);
    if (facts.model && facts.osVersion) break;
  }
  return facts.model || facts.osVersion || facts.serial ? facts : null;
}

/** What a device is: its system group, with what its vendor's MIB adds. */
export function identifyDevice(device: { sysObjectId: string; sysDescr: string; sysServices: number | null; vendorFacts?: VendorFacts | null }): Identity {
  const identity = identify(device.sysObjectId, device.sysDescr, device.sysServices);
  const facts = device.vendorFacts;
  if (!facts) return identity;
  return {
    ...identity,
    vendor: facts.vendor || identity.vendor,
    platform: facts.platform || identity.platform,
    role: facts.role || identity.role,
    // Linux's version is its kernel's: not the version of what the facts say it is.
    osVersion: facts.osVersion || (facts.platform && facts.platform !== identity.platform ? "" : identity.osVersion),
  };
}
