import { isIP } from "node:net";
import type { NeighborSnapshot } from "./collect.js";
import { canonicalIp, normalizeMac } from "./ip.js";

/**
 * Parsers for neighbor CLI output collected over SSH:
 * `show cdp neighbors detail` (Cisco IOS, IOS-XE, NX-OS),
 * `show lldp neighbors detail` (Cisco IOS, IOS-XE, NX-OS, Arista EOS),
 * `show lldp neighbors` (Junos), and
 * `display lldp neighbor` (Huawei VRP) or `display lldp neighbor-information verbose` (H3C and HPE Comware).
 * Unknown lines are ignored, so a newer release with extra fields still parses.
 * A neighbor that reports both an IPv4 and an IPv6 management address keeps the IPv4 one.
 */

function field(block: string, patterns: RegExp[]): string {
  for (const pattern of patterns) {
    const match = pattern.exec(block);
    if (match?.[1]) return match[1].trim().replace(/^"|"$/g, "").replace(/,$/, "").trim();
  }
  return "";
}

function blank(protocol: "cdp" | "lldp"): NeighborSnapshot {
  return {
    protocol,
    source: "ssh",
    localInterface: "",
    remoteName: "",
    remoteInterface: "",
    remotePlatform: "",
    remoteIp: "",
    remoteChassisId: "",
    remoteCapabilities: "",
  };
}

const IPV4 = /(\d{1,3}(?:\.\d{1,3}){3})/;
const IPV6 = /([0-9A-Fa-f]*:[0-9A-Fa-f:.]+)/;

/** The first IPv6 address the patterns find, canonical, or "". */
function ipv6Field(block: string, patterns: RegExp[]): string {
  for (const pattern of patterns) {
    const value = pattern.exec(block)?.[1]?.trim() ?? "";
    if (isIP(value) === 6) return canonicalIp(value);
  }
  return "";
}

export function parseCdpDetail(text: string): NeighborSnapshot[] {
  const blocks = text.replace(/\r/g, "").split(/^-{5,}\s*$/m);
  const out: NeighborSnapshot[] = [];
  for (const block of blocks) {
    const remoteName = field(block, [/^\s*Device ID\s*:\s*(.+)$/im]);
    if (!remoteName) continue;
    const neighbor = blank("cdp");
    neighbor.remoteName = remoteName;
    neighbor.remoteIp = field(block, [
      new RegExp(`^\\s*IP(?:v4)? [Aa]ddress\\s*:\\s*${IPV4.source}`, "m"),
      new RegExp(`Mgmt address\\(es\\):\\s*\\n\\s*IP(?:v4)? [Aa]ddress\\s*:\\s*${IPV4.source}`, "m"),
    ]) || ipv6Field(block, [new RegExp(`^\\s*IPv6 [Aa]ddress\\s*:\\s*${IPV6.source}`, "m")]);
    neighbor.remotePlatform = field(block, [/^\s*Platform\s*:\s*([^,\n]+)/im]);
    neighbor.remoteCapabilities = field(block, [/Capabilities\s*:\s*(.+)$/im]);
    neighbor.localInterface = field(block, [/^\s*Interface\s*:\s*([^,\n]+)/im]);
    neighbor.remoteInterface = field(block, [/Port ID \(outgoing port\)\s*:\s*(.+)$/im]);
    out.push(neighbor);
  }
  return out;
}

export function parseLldpDetail(text: string): NeighborSnapshot[] {
  const clean = text.replace(/\r/g, "");
  // Arista EOS: "Interface Ethernet1 detected 1 LLDP neighbors:" then one block per neighbor.
  if (/detected \d+ LLDP neighbors/i.test(clean)) return parseEosLldp(clean);
  const blocks = clean.split(/^-{5,}\s*$/m);
  const out: NeighborSnapshot[] = [];
  for (const block of blocks) {
    const chassis = field(block, [/^\s*Chassis id\s*:\s*(.+)$/im]);
    const remoteName = field(block, [/^\s*System Name\s*:\s*(.+)$/im]);
    if (!chassis && !remoteName) continue;
    const neighbor = blank("lldp");
    neighbor.remoteChassisId = chassis;
    neighbor.remoteName = remoteName;
    neighbor.localInterface = field(block, [/^\s*Local (?:Intf|Port id)\s*:\s*(.+)$/im]);
    const portId = field(block, [/^\s*Port id\s*:\s*(.+)$/im]);
    const portDescription = field(block, [/^\s*Port Description\s*:\s*(.+)$/im]);
    neighbor.remoteInterface = /^([0-9a-f]{4}\.){2}[0-9a-f]{4}$|^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(portId) && portDescription ? portDescription : portId;
    neighbor.remotePlatform = field(block, [/^\s*System Description\s*:\s*\n\s*(.+)$/im, /^\s*System Description\s*:\s*(.+)$/im]);
    neighbor.remoteCapabilities = field(block, [/^\s*Enabled Capabilities\s*:\s*(.+)$/im, /^\s*System Capabilities\s*:\s*(.+)$/im]);
    neighbor.remoteIp = field(block, [
      new RegExp(`Management Addresses\\s*:\\s*\\n\\s*IP(?:v4)?\\s*:\\s*${IPV4.source}`, "i"),
      new RegExp(`^\\s*Management Address(?: IPV4)?\\s*:\\s*${IPV4.source}`, "im"),
    ]) || ipv6Field(block, [new RegExp(`^\\s*IPV6\\s*:\\s*${IPV6.source}`, "im"), new RegExp(`^\\s*Management Address IPV6\\s*:\\s*${IPV6.source}`, "im")]);
    out.push(neighbor);
  }
  return out;
}

function parseEosLldp(text: string): NeighborSnapshot[] {
  const out: NeighborSnapshot[] = [];
  const sections = text.split(/^Interface\s+(\S+)\s+detected\s+\d+\s+LLDP neighbors:\s*$/im);
  // split() keeps the captured interface name: [before, ifName, body, ifName, body, ...]
  for (let i = 1; i < sections.length; i += 2) {
    const localInterface = sections[i]!;
    const body = sections[i + 1] ?? "";
    for (const block of body.split(/^\s*Neighbor\s+/m).slice(1)) {
      const neighbor = blank("lldp");
      neighbor.localInterface = localInterface;
      neighbor.remoteChassisId = field(block, [/Chassis ID\s*:\s*(.+)$/im]);
      neighbor.remoteInterface = field(block, [/^\s*Port ID\s*:\s*(.+)$/im]);
      neighbor.remoteName = field(block, [/System Name\s*:\s*(.+)$/im]);
      neighbor.remotePlatform = field(block, [/System Description\s*:\s*(.+)$/im]);
      neighbor.remoteCapabilities = field(block, [/Enabled Capabilities\s*:\s*(.+)$/im, /System Capabilities\s*:\s*(.+)$/im]);
      neighbor.remoteIp =
        field(block, [new RegExp(`Management Address\\s*:\\s*${IPV4.source}`, "i")]) ||
        ipv6Field(block, [new RegExp(`Management Address\\s*:\\s*${IPV6.source}`, "i")]);
      if (neighbor.remoteChassisId || neighbor.remoteName) out.push(neighbor);
    }
  }
  return out;
}

/**
 * Junos `show lldp neighbors`: a table. Columns are found from the header, so a
 * release that adds or widens a column still parses. The table has no
 * management address.
 */
export function parseJunosLldp(text: string): NeighborSnapshot[] {
  const lines = text.replace(/\r/g, "").split("\n");
  const headerAt = lines.findIndex((line) => /^Local Interface\s+/i.test(line) && /System Name/i.test(line));
  if (headerAt < 0) return [];
  const header = lines[headerAt]!;
  const columns = ["Local Interface", "Parent Interface", "Chassis Id", "Port info", "System Name"]
    .map((name) => ({ name, at: header.toLowerCase().indexOf(name.toLowerCase()) }))
    .filter((column) => column.at >= 0)
    .sort((a, b) => a.at - b.at);
  const out: NeighborSnapshot[] = [];
  for (const line of lines.slice(headerAt + 1)) {
    if (!line.trim() || /^\{|^\s*$/.test(line)) continue;
    const cells: Record<string, string> = {};
    columns.forEach((column, i) => {
      const end = columns[i + 1]?.at ?? line.length;
      cells[column.name] = line.slice(column.at, end).trim();
    });
    // A row whose cells do not line up (a wrapped name) falls back to splitting on runs of spaces.
    const parts = line.trim().split(/\s{2,}/);
    const pick = (name: string, index: number) => cells[name] || parts[index] || "";
    const neighbor = blank("lldp");
    neighbor.localInterface = pick("Local Interface", 0);
    neighbor.remoteChassisId = normalizeMac(pick("Chassis Id", 2)) || pick("Chassis Id", 2);
    neighbor.remoteInterface = pick("Port info", 3);
    neighbor.remoteName = pick("System Name", 4);
    if (neighbor.localInterface && (neighbor.remoteName || neighbor.remoteChassisId)) out.push(neighbor);
  }
  return out;
}

/**
 * Huawei VRP `display lldp neighbor` and H3C / HPE Comware
 * `display lldp neighbor-information verbose`: one block of "key : value"
 * lines per neighbor, under a line that names the local port.
 */
export function parseDisplayLldp(text: string): NeighborSnapshot[] {
  const out: NeighborSnapshot[] = [];
  let local = "";
  let current: NeighborSnapshot | null = null;
  let portId = "";
  let portDescription = "";
  const finish = () => {
    if (current && (current.remoteName || current.remoteChassisId)) {
      current.remoteInterface = normalizeMac(portId) && portDescription ? portDescription : portId || portDescription;
      out.push(current);
    }
    current = null;
    portId = "";
    portDescription = "";
  };
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const huawei = /^(\S+) has \d+ neighbors?(?:\(s\))?:?\s*$/i.exec(raw.trim());
    const comware = /neighbor-information of port \d+\[([^\]]+)\]/i.exec(raw);
    if (huawei || comware) {
      finish();
      local = (huawei?.[1] ?? comware?.[1] ?? "").trim();
      continue;
    }
    const pair = /^\s*([A-Za-z][A-Za-z0-9 ()/-]*?)\s*:\s*(.*)$/.exec(raw);
    if (!pair) continue;
    const key = pair[1]!.toLowerCase().replace(/[^a-z]/g, "");
    const value = pair[2]!.trim();
    if (key === "neighborindex" || key === "lldpneighborindex") {
      finish();
      current = blank("lldp");
      current.localInterface = local;
      continue;
    }
    if (!current) {
      if (key !== "chassistype" && key !== "chassisid") continue;
      current = blank("lldp");
      current.localInterface = local;
    }
    if (key === "chassisid") current.remoteChassisId = normalizeMac(value) || value;
    else if (key === "portid") portId = value;
    else if (key === "portdescription") portDescription = value;
    else if (key === "systemname") current.remoteName = value;
    else if (key === "systemdescription") current.remotePlatform = value.split(/\s{2,}/)[0]!.slice(0, 200);
    else if (key === "systemcapabilitiesenabled") current.remoteCapabilities = value;
    else if (key === "managementaddress") {
      if (isIP(value) === 4) current.remoteIp = value;
      else if (isIP(value) === 6 && !current.remoteIp) current.remoteIp = canonicalIp(value);
    }
  }
  finish();
  return out;
}
