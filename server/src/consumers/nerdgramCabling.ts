/**
 * Cable maps checked against neighbors (#129). NerdGram compares a cable map
 * with CDP or LLDP *detail* text (POST /api/v1/cablemaps/check-neighbors). This
 * module writes that text from the neighbors NerdPoll stored, in the form
 * NerdGram's parsers read, and joins NerdGram's answers into one result.
 *
 * NerdGram's parsers (server/src/neighbors/cdp.ts, lldp.ts, clean.ts in
 * NerdGram1337) read:
 * - a prompt line, `core-sw1#show cdp neighbors detail`, that names the device
 *   the lines after it came from: a name that starts with a letter and holds
 *   only letters, digits, `_`, `.`, and `-`, up to 64 characters;
 * - a line of five or more dashes, which ends one neighbor;
 * - CDP: `Device ID: <name>` and `Interface: <local>,  Port ID (outgoing port): <remote>`;
 * - LLDP: `Local Intf: <local>`, `System Name: <name>`, and `Port id: <remote>`.
 * Values are device data, so a control character in one never starts a line.
 */
import type { NeighborRow } from "../devices/store.js";

export type CableProtocol = "cdp" | "lldp";

/** What NerdGram reads in one call. */
export const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
/** NerdGram reads at most 50,000 neighbors a call. */
export const MAX_CALL_NEIGHBORS = 40_000;
/** Findings kept per diagram and map. NerdGram lists at most 500 a call. */
export const FINDINGS_KEEP = 500;
/** Notes kept per diagram and map. */
const NOTES_KEEP = 10;

/** In the order NerdGram lists them. The last two say what the output cannot, so they are not differences. */
export const CABLE_FINDING_KINDS = ["different", "port", "missing", "no-port", "incomplete", "unnamed", "unseen"] as const;
export type CableFindingKind = (typeof CABLE_FINDING_KINDS)[number];

export const isDifference = (kind: CableFindingKind): boolean => kind !== "unseen" && kind !== "unnamed";

/** One finding, as NerdPoll keeps it: NerdGram's fields, the protocol, and the device and interface it is about, when NerdPoll has them. */
export type CableFinding = {
  kind: CableFindingKind;
  protocol: CableProtocol;
  device: string;
  port: string;
  neighbor: string;
  neighborPort: string;
  cable: string;
  message: string;
  deviceId: number | null;
  interface: string;
};

/** One answer of NerdGram's check, read defensively. */
export type NeighborCheck = {
  neighbors: number;
  matched: number;
  differences: number;
  unseen: number;
  more: number;
  findings: Omit<CableFinding, "protocol" | "deviceId" | "interface">[];
  notes: string[];
};

/** The text of one call, with the neighbors in it. */
export type OutputChunk = { text: string; neighbors: number };

export type NeighborOutputs = {
  cdp: OutputChunk[];
  lldp: OutputChunk[];
  /** Neighbors sent, in both protocols. */
  sent: number;
  /** Neighbors without a local port, a neighbor name, or the neighbor's port: NerdGram cannot compare them. */
  leftOut: number;
  /** Devices whose name NerdGram cannot read in a prompt, with their neighbors left out. */
  unnamedDevices: number;
  /** Every port a neighbor was sent on, from either end: device name (lower case) and port key. */
  seen: Set<string>;
};

/** The device a prompt line names, as NerdGram reads it. */
export const PROMPT_NAME = /^[A-Za-z][\w.-]{0,63}$/;

/** A C0 or C1 control character, DEL, or a line or paragraph separator. */
export function isControl(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
}

/** A value of device data on one line: no control character, no run of spaces, at most 200 characters. */
export function oneLine(value: string): string {
  return [...value]
    .map((char) => (isControl(char) ? " " : char))
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200)
    .trim();
}

const PORT_PREFIXES: [RegExp, string][] = [
  [/^(?:hundredgig(?:abit)?(?:ethernet|e)?|hu)/, "hu"],
  [/^(?:fortygig(?:abit)?(?:ethernet|e)?|fo)/, "fo"],
  [/^(?:twentyfivegig(?:abit)?(?:ethernet|e)?|twe)/, "twe"],
  [/^(?:twogig(?:abit)?(?:ethernet|e)?|tw)/, "tw"],
  [/^(?:fivegig(?:abit)?(?:ethernet|e)?|fi)/, "fi"],
  [/^(?:tengig(?:abit)?(?:ethernet|e)?|te)/, "te"],
  [/^(?:gigabitethernet|gige|gig|gi)/, "gi"],
  [/^(?:fastethernet|fa)/, "fa"],
  [/^(?:port-?channel|po)/, "po"],
  [/^(?:ethernet|eth|et)/, "et"],
  [/^(?:management|mgmt)/, "mgmt"],
];

/**
 * A port's name for comparing two spellings: `GigabitEthernet0/1`, `Gi0/1`, and
 * `gi 0/1` are one port. NerdGram may write a port in its long form.
 */
export function portKey(name: string): string {
  const compact = name.toLowerCase().replace(/[\s_]+/g, "");
  if (/^[a-z]{2,3}-\d/.test(compact)) return compact;
  for (const [pattern, key] of PORT_PREFIXES) {
    const match = pattern.exec(compact);
    if (!match) continue;
    const rest = compact.slice(match[0].length).replace(/^[-/]+/, "");
    if (/^\d/.test(rest)) return `${key}${rest}`;
  }
  return compact;
}

/** One device's name as NerdGram compares names: lower case. */
const nameKey = (name: string) => name.trim().toLowerCase();

/** The key of a port on a device, for the ports a check saw. */
export const seenKey = (device: string, port: string) => `${nameKey(device)}\n${portKey(port)}`;

/**
 * The CDP and LLDP detail text of a diagram's devices, from their stored
 * neighbors. A port CDP and LLDP both report is written once, as CDP, so a
 * neighbor is never counted twice. Each call holds whole devices, at most
 * MAX_OUTPUT_BYTES and MAX_CALL_NEIGHBORS.
 */
export function neighborOutputs(devices: { id: number; name: string }[], neighbors: NeighborRow[]): NeighborOutputs {
  const byDevice = new Map<number, NeighborRow[]>();
  for (const neighbor of neighbors) {
    const list = byDevice.get(neighbor.device_id);
    if (list) list.push(neighbor);
    else byDevice.set(neighbor.device_id, [neighbor]);
  }
  const blocks: Record<CableProtocol, { text: string; neighbors: number }[]> = { cdp: [], lldp: [] };
  const seen = new Set<string>();
  let sent = 0;
  let leftOut = 0;
  let unnamedDevices = 0;
  const ordered = [...devices].sort((a, b) => a.name.localeCompare(b.name));
  for (const device of ordered) {
    const own = byDevice.get(device.id) ?? [];
    if (own.length === 0) continue;
    const name = oneLine(device.name);
    if (!PROMPT_NAME.test(name)) {
      unnamedDevices += 1;
      leftOut += own.length;
      continue;
    }
    const written: Record<CableProtocol, string[]> = { cdp: [], lldp: [] };
    const counts: Record<CableProtocol, number> = { cdp: 0, lldp: 0 };
    const cdpPorts = new Set<string>();
    const unique = new Set<string>();
    // CDP first, so a port LLDP also reports is skipped there.
    for (const protocol of ["cdp", "lldp"] as const) {
      for (const neighbor of own.filter((item) => item.protocol === protocol).sort((a, b) => a.local_interface.localeCompare(b.local_interface) || a.remote_name.localeCompare(b.remote_name))) {
        const local = oneLine(neighbor.local_interface);
        const remote = oneLine(neighbor.remote_name);
        const remotePort = oneLine(neighbor.remote_interface);
        if (!local || !remote || !remotePort) {
          leftOut += 1;
          continue;
        }
        const id = `${portKey(local)}\n${nameKey(remote)}\n${portKey(remotePort)}`;
        if (unique.has(id) || (protocol === "lldp" && cdpPorts.has(portKey(local)))) continue;
        unique.add(id);
        if (protocol === "cdp") cdpPorts.add(portKey(local));
        seen.add(seenKey(name, local));
        seen.add(seenKey(remote, remotePort));
        sent += 1;
        counts[protocol] += 1;
        written[protocol].push(
          protocol === "cdp"
            ? `-------------------------\nDevice ID: ${remote}\nInterface: ${local.replace(/,/g, " ")},  Port ID (outgoing port): ${remotePort}\n`
            : `------------------------------------------------\nLocal Intf: ${local}\nPort id: ${remotePort}\nSystem Name: ${remote}\n`,
        );
      }
    }
    for (const protocol of ["cdp", "lldp"] as const) {
      if (counts[protocol] === 0) continue;
      blocks[protocol].push({ text: `${name}#show ${protocol} neighbors detail\n${written[protocol].join("\n")}\n`, neighbors: counts[protocol] });
    }
  }
  const chunk = (list: { text: string; neighbors: number }[]): OutputChunk[] => {
    const out: OutputChunk[] = [];
    let text = "";
    let count = 0;
    for (const block of list) {
      const size = Buffer.byteLength(block.text);
      // A device too large for one call on its own is left out: NerdGram would refuse it.
      if (size > MAX_OUTPUT_BYTES || block.neighbors > MAX_CALL_NEIGHBORS) {
        leftOut += block.neighbors;
        sent -= block.neighbors;
        continue;
      }
      if (text && (Buffer.byteLength(text) + size > MAX_OUTPUT_BYTES || count + block.neighbors > MAX_CALL_NEIGHBORS)) {
        out.push({ text, neighbors: count });
        text = "";
        count = 0;
      }
      text += block.text;
      count += block.neighbors;
    }
    if (text) out.push({ text, neighbors: count });
    return out;
  };
  return { cdp: chunk(blocks.cdp), lldp: chunk(blocks.lldp), sent, leftOut, unnamedDevices, seen };
}

/** A finding's identity, for telling a new difference from one the check before had. */
export const findingKey = (finding: Pick<CableFinding, "kind" | "device" | "port" | "neighbor" | "neighborPort" | "cable">) =>
  [finding.kind, nameKey(finding.device), portKey(finding.port), nameKey(finding.neighbor), portKey(finding.neighborPort), finding.cable.toLowerCase()].join("\n");

export type CableCheckResult = {
  neighbors: number;
  matched: number;
  differences: number;
  unseen: number;
  more: number;
  findings: CableFinding[];
  notes: string[];
};

/**
 * NerdGram's answers to every call of one check, as one result. Each call reads only its own
 * output, so a recorded cable one call did not see is dropped when another call saw its port.
 * Each finding is tied to the device and interface it is about, when NerdPoll has them.
 */
export function mergeChecks(
  answers: { protocol: CableProtocol; check: NeighborCheck }[],
  seen: Set<string>,
  devices: { id: number; name: string }[],
  interfaces: { device_id: number; name: string }[],
): CableCheckResult {
  const deviceByName = new Map<string, number>();
  for (const device of devices) deviceByName.set(nameKey(oneLine(device.name)), device.id);
  const interfaceOf = new Map<string, string>();
  for (const item of interfaces) interfaceOf.set(`${item.device_id}\n${portKey(item.name)}`, item.name);
  const findings: CableFinding[] = [];
  const keys = new Set<string>();
  let neighbors = 0;
  let matched = 0;
  let differences = 0;
  let more = 0;
  const notes: string[] = [];
  for (const { protocol, check } of answers) {
    neighbors += check.neighbors;
    matched += check.matched;
    differences += check.differences;
    more += check.more;
    for (const note of check.notes) if (!notes.includes(note)) notes.push(note);
    for (const finding of check.findings) {
      if (finding.kind === "unseen" && seen.has(seenKey(finding.device, finding.port))) continue;
      const key = findingKey(finding);
      if (keys.has(key)) continue;
      keys.add(key);
      const deviceId = deviceByName.get(nameKey(finding.device)) ?? null;
      findings.push({
        ...finding,
        protocol,
        deviceId,
        interface: deviceId === null ? "" : (interfaceOf.get(`${deviceId}\n${portKey(finding.port)}`) ?? ""),
      });
    }
  }
  findings.sort((a, b) => CABLE_FINDING_KINDS.indexOf(a.kind) - CABLE_FINDING_KINDS.indexOf(b.kind) || a.device.localeCompare(b.device) || a.port.localeCompare(b.port));
  const unseen = findings.filter((item) => item.kind === "unseen").length;
  return { neighbors, matched, differences, unseen, more: more + Math.max(0, findings.length - FINDINGS_KEEP), findings: findings.slice(0, FINDINGS_KEEP), notes: notes.slice(0, NOTES_KEEP) };
}

/** `12 matched, 2 differences, 1 recorded cable not seen` */
export function cablingSummary(result: Pick<CableCheckResult, "matched" | "differences" | "unseen">): string {
  const parts = [`${result.matched} matched`];
  parts.push(result.differences === 0 ? "no differences" : `${result.differences} difference${result.differences === 1 ? "" : "s"}`);
  if (result.unseen > 0) parts.push(`${result.unseen} recorded cable${result.unseen === 1 ? "" : "s"} not seen`);
  return parts.join(", ");
}
