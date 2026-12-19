import { mergeVlans, parseVlanList, type PortVlans, type VlanReading, type VlanSnapshot } from "./vlans.js";

/**
 * VLAN commands' text output. Each parser returns the device's VLANs and the
 * ports it can place: an access port in one VLAN, or a trunk with the VLANs
 * it carries and its native VLAN. A port the output does not place is left
 * out, never guessed.
 */

const lines = (text: string) => text.replace(/\r/g, "").split("\n");
const DASHES = /^[\s-]+$/;
/** A port name as a VLAN table prints it: Gi1/0/1, Et49/1, Eth1/1, Po10. Not Cpu or an MLAG peer's port (PEt1, PPo10). */
const PORT = /^(?!P(?:Et|Po)\d)(?!Cpu$)[A-Za-z][\w\-./:]*\d$/;

/** The token in a fixed-width row that starts at or after a header column. */
function tokenAt(line: string, column: number): string {
  const pattern = /\S+/g;
  for (let match = pattern.exec(line); match; match = pattern.exec(line)) {
    if (match.index + match[0].length > column) return match[0];
  }
  return "";
}

/**
 * Cisco IOS, NX-OS, and Arista EOS `show vlan brief`: each VLAN's ID, name,
 * and status, then its ports. IOS lists only access ports there; EOS lists
 * trunks too, so a port in more than one VLAN is placed by the trunk command.
 */
export function parseShowVlanBrief(text: string): { vlans: VlanSnapshot[]; members: Map<string, number[]> } {
  const vlans: VlanSnapshot[] = [];
  const members = new Map<string, number[]>();
  let columns: { name: number; status: number; ports: number } | null = null;
  let current: number | null = null;
  for (const line of lines(text)) {
    if (/^VLAN\s+Name\s+Status\s+Ports/i.test(line)) {
      columns = { name: line.search(/Name/), status: line.search(/Status/), ports: line.search(/Ports/) };
      current = null;
      continue;
    }
    if (!columns || !line.trim() || DASHES.test(line)) continue;
    let ports = "";
    const row = /^(\d{1,4})\s/.exec(line);
    if (row) {
      const id = Number(row[1]);
      const name = line.slice(columns.name, columns.status).trim();
      const status = line.slice(columns.status, columns.ports).trim().split(/\s+/)[0] ?? "";
      // act/unsup: Cisco's FDDI and Token Ring VLANs.
      current = /unsup/i.test(status) ? null : id;
      if (current !== null) vlans.push({ id, name });
      ports = line.slice(columns.ports);
    } else if (/^\s/.test(line) && current !== null) {
      ports = line;
    } else {
      current = null;
    }
    if (current === null) continue;
    for (const port of ports.split(/[,\s]+/).filter((token) => PORT.test(token))) members.set(port, [...(members.get(port) ?? []), current]);
  }
  return { vlans: mergeVlans(vlans), members };
}

/**
 * `show interfaces trunk` (IOS, EOS) and `show interface trunk` (NX-OS): the
 * native VLAN from the first section and the allowed VLANs from the "Vlans
 * allowed" one. The other sections (active, forwarding, err-disabled) are not
 * the configuration and are skipped.
 */
export function parseShowInterfacesTrunk(text: string): PortVlans[] {
  const ports = new Map<string, { native: number | null; allowed: string }>();
  let section: "native" | "allowed" | "other" | null = null;
  let nativeColumn = -1;
  let last = "";
  const entry = (port: string) => {
    const found = ports.get(port) ?? { native: null, allowed: "" };
    ports.set(port, found);
    return found;
  };
  for (const line of lines(text)) {
    if (/^Port\s/.test(line)) {
      if (/\bNative\b/i.test(line)) {
        section = "native";
        nativeColumn = line.search(/Native/i);
      } else if (/^Port\s+Vlans allowed( on trunk)?\s*$/i.test(line)) section = "allowed";
      else section = "other";
      last = "";
      continue;
    }
    if (!section || section === "other" || !line.trim() || DASHES.test(line)) continue;
    if (/^\s/.test(line)) {
      // A long allowed list wraps onto lines that start with spaces.
      if (section === "allowed" && last) entry(last).allowed += `,${line.trim()}`;
      continue;
    }
    const port = line.trim().split(/\s+/)[0] ?? "";
    if (!PORT.test(port)) continue;
    last = port;
    if (section === "native") {
      const native = Number(tokenAt(line, nativeColumn));
      entry(port).native = Number.isInteger(native) && native >= 1 && native <= 4094 ? native : null;
    } else {
      entry(port).allowed = line.trim().slice(port.length).trim();
    }
  }
  const out: PortVlans[] = [];
  for (const [port, { native, allowed }] of ports) {
    const list = allowed ? parseVlanList(allowed.replace(/^,|,$/g, "")) : null;
    out.push({ interface: port, mode: "trunk", accessVlan: null, nativeVlan: native, trunkVlans: list === undefined ? null : list });
  }
  return out;
}

/** IOS, NX-OS, and EOS: names and access ports from `show vlan brief`, trunks from the trunk command. */
export function parseCiscoStyleVlans(brief: string, trunk: string): VlanReading {
  const { vlans, members } = parseShowVlanBrief(brief);
  const trunks = parseShowInterfacesTrunk(trunk);
  const isTrunk = new Set(trunks.map((item) => item.interface.toLowerCase()));
  const ports: PortVlans[] = [...trunks];
  for (const [port, ids] of members) {
    if (isTrunk.has(port.toLowerCase())) continue;
    ports.push(
      ids.length === 1
        ? { interface: port, mode: "access", accessVlan: ids[0]!, nativeVlan: null, trunkVlans: null }
        : { interface: port, mode: "trunk", accessVlan: null, nativeVlan: null, trunkVlans: [...new Set(ids)].sort((a, b) => a - b) },
    );
  }
  return { vlans, ports };
}

/**
 * Juniper Junos `show vlans extensive`, both the ELS form ("VLAN Name: X",
 * "Tag: 10") and the older one ("VLAN: X, ...", "802.1Q Tag: 10"). Each
 * member line says tagged or untagged and access or trunk:
 * `ge-0/0/1.0*,untagged,access`. Unit 0 is the port itself.
 */
export function parseJunosVlans(text: string): VlanReading {
  const vlans: VlanSnapshot[] = [];
  const ports = new Map<string, PortVlans>();
  let name = "";
  let tag: number | null = null;
  for (const line of lines(text)) {
    const heading = /^\s*VLAN Name:\s*(\S+)/.exec(line) ?? /^VLAN:\s*([^,\s]+)/.exec(line);
    if (heading) {
      name = heading[1]!;
      tag = null;
      const inline = /\bTag:\s*(\d+)/.exec(line);
      if (inline) tag = Number(inline[1]);
      continue;
    }
    const tagLine = /^\s*(?:802\.1Q\s+)?Tag:\s*(\d+)/i.exec(line);
    if (tagLine) {
      tag = Number(tagLine[1]);
      if (name) vlans.push({ id: tag, name });
      continue;
    }
    const member = /^\s*([a-z][\w\-/:]*(?:\.\d+)?)\*?\s*,\s*(tagged|untagged)\s*,\s*(access|trunk)\b/i.exec(line);
    if (!member || tag === null) continue;
    const port = member[1]!.replace(/\.0$/, "");
    const tagged = member[2]!.toLowerCase() === "tagged";
    if (member[3]!.toLowerCase() === "access") {
      ports.set(port, { interface: port, mode: "access", accessVlan: tag, nativeVlan: null, trunkVlans: null });
      continue;
    }
    const found = ports.get(port) ?? { interface: port, mode: "trunk", accessVlan: null, nativeVlan: null, trunkVlans: [] };
    found.trunkVlans = [...(found.trunkVlans ?? []), tag].sort((a, b) => a - b);
    if (!tagged) found.nativeVlan = tag;
    ports.set(port, found);
  }
  return { vlans: mergeVlans(vlans), ports: [...ports.values()] };
}

/**
 * Huawei VRP `display vlan`: the first table lists each VLAN's ports after
 * UT: (untagged) and TG: (tagged), as GE0/0/1(U); the second gives each
 * VLAN's description, its name. A port tagged in any VLAN is a trunk whose
 * untagged VLAN is native; a port untagged in one VLAN only is an access port.
 */
export function parseDisplayVlan(text: string): VlanReading {
  const names = new Map<number, string>();
  const untagged = new Map<string, number[]>();
  const tagged = new Map<string, number[]>();
  let table: "ports" | "names" | null = null;
  let description = -1;
  let current: number | null = null;
  let mode: "UT" | "TG" | null = null;
  const add = (map: Map<string, number[]>, port: string, id: number) => map.set(port, [...(map.get(port) ?? []), id]);
  for (const line of lines(text)) {
    if (/^VID\s/.test(line)) {
      if (/\bPorts\b/.test(line)) table = "ports";
      else if (/\bDescription\b/.test(line)) {
        table = "names";
        description = line.search(/Description/);
      } else table = null;
      current = null;
      continue;
    }
    if (!table || !line.trim() || DASHES.test(line)) continue;
    const row = /^(\d{1,4})\s+\S+\s*(.*)$/.exec(line);
    if (table === "names") {
      if (row) names.set(Number(row[1]), description >= 0 ? line.slice(description).trim() : "");
      continue;
    }
    let rest: string;
    if (row) {
      current = Number(row[1]);
      names.set(current, names.get(current) ?? "");
      mode = null;
      rest = row[2]!;
    } else if (/^\s/.test(line) && current !== null) rest = line;
    else {
      current = null;
      continue;
    }
    for (let token of rest.trim().split(/\s+/)) {
      const prefix = /^(UT|TG|MP|ST):/.exec(token);
      if (prefix) {
        mode = prefix[1] === "UT" || prefix[1] === "TG" ? prefix[1] : null;
        token = token.slice(prefix[0].length);
      }
      const port = token.replace(/\([A-Z]\)$/, "");
      if (!mode || !PORT.test(port)) continue;
      add(mode === "UT" ? untagged : tagged, port, current!);
    }
  }
  const ports: PortVlans[] = [];
  for (const port of new Set([...untagged.keys(), ...tagged.keys()])) {
    const plain = untagged.get(port) ?? [];
    const tags = tagged.get(port) ?? [];
    if (tags.length === 0 && plain.length === 1) {
      ports.push({ interface: port, mode: "access", accessVlan: plain[0]!, nativeVlan: null, trunkVlans: null });
      continue;
    }
    ports.push({
      interface: port,
      mode: "trunk",
      accessVlan: null,
      nativeVlan: plain.length === 1 ? plain[0]! : null,
      trunkVlans: [...new Set([...plain, ...tags])].sort((a, b) => a - b),
    });
  }
  return { vlans: mergeVlans([...names].map(([id, name]) => ({ id, name }))), ports };
}
