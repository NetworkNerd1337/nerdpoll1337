import { asIp, asMac, asNumber, asText, indexOf, SnmpTimeoutError, type SnmpClient, type SnmpVarbind } from "./snmp.js";

/**
 * What one SNMP poll learns about a device. Standard MIBs only, so it works
 * on any vendor: SNMPv2-MIB system group, IF-MIB, IP-MIB ipAddrTable,
 * LLDP-MIB, CISCO-CDP-MIB, and ENTITY-MIB for the model and serial number.
 */

export const OID = {
  sysDescr: "1.3.6.1.2.1.1.1.0",
  sysObjectID: "1.3.6.1.2.1.1.2.0",
  sysUpTime: "1.3.6.1.2.1.1.3.0",
  sysContact: "1.3.6.1.2.1.1.4.0",
  sysName: "1.3.6.1.2.1.1.5.0",
  sysLocation: "1.3.6.1.2.1.1.6.0",
  sysServices: "1.3.6.1.2.1.1.7.0",
  ifDescr: "1.3.6.1.2.1.2.2.1.2",
  ifType: "1.3.6.1.2.1.2.2.1.3",
  ifMtu: "1.3.6.1.2.1.2.2.1.4",
  ifSpeed: "1.3.6.1.2.1.2.2.1.5",
  ifPhysAddress: "1.3.6.1.2.1.2.2.1.6",
  ifAdminStatus: "1.3.6.1.2.1.2.2.1.7",
  ifOperStatus: "1.3.6.1.2.1.2.2.1.8",
  ifName: "1.3.6.1.2.1.31.1.1.1.1",
  ifHighSpeed: "1.3.6.1.2.1.31.1.1.1.15",
  ifAlias: "1.3.6.1.2.1.31.1.1.1.18",
  ipAdEntIfIndex: "1.3.6.1.2.1.4.20.1.2",
  ipAdEntNetMask: "1.3.6.1.2.1.4.20.1.3",
  lldpLocPortId: "1.0.8802.1.1.2.1.3.7.1.3",
  lldpLocPortDesc: "1.0.8802.1.1.2.1.3.7.1.4",
  lldpRemChassisIdSubtype: "1.0.8802.1.1.2.1.4.1.1.4",
  lldpRemChassisId: "1.0.8802.1.1.2.1.4.1.1.5",
  lldpRemPortIdSubtype: "1.0.8802.1.1.2.1.4.1.1.6",
  lldpRemPortId: "1.0.8802.1.1.2.1.4.1.1.7",
  lldpRemPortDesc: "1.0.8802.1.1.2.1.4.1.1.8",
  lldpRemSysName: "1.0.8802.1.1.2.1.4.1.1.9",
  lldpRemSysDesc: "1.0.8802.1.1.2.1.4.1.1.10",
  lldpRemSysCapEnabled: "1.0.8802.1.1.2.1.4.1.1.12",
  lldpRemManAddrIfSubtype: "1.0.8802.1.1.2.1.4.2.1.3",
  cdpCacheAddressType: "1.3.6.1.4.1.9.9.23.1.2.1.1.3",
  cdpCacheAddress: "1.3.6.1.4.1.9.9.23.1.2.1.1.4",
  cdpCacheDeviceId: "1.3.6.1.4.1.9.9.23.1.2.1.1.6",
  cdpCacheDevicePort: "1.3.6.1.4.1.9.9.23.1.2.1.1.7",
  cdpCachePlatform: "1.3.6.1.4.1.9.9.23.1.2.1.1.8",
  cdpCacheCapabilities: "1.3.6.1.4.1.9.9.23.1.2.1.1.9",
  entPhysicalClass: "1.3.6.1.2.1.47.1.1.1.1.5",
  entPhysicalSerialNum: "1.3.6.1.2.1.47.1.1.1.1.11",
  entPhysicalModelName: "1.3.6.1.2.1.47.1.1.1.1.13",
} as const;

export type Ipv4Address = { address: string; prefix: number };

export type InterfaceSnapshot = {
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
  ipv4: Ipv4Address[];
};

export type NeighborSnapshot = {
  protocol: "cdp" | "lldp";
  source: "snmp" | "ssh";
  localInterface: string;
  remoteName: string;
  remoteInterface: string;
  remotePlatform: string;
  remoteIp: string;
  remoteChassisId: string;
  remoteCapabilities: string;
};

export type DeviceSnapshot = {
  ip: string;
  sysName: string;
  sysDescr: string;
  sysObjectId: string;
  sysContact: string;
  sysLocation: string;
  sysServices: number | null;
  uptimeSeconds: number | null;
  model: string;
  serial: string;
  interfaces: InterfaceSnapshot[];
  neighbors: NeighborSnapshot[];
};

const STATUS: Record<number, string> = { 1: "up", 2: "down", 3: "testing", 4: "unknown", 5: "dormant", 6: "notPresent", 7: "lowerLayerDown" };

function maskToPrefix(mask: string): number {
  return mask
    .split(".")
    .map(Number)
    .reduce((bits, octet) => bits + (octet >>> 0).toString(2).replace(/0/g, "").length, 0);
}

/** Map a column walk to index -> value. */
function column(rows: SnmpVarbind[], oid: string): Map<string, SnmpVarbind["value"]> {
  const out = new Map<string, SnmpVarbind["value"]>();
  for (const row of rows) {
    const index = indexOf(row.oid, oid);
    if (index) out.set(index, row.value);
  }
  return out;
}

async function walkColumn(client: SnmpClient, oid: string, maxRows = 5000): Promise<Map<string, SnmpVarbind["value"]>> {
  try {
    return column(await client.walk(oid, maxRows), oid);
  } catch (error) {
    // A device that answered the system group but times out on one table still gives the rest.
    if (error instanceof SnmpTimeoutError) return new Map();
    throw error;
  }
}

/** LLDP-MIB LldpSystemCapabilitiesMap: BITS, most significant bit of the first octet is bit 0. */
export function lldpCapabilities(value: SnmpVarbind["value"]): string {
  if (!Buffer.isBuffer(value) || value.length === 0) return "";
  const names = ["Other", "Repeater", "Bridge", "WLAN Access Point", "Router", "Telephone", "DOCSIS Cable Device", "Station"];
  const first = value[0]!;
  return names.filter((_, bit) => first & (0x80 >> bit)).join(", ");
}

/** CISCO-CDP-MIB cdpCacheCapabilities: a 32-bit mask in four octets. */
export function cdpCapabilities(value: SnmpVarbind["value"]): string {
  if (!Buffer.isBuffer(value) || value.length < 4) return asText(value);
  const mask = value.readUInt32BE(0);
  const names: [number, string][] = [
    [0x01, "Router"],
    [0x02, "Trans-Bridge"],
    [0x04, "Source-Route-Bridge"],
    [0x08, "Switch"],
    [0x10, "Host"],
    [0x20, "IGMP"],
    [0x40, "Repeater"],
    [0x80, "Phone"],
  ];
  return names
    .filter(([bit]) => mask & bit)
    .map(([, name]) => name)
    .join(", ");
}

/** A chassis or port ID: MAC subtypes print as a MAC address, everything else as text. */
function lldpId(subtype: number | null, value: SnmpVarbind["value"], macSubtype: number): string {
  if (subtype === macSubtype && Buffer.isBuffer(value) && value.length === 6) return asMac(value);
  return asText(value);
}

export async function collectSystem(client: SnmpClient): Promise<Omit<DeviceSnapshot, "ip" | "model" | "serial" | "interfaces" | "neighbors">> {
  const values = await client.get([OID.sysDescr, OID.sysObjectID, OID.sysUpTime, OID.sysContact, OID.sysName, OID.sysLocation, OID.sysServices]);
  if (values.every((value) => value === null)) throw new SnmpTimeoutError();
  const ticks = asNumber(values[2]);
  return {
    sysDescr: asText(values[0]),
    sysObjectId: asText(values[1]).replace(/^\./, ""),
    uptimeSeconds: ticks === null ? null : Math.floor(ticks / 100),
    sysContact: asText(values[3]),
    sysName: asText(values[4]),
    sysLocation: asText(values[5]),
    sysServices: asNumber(values[6]),
  };
}

export async function collectInterfaces(client: SnmpClient): Promise<InterfaceSnapshot[]> {
  const [descr, type, mtu, speed, phys, admin, oper, name, highSpeed, alias, ipIndex, ipMask] = await Promise.all([
    walkColumn(client, OID.ifDescr),
    walkColumn(client, OID.ifType),
    walkColumn(client, OID.ifMtu),
    walkColumn(client, OID.ifSpeed),
    walkColumn(client, OID.ifPhysAddress),
    walkColumn(client, OID.ifAdminStatus),
    walkColumn(client, OID.ifOperStatus),
    walkColumn(client, OID.ifName),
    walkColumn(client, OID.ifHighSpeed),
    walkColumn(client, OID.ifAlias),
    walkColumn(client, OID.ipAdEntIfIndex),
    walkColumn(client, OID.ipAdEntNetMask),
  ]);
  const addresses = new Map<number, Ipv4Address[]>();
  for (const [address, ifIndexValue] of ipIndex) {
    const ifIndex = asNumber(ifIndexValue);
    if (ifIndex === null) continue;
    const mask = asIp(ipMask.get(address) ?? null);
    const list = addresses.get(ifIndex) ?? [];
    list.push({ address, prefix: mask ? maskToPrefix(mask) : 32 });
    addresses.set(ifIndex, list);
  }
  const indexes = new Set<string>([...descr.keys(), ...name.keys()]);
  return [...indexes]
    .map((index) => {
      const ifIndex = Number(index);
      const high = asNumber(highSpeed.get(index));
      const low = asNumber(speed.get(index));
      return {
        ifIndex,
        name: asText(name.get(index)) || asText(descr.get(index)),
        descr: asText(descr.get(index)),
        alias: asText(alias.get(index)),
        type: asNumber(type.get(index)),
        mtu: asNumber(mtu.get(index)),
        speedMbps: high ? high : low !== null ? Math.round(low / 1_000_000) : null,
        mac: asMac(phys.get(index)),
        adminStatus: STATUS[asNumber(admin.get(index)) ?? 0] ?? "",
        operStatus: STATUS[asNumber(oper.get(index)) ?? 0] ?? "",
        ipv4: addresses.get(ifIndex) ?? [],
      };
    })
    .filter((item) => Number.isInteger(item.ifIndex))
    .sort((a, b) => a.ifIndex - b.ifIndex);
}

export async function collectLldp(client: SnmpClient, interfaces: InterfaceSnapshot[]): Promise<NeighborSnapshot[]> {
  const sysNames = await walkColumn(client, OID.lldpRemSysName);
  const chassis = await walkColumn(client, OID.lldpRemChassisId);
  if (sysNames.size === 0 && chassis.size === 0) return [];
  const [chassisSubtype, portSubtype, portId, portDesc, sysDesc, caps, manAddr, locPortId, locPortDesc] = await Promise.all([
    walkColumn(client, OID.lldpRemChassisIdSubtype),
    walkColumn(client, OID.lldpRemPortIdSubtype),
    walkColumn(client, OID.lldpRemPortId),
    walkColumn(client, OID.lldpRemPortDesc),
    walkColumn(client, OID.lldpRemSysDesc),
    walkColumn(client, OID.lldpRemSysCapEnabled),
    walkColumn(client, OID.lldpRemManAddrIfSubtype),
    walkColumn(client, OID.lldpLocPortId),
    walkColumn(client, OID.lldpLocPortDesc),
  ]);
  const byIfIndex = new Map(interfaces.map((item) => [item.ifIndex, item.name]));
  const byName = new Set(interfaces.flatMap((item) => [item.name.toLowerCase(), item.descr.toLowerCase()]));

  // lldpRemManAddrTable index: timeMark.localPort.remIndex.addrSubtype.addrLength.addr...
  const management = new Map<string, string>();
  for (const index of manAddr.keys()) {
    const parts = index.split(".").map(Number);
    const key = parts.slice(0, 3).join(".");
    const subtype = parts[3];
    if (subtype === 1 && parts[4] === 4 && parts.length >= 9 && !management.has(key)) {
      management.set(key, parts.slice(5, 9).join("."));
    }
  }

  const localName = (localPort: string): string => {
    for (const candidate of [asText(locPortDesc.get(localPort)), asText(locPortId.get(localPort))]) {
      if (candidate && byName.has(candidate.toLowerCase())) return candidate;
    }
    return byIfIndex.get(Number(localPort)) ?? (asText(locPortId.get(localPort)) || asText(locPortDesc.get(localPort)) || `port ${localPort}`);
  };

  const keys = new Set([...sysNames.keys(), ...chassis.keys()]);
  return [...keys].map((key) => {
    const [, localPort = ""] = key.split(".");
    const remotePortId = lldpId(asNumber(portSubtype.get(key)), portId.get(key) ?? null, 3);
    const remotePortDesc = asText(portDesc.get(key));
    const portIsMac = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(remotePortId);
    return {
      protocol: "lldp" as const,
      source: "snmp" as const,
      localInterface: localName(localPort),
      remoteName: asText(sysNames.get(key)),
      remoteInterface: portIsMac && remotePortDesc ? remotePortDesc : remotePortId,
      remotePlatform: asText(sysDesc.get(key)).split(/\r?\n/)[0]!.slice(0, 200),
      remoteIp: management.get(key) ?? "",
      remoteChassisId: lldpId(asNumber(chassisSubtype.get(key)), chassis.get(key) ?? null, 4),
      remoteCapabilities: lldpCapabilities(caps.get(key) ?? null),
    };
  });
}

export async function collectCdp(client: SnmpClient, interfaces: InterfaceSnapshot[]): Promise<NeighborSnapshot[]> {
  const deviceIds = await walkColumn(client, OID.cdpCacheDeviceId);
  if (deviceIds.size === 0) return [];
  const [addressType, address, port, platform, caps] = await Promise.all([
    walkColumn(client, OID.cdpCacheAddressType),
    walkColumn(client, OID.cdpCacheAddress),
    walkColumn(client, OID.cdpCacheDevicePort),
    walkColumn(client, OID.cdpCachePlatform),
    walkColumn(client, OID.cdpCacheCapabilities),
  ]);
  const byIfIndex = new Map(interfaces.map((item) => [item.ifIndex, item.name]));
  return [...deviceIds.keys()].map((key) => {
    const ifIndex = Number(key.split(".")[0]);
    const ipValue = address.get(key) ?? null;
    return {
      protocol: "cdp" as const,
      source: "snmp" as const,
      localInterface: byIfIndex.get(ifIndex) ?? `ifIndex ${ifIndex}`,
      remoteName: asText(deviceIds.get(key)),
      remoteInterface: asText(port.get(key)),
      remotePlatform: asText(platform.get(key)),
      remoteIp: asNumber(addressType.get(key)) === 1 ? asIp(ipValue) : "",
      remoteChassisId: "",
      remoteCapabilities: cdpCapabilities(caps.get(key) ?? null),
    };
  });
}

export async function collectEntity(client: SnmpClient): Promise<{ model: string; serial: string }> {
  const [classes, models, serials] = await Promise.all([
    walkColumn(client, OID.entPhysicalClass, 2000),
    walkColumn(client, OID.entPhysicalModelName, 2000),
    walkColumn(client, OID.entPhysicalSerialNum, 2000),
  ]);
  const indexes = [...models.keys()].sort((a, b) => Number(a) - Number(b));
  // entPhysicalClass 3 is chassis.
  const chassis = indexes.find((index) => asNumber(classes.get(index)) === 3 && asText(models.get(index)));
  const pick = chassis ?? indexes.find((index) => asText(models.get(index)));
  if (!pick) return { model: "", serial: "" };
  return { model: asText(models.get(pick)), serial: asText(serials.get(pick)) };
}

/** Poll one device fully. Throws SnmpTimeoutError when the system group does not answer. */
export async function collectDevice(
  client: SnmpClient,
  ip: string,
  known?: Awaited<ReturnType<typeof collectSystem>>,
): Promise<DeviceSnapshot> {
  const system = known ?? (await collectSystem(client));
  const interfaces = await collectInterfaces(client);
  const [lldp, cdp, entity] = await Promise.all([collectLldp(client, interfaces), collectCdp(client, interfaces), collectEntity(client)]);
  return { ip, ...system, ...entity, interfaces, neighbors: [...lldp, ...cdp] };
}
