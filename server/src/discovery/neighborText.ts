import type { NeighborSnapshot } from "./collect.js";

/**
 * Parsers for neighbor CLI output collected over SSH:
 * `show cdp neighbors detail` (Cisco IOS, IOS-XE, NX-OS) and
 * `show lldp neighbors detail` (Cisco IOS, IOS-XE, NX-OS, Arista EOS).
 * Unknown lines are ignored, so a newer release with extra fields still parses.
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
    ]);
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
    ]);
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
      neighbor.remoteIp = field(block, [new RegExp(`Management Address\\s*:\\s*${IPV4.source}`, "i")]);
      if (neighbor.remoteChassisId || neighbor.remoteName) out.push(neighbor);
    }
  }
  return out;
}
