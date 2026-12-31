import { child, children, readDer, type DerNode } from "../security/derRead.js";

/**
 * What a device's SNMP trap or syslog line says changed (#309). Only the kind of change is taken from it, by the fixed
 * lists here: no text, name, or value of a message is kept or logged. Anyone can send a datagram, so a message is never
 * believed: all it can do is have NerdPoll read a device again that it polls anyway.
 */
export type MessageTopic = "link" | "neighbor" | "configuration" | "hardware" | "redundancy" | "spanning tree" | "restart";

/** Traps by their OID. A trap that is not here changes nothing NerdPoll reads. */
const TRAPS: Record<string, MessageTopic> = {
  // SNMPv2-MIB: coldStart, warmStart, linkDown, linkUp.
  "1.3.6.1.6.3.1.1.5.1": "restart",
  "1.3.6.1.6.3.1.1.5.2": "restart",
  "1.3.6.1.6.3.1.1.5.3": "link",
  "1.3.6.1.6.3.1.1.5.4": "link",
  // LLDP-MIB lldpRemTablesChange.
  "1.0.8802.1.1.2.0.0.1": "neighbor",
  // OSPF-TRAP-MIB ospfNbrStateChange, and BGP4-MIB's two notifications by their new and old numbers.
  "1.3.6.1.2.1.14.16.2.2": "neighbor",
  "1.3.6.1.2.1.15.0.1": "neighbor",
  "1.3.6.1.2.1.15.0.2": "neighbor",
  "1.3.6.1.2.1.15.7.1": "neighbor",
  "1.3.6.1.2.1.15.7.2": "neighbor",
  // BRIDGE-MIB newRoot. Its topologyChange comes with every port that starts to forward, which linkUp says.
  "1.3.6.1.2.1.17.0.1": "spanning tree",
  // ENTITY-MIB entConfigChange, and CISCO-ENTITY-FRU-CONTROL-MIB: a module's status, a part put in, and one taken out.
  "1.3.6.1.2.1.47.2.0.1": "hardware",
  "1.3.6.1.4.1.9.9.117.2.0.1": "hardware",
  "1.3.6.1.4.1.9.9.117.2.0.3": "hardware",
  "1.3.6.1.4.1.9.9.117.2.0.4": "hardware",
  // VRRP-MIB vrrpTrapNewMaster, CISCO-HSRP-MIB cHsrpStateChange, and FORTINET-FORTIGATE-MIB fgTrapHaSwitch.
  "1.3.6.1.2.1.68.0.1": "redundancy",
  "1.3.6.1.4.1.9.9.106.2.0.1": "redundancy",
  "1.3.6.1.4.1.12356.101.2.0.401": "redundancy",
  "1.3.6.1.4.1.12356.101.2.0.402": "redundancy",
  // CISCO-CONFIG-MAN-MIB, JUNIPER-CFGMGMT-MIB, HUAWEI-CONFIG-MAN-MIB, HH3C-CONFIG-MAN-MIB, and FORTINET-FORTIGATE-MIB fgFmTrapConfChange.
  "1.3.6.1.4.1.9.9.43.2.0.1": "configuration",
  "1.3.6.1.4.1.9.9.43.2.0.2": "configuration",
  "1.3.6.1.4.1.2636.4.5.0.1": "configuration",
  "1.3.6.1.4.1.2011.6.10.2.1": "configuration",
  "1.3.6.1.4.1.12356.101.6.0.1003": "configuration",
  "1.3.6.1.4.1.25506.2.4.2.1": "configuration",
};

/**
 * Three of them are also sent when a configuration is only shown or saved, which NerdPoll's own backups do: they count only
 * when the destination of the event is the running configuration (ccmHistoryEventConfigDestination, hwCfgLogDesData, hh3cCfgLogDesData).
 */
const INTO_RUNNING: Record<string, { column: string; running: number }> = {
  "1.3.6.1.4.1.9.9.43.2.0.1": { column: "1.3.6.1.4.1.9.9.43.1.1.6.1.5.", running: 3 },
  "1.3.6.1.4.1.2011.6.10.2.1": { column: "1.3.6.1.4.1.2011.6.10.1.1.7.1.5.", running: 2 },
  "1.3.6.1.4.1.25506.2.4.2.1": { column: "1.3.6.1.4.1.25506.2.4.1.1.7.1.5.", running: 2 },
};

/** SNMPv1 has no OID of its own for a trap, and one made from it gets a 0 before the last number. */
const plain = (oid: string) => oid.replace(/\.0(\.\d+)$/, "$1");
const BY_OID = new Map(Object.entries(TRAPS).map(([oid, topic]) => [plain(oid), { topic, into: INTO_RUNNING[oid] }]));

const SNMP_TRAP_OID = "1.3.6.1.6.3.1.1.4.1.0";

/** What a trap says changed. Null for one that says something else, one that is encrypted, and what is no trap at all. */
export function readTrap(data: Buffer): MessageTopic | null {
  try {
    const parts = children(readDer(data));
    const version = small(parts[0]);
    // v1 and v2c: a version, a community, and the PDU. The community is not looked at.
    if (version === 0 || version === 1) return topicOf(parts[2]);
    if (version !== 3) return null;
    const flags = child(parts[1]!, 2, 0x04).content[0] ?? 0;
    // The second bit: the rest is encrypted.
    if ((flags & 2) !== 0) return null;
    return topicOf(children(parts[3]!)[2]);
  } catch {
    // Anything at all may arrive on an open port.
    return null;
  }
}

function topicOf(pdu: DerNode | undefined): MessageTopic | null {
  if (pdu?.tag === 0xa4) {
    const [enterprise, , generic, specific, , pairs] = children(pdu);
    const kind = small(generic);
    const oid = kind === 6 ? `${oidOf(enterprise)}.${small(specific)}` : `1.3.6.1.6.3.1.1.5.${kind + 1}`;
    return known(oid, pairs);
  }
  if (pdu?.tag !== 0xa7) return null;
  const pairs = child(pdu, 3, 0x30);
  for (const pair of children(pairs).slice(0, 8)) {
    const [name, value] = children(pair);
    if (oidOf(name) === SNMP_TRAP_OID) return known(oidOf(value), pairs);
  }
  return null;
}

function known(oid: string, pairs: DerNode | undefined): MessageTopic | null {
  const trap = BY_OID.get(plain(oid));
  if (!trap?.into) return trap?.topic ?? null;
  const { column, running } = trap.into;
  for (const pair of pairs ? children(pairs).slice(0, 16) : []) {
    const [name, value] = children(pair);
    if (oidOf(name).startsWith(column)) return small(value) === running ? trap.topic : null;
  }
  return null;
}

function small(node: DerNode | undefined): number {
  if (node?.tag !== 0x02 || node.content.length < 1 || node.content.length > 6) throw new Error("not a small number");
  return node.content.readIntBE(0, node.content.length);
}

function oidOf(node: DerNode | undefined): string {
  if (node?.tag !== 0x06 || node.content.length === 0 || node.content.length > 128) throw new Error("not an OID");
  const numbers: number[] = [];
  let value = 0;
  for (const byte of node.content) {
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) !== 0) continue;
    numbers.push(value);
    value = 0;
  }
  const first = numbers[0]!;
  const top = Math.min(2, Math.floor(first / 40));
  return [top, first - top * 40, ...numbers.slice(1)].join(".");
}

/** Words of the vendors' own messages. Each is a plain search: nothing in them can take long on a hostile line. */
const LINES: [MessageTopic, RegExp][] = [
  // Cisco IOS, IOS-XE, and Arista EOS name a message %FACILITY-SEVERITY-NAME; NX-OS the same way.
  ["configuration", /%(SYS|VSHD)-\d-(VSHD_SYSLOG_)?CONFIG_I\b/],
  ["link", /%(LINK|LINEPROTO)-\d-(UPDOWN|CHANGED)\b/],
  ["link", /%ETHPORT-\d-IF_(UP|DOWN)/],
  ["link", /%ETH_PORT_CHANNEL-\d-PORT_(UP|DOWN|INDIVIDUAL)/],
  ["neighbor", /%(OSPF|OSPFV3|BGP|CLNS|ISIS|ROUTING-BGP|ROUTING-OSPF|ROUTING-ISIS)-\d-ADJCH/],
  ["neighbor", /%DUAL-\d-NBRCHANGE\b/],
  ["neighbor", /%LLDP-\d-NEIGHBOR_/],
  ["redundancy", /%(HSRP|VRRP|STANDBY|GLBP)-\d-STATECHANGE\b/],
  ["spanning tree", /%SPANTREE-\d-ROOTCHANGE\b/],
  ["hardware", /%(PLATFORM_)?(OIR|STACKMGR|IOSXE_OIR)-\d-/],
  ["restart", /%SYS-\d-RESTART\b/],
  // Cisco ASA and Firepower: a line protocol up or down, a command that changed the configuration, and a failover.
  ["link", /%(ASA|FTD)-\d-41100[12]\b/],
  // Not 111008: it names every command but show, NerdPoll's own among them.
  ["configuration", /%(ASA|FTD)-\d-111010\b/],
  ["redundancy", /%(ASA|FTD)-\d-10400[12]\b/],
  // Junos.
  ["link", /\bSNMP_TRAP_LINK_(UP|DOWN)\b/],
  ["configuration", /\bUI_COMMIT(_COMPLETED)?\b/],
  ["neighbor", /\b(RPD_BGP_NEIGHBOR_STATE_CHANGED|RPD_OSPF_NBR(UP|DOWN)|RPD_ISIS_ADJ(UP|DOWN))\b/],
  // H3C, HPE Comware, and Huawei: a module, a severity, and a name, with a number right before it on some.
  ["link", /IFNET\/\d\/(PHY_UPDOWN|LINK_UPDOWN)\b/],
  ["configuration", /CFGMAN\/\d\/CFGMAN_CFGCHANGED\b/],
  ["neighbor", /LLDP\/\d\/LLDP_(CREATE|DELETE)_NEIGHBOR\b/],
  // FortiOS writes fields.
  ["link", /\blogdesc="Interface status changed"/],
  ["configuration", /\blogdesc="(Object attribute|Attribute|Object) configured"/],
  // ArubaOS-CX and MikroTik RouterOS write sentences.
  ["link", /\bLink status for interface \S{1,40} is (up|down)\b/],
  ["link", /\binterface,\S{1,40} \S{1,60} link (up|down)\b/],
];

/** The longest part of a line that is looked at. */
const LONGEST = 2048;

/** What a syslog line says changed, or null. */
export function readSyslog(data: Buffer): MessageTopic | null {
  const text = data.subarray(0, LONGEST).toString("latin1");
  return LINES.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}
