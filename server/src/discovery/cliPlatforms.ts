import { isIP } from "node:net";
import { addAddress, asNumber, blankInterface, lines, ospfStateWord, uniqueMembers, vrfMembers, type BundleMember, type VrfMember } from "./cli.js";
import { vrfName, type InterfaceSnapshot, type NeighborSnapshot, type RoutingPeerSnapshot } from "./collect.js";
import { canonicalIp, normalizeMac } from "./ip.js";
import { isVlanId, mergeVlans, parseVlanList, type PortVlans, type VlanReading } from "./vlans.js";

/**
 * Parsers for the firewall and router platforms whose CLI is not Cisco-like:
 * Fortinet FortiOS, Palo Alto Networks PAN-OS, and MikroTik RouterOS. Like the
 * others, each keeps what it recognizes, ignores the rest, and never throws.
 * Written for FortiOS 7.0 to 7.4, PAN-OS 10.x and 11.x (legacy routing
 * engine), and RouterOS 7.
 */

/** A dotted mask's prefix length, or null if the mask is not contiguous. */
function maskPrefix(mask: string): number | null {
  if (isIP(mask) !== 4) return null;
  const bits = mask
    .split(".")
    .map((part) => Number(part).toString(2).padStart(8, "0"))
    .join("");
  if (!/^1*0*$/.test(bits)) return null;
  const zero = bits.indexOf("0");
  return zero === -1 ? 32 : zero;
}

function speedMbps(text: string): number | null {
  const match = /^(\d+(?:\.\d+)?)\s*([MG])?/i.exec(text.trim());
  if (!match) return null;
  const value = Number(match[1]);
  return match[2]?.toUpperCase() === "G" ? value * 1000 : value;
}

// --- FortiOS -----------------------------------------------------------------

/**
 * FortiOS `get system interface physical`: a "==[port1]" line per port, then
 * indented "mode:", "ip: <address> <mask>", "ipv6: <address>/<prefix>",
 * "status:", and "speed:" lines. A group line such as "== [onboard]" has no
 * fields of its own and is not a port. Only physical ports are listed.
 */
export function parseFortiInterfaces(text: string): InterfaceSnapshot[] {
  const out: InterfaceSnapshot[] = [];
  let current: InterfaceSnapshot | null = null;
  let fields = 0;
  const finish = () => {
    if (current && fields > 0) {
      current.ifIndex = out.length + 1;
      out.push(current);
    }
    current = null;
    fields = 0;
  };
  for (const line of lines(text)) {
    const head = /^\s*==\s*\[([^\]]+)\]\s*$/.exec(line);
    if (head) {
      finish();
      current = blankInterface(0, head[1]!.trim());
      continue;
    }
    const pair = /^\s*([\w-]+):\s*(.*?)\s*$/.exec(line);
    if (!current || !pair) continue;
    fields += 1;
    const key = pair[1]!.toLowerCase();
    const value = pair[2]!;
    if (key === "ip") {
      const [address, mask] = value.split(/\s+/);
      const prefix = maskPrefix(mask ?? "");
      if (address && address !== "0.0.0.0" && prefix !== null) addAddress(current, `${address}/${prefix}`);
    } else if (key === "ipv6") {
      if (!value.startsWith("::/")) addAddress(current, value);
    } else if (key === "status") {
      current.operStatus = /^up/i.test(value) ? "up" : "down";
    } else if (key === "speed") {
      current.speedMbps = /^\d/.test(value) ? speedMbps(value) : null;
    }
  }
  finish();
  return out;
}

/** One interface of FortiOS `show system interface`: the settings NerdPoll reads, and no other. */
export type FortiInterface = { name: string; type: string; ip: string; ip6: string; alias: string; down: boolean; vlanId: number | null; vrf: number; members: string[] };

/** The words of a setting, in or out of quotes: `"port3" "port4"`. */
const words = (value: string): string[] => [...value.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map((match) => match[1] ?? match[2]!);

/**
 * FortiOS `show system interface`: an `edit "name"` block for each interface
 * with its settings, which end with `next`. A nested block, such as `config
 * ipv6`, has settings of its own. Only the settings below are taken: the
 * output can hold a PPPoE password, which is never kept.
 */
export function fortiInterfaces(text: string): FortiInterface[] {
  const out: FortiInterface[] = [];
  let current: FortiInterface | null = null;
  const nested: string[] = [];
  for (const line of lines(text)) {
    const clean = line.trim();
    if (/^config\s/.test(clean)) {
      if (current) nested.push(clean.slice(7).trim());
      continue;
    }
    if (clean === "end") {
      nested.pop();
      continue;
    }
    if (nested.length === 0 && clean === "next") {
      current = null;
      continue;
    }
    const edit = nested.length === 0 ? /^edit\s+(.+)$/.exec(clean) : null;
    if (edit) {
      current = { name: words(edit[1]!)[0] ?? "", type: "", ip: "", ip6: "", alias: "", down: false, vlanId: null, vrf: 0, members: [] };
      if (current.name) out.push(current);
      continue;
    }
    const setting = /^set\s+(\S+)\s+(.+)$/.exec(clean);
    if (!current || !setting) continue;
    const [key, value] = [setting[1]!, words(setting[2]!)];
    if (nested.length > 0) {
      if (nested.length === 1 && nested[0] === "ipv6" && key === "ip6-address") current.ip6 = value[0] ?? "";
      continue;
    }
    if (key === "type") current.type = value[0] ?? "";
    else if (key === "ip") {
      const prefix = maskPrefix(value[1] ?? "");
      if (value[0] && value[0] !== "0.0.0.0" && prefix !== null) current.ip = `${value[0]}/${prefix}`;
    } else if (key === "alias") current.alias = value[0] ?? "";
    else if (key === "status") current.down = value[0] === "down";
    else if (key === "vlanid") current.vlanId = Number(value[0]);
    else if (key === "vrf") current.vrf = Number(value[0]) || 0;
    else if (key === "member") current.members = value;
  }
  return out;
}

/** Every interface FortiOS has settings for: VLAN interfaces, aggregates, loopbacks, and tunnels beside the physical ports. */
export function parseFortiSettings(text: string): InterfaceSnapshot[] {
  return fortiInterfaces(text).map((entry, index) => {
    const item = blankInterface(index + 1, entry.name);
    item.alias = entry.alias.slice(0, 200);
    item.adminStatus = entry.down ? "down" : "up";
    if (entry.ip) addAddress(item, entry.ip);
    if (entry.ip6 && !entry.ip6.startsWith("::/")) addAddress(item, entry.ip6);
    return item;
  });
}

/** FortiOS aggregates (type aggregate). A redundant interface is no port-channel: one of its ports works at a time. */
export function parseFortiAggregates(text: string): BundleMember[] {
  return uniqueMembers(fortiInterfaces(text).flatMap((entry) => (entry.type === "aggregate" ? entry.members.map((member) => ({ bundle: entry.name, member })) : [])));
}

/** FortiOS VRFs, which have a number and no name. 0 is the default table. */
export function parseFortiVrfs(text: string): VrfMember[] {
  return vrfMembers(fortiInterfaces(text).flatMap((entry) => (entry.vrf > 0 ? [{ vrf: String(entry.vrf), interface: entry.name }] : [])));
}

/** FortiOS VLANs, one for each VLAN interface, by its name. Its ports are routed, so none is an access port or a trunk. */
export function parseFortiVlans(text: string): VlanReading {
  return { vlans: mergeVlans(fortiInterfaces(text).flatMap((entry) => (isVlanId(entry.vlanId) ? [{ id: entry.vlanId, name: entry.name }] : []))), ports: [] };
}

// --- PAN-OS -------------------------------------------------------------------

type PanosTable = { hardware: string[]; aggregates: string[]; logical: string[] };

/**
 * Split PAN-OS `show interface all` into its three parts: the hardware table
 * (name, id, speed/duplex/state, MAC), the aggregation groups, and the
 * logical table (name, id, vsys, zone, forwarding, tag, address).
 */
function panosSections(text: string): PanosTable {
  const sections: PanosTable = { hardware: [], aggregates: [], logical: [] };
  let part: keyof PanosTable | null = null;
  for (const line of lines(text)) {
    if (/^total configured hardware interfaces/i.test(line)) part = "hardware";
    else if (/^aggregation groups/i.test(line)) part = "aggregates";
    else if (/^total configured logical interfaces/i.test(line)) part = "logical";
    else if (part && line.trim() && !/^-{3,}|^name\s+id\s/i.test(line.trim())) sections[part].push(line);
  }
  return sections;
}

/**
 * PAN-OS `show interface all`: every hardware port with its state, speed, and
 * MAC address, and every logical interface (subinterfaces, loopbacks, tunnels)
 * with its addresses. A line holding only an address continues the row above.
 */
export function parsePanosInterfaces(text: string): InterfaceSnapshot[] {
  const { hardware, logical } = panosSections(text);
  const byName = new Map<string, InterfaceSnapshot>();
  const ensure = (name: string) => {
    let item = byName.get(name);
    if (!item) {
      item = blankInterface(byName.size + 1, name);
      byName.set(name, item);
    }
    return item;
  };
  for (const line of hardware) {
    const tokens = line.trim().split(/\s+/);
    if (tokens.length < 3 || !/^\d+$/.test(tokens[1]!)) continue;
    const item = ensure(tokens[0]!);
    // "1000/full/up/auto", or "[n/a]/[n/a]/up/[n/a]" for an aggregate: the brackets hold a slash of their own.
    const [speed, , state] = tokens[2]!.replace(/\[n\/a\]/gi, "n-a").split("/");
    item.speedMbps = speed && /^\d+$/.test(speed) ? Number(speed) : null;
    if (state) {
      item.operStatus = /^up/i.test(state) ? "up" : "down";
      item.adminStatus = "up";
    }
    const mac = tokens.find((token) => normalizeMac(token));
    if (mac) item.mac = normalizeMac(mac);
  }
  let last: InterfaceSnapshot | null = null;
  for (const line of logical) {
    const tokens = line.trim().split(/\s+/);
    if (tokens.length === 1 && last) {
      addAddress(last, tokens[0]!);
      continue;
    }
    if (tokens.length < 3 || !/^\d+$/.test(tokens[1]!)) continue;
    last = ensure(tokens[0]!);
    const address = tokens.at(-1)!;
    if (address.includes("/")) addAddress(last, address);
  }
  return [...byName.values()];
}

/** PAN-OS aggregate Ethernet groups from `show interface all`: "ae1 members:" and the ports on the line below. */
export function parsePanosAggregates(text: string): BundleMember[] {
  const out: BundleMember[] = [];
  let bundle = "";
  for (const line of panosSections(text).aggregates) {
    const head = /^(\S+) members:/i.exec(line.trim());
    if (head) bundle = head[1]!;
    else if (bundle) for (const member of line.trim().split(/\s+/)) if (member) out.push({ bundle, member });
  }
  return uniqueMembers(out);
}

/**
 * PAN-OS virtual routers from `show interface all`: the logical table's
 * forwarding column says "vr:<name>" for a routed interface. A virtual router
 * is NerdPoll's VRF; the one named "default" is the default table.
 */
export function parsePanosVirtualRouters(text: string): VrfMember[] {
  const out: VrfMember[] = [];
  for (const line of panosSections(text).logical) {
    const tokens = line.trim().split(/\s+/);
    const forwarding = tokens.find((token) => /^vr:/i.test(token));
    if (tokens.length >= 3 && /^\d+$/.test(tokens[1]!) && forwarding) out.push({ vrf: vrfName(forwarding.slice(3)), interface: tokens[0]! });
  }
  return vrfMembers(out.filter((entry) => entry.vrf));
}

/**
 * PAN-OS `show lldp neighbors all`: per local port, "Local interface:", then
 * the neighbor's "Chassis ID:", "Port ID:", "Port description:", "System
 * name:", "System description:" (which can run over several lines),
 * "Enabled:" capabilities, and "Management address:".
 */
export function parsePanosLldp(text: string): NeighborSnapshot[] {
  const out: NeighborSnapshot[] = [];
  for (const block of text.replace(/\r/g, "").split(/^Local information:\s*$/m)) {
    const get = (name: string) => new RegExp(`^${name}:[ \\t]*(.*)$`, "im").exec(block)?.[1]?.trim().replace(/,$/, "") ?? "";
    const chassis = get("Chassis ID");
    const remoteName = get("System name");
    if (!chassis && !remoteName) continue;
    const portId = get("Port ID");
    const portDescription = get("Port description");
    const managementAddresses = [...block.matchAll(/^Management address:\s*(\S+)/gim)].map((match) => match[1]!);
    const v4 = managementAddresses.find((address) => isIP(address) === 4);
    const v6 = managementAddresses.find((address) => isIP(address) === 6);
    out.push({
      protocol: "lldp",
      source: "ssh",
      localInterface: get("Local interface"),
      remoteName,
      remoteInterface: normalizeMac(portId) && portDescription ? portDescription : portId || portDescription,
      remotePlatform: get("System description").slice(0, 200),
      remoteIp: v4 ?? (v6 ? canonicalIp(v6) : ""),
      remoteChassisId: normalizeMac(chassis) || chassis,
      remoteCapabilities: get("Enabled"),
    });
  }
  return out;
}

/**
 * PAN-OS `show routing protocol bgp summary` (legacy routing engine): for each
 * virtual router, "router id:", "virtual router:", "Local AS:", then one line
 * per peer: "peer <name>: AS <n>, <state>, IP <address>".
 */
export function parsePanosBgpSummary(text: string): RoutingPeerSnapshot[] {
  const out: RoutingPeerSnapshot[] = [];
  let localId = "";
  let vrf = "";
  for (const line of lines(text)) {
    if (/^\s*={3,}/.test(line)) {
      localId = "";
      vrf = "";
      continue;
    }
    const id = /^\s*router id:\s*(\d+\.\d+\.\d+\.\d+)/i.exec(line);
    if (id) localId = id[1]!;
    const router = /^\s*virtual router:\s*(\S+)/i.exec(line);
    if (router) vrf = vrfName(router[1]!);
    const peer = /^\s*peer .+?: AS (\S+?), ([^,]+), IP (\S+)/i.exec(line);
    if (!peer) continue;
    const as = asNumber(peer[1]!);
    // An IPv4 address may carry its port ("192.0.2.1:179"); an IPv6 one is kept whole.
    const address = isIP(peer[3]!) ? peer[3]! : peer[3]!.replace(/:\d+$/, "");
    if (as === null || isIP(address) === 0) continue;
    const state = peer[2]!.trim();
    out.push({ protocol: "bgp", source: "ssh", localInterface: "", localAddress: "", remoteAddress: canonicalIp(address), remoteId: "", localId, remoteAs: as, state, up: /^Established$/i.test(state), vrf });
  }
  return out;
}

/** PAN-OS's interface type and state words, as OSPF-MIB spells the states. */
const OSPF_WORDS: Record<string, string> = { down: "Down", attempt: "Attempt", init: "Init", "2way": "2-Way", "2-way": "2-Way", "two-way": "2-Way", exstart: "ExStart", exchange: "Exchange", loading: "Loading", full: "Full" };

/**
 * PAN-OS `show routing protocol ospf neighbor` (legacy routing engine, #336):
 * after a legend, one block of "name: value" lines for each neighbor, under a
 * row of equals signs.
 */
export function parsePanosOspf(text: string): RoutingPeerSnapshot[] {
  return text.replace(/\r/g, "").split(/^\s*={3,}.*$/m).flatMap((block) => {
    const get = (name: string) => new RegExp(`^\\s*${name}:[ \\t]*(\\S+)`, "im").exec(block)?.[1] ?? "";
    const remoteAddress = get("neighbor address");
    if (isIP(remoteAddress) === 0) return [];
    const local = get("local address binding");
    const id = get("neighbor router ID");
    const word = get("status").toLowerCase();
    const state = OSPF_WORDS[word] ?? word;
    return [
      {
        protocol: "ospf" as const,
        source: "ssh" as const,
        localInterface: "",
        localAddress: isIP(local) && local !== "0.0.0.0" ? canonicalIp(local) : "",
        remoteAddress: canonicalIp(remoteAddress),
        remoteId: isIP(id) === 4 ? id : "",
        localId: "",
        remoteAs: null,
        state,
        up: state === "Full" || state === "2-Way",
        vrf: vrfName(get("virtual router")),
      },
    ];
  });
}

/**
 * FortiOS's LLDP neighbors (#336): `diagnose lldprx neighbor details`, or from
 * 7.6.3 `diagnose lldp rx neighbor details`. One "<number> <field>: <value>"
 * line for each field, with or without "lldprx.neighbor." in front; a system
 * description can go on over the next lines.
 */
export function parseFortiLldp(text: string): NeighborSnapshot[] {
  const found = new Map<string, Map<string, string>>();
  let last: { fields: Map<string, string>; name: string } | null = null;
  for (const line of lines(text)) {
    const row = /^\s*(?:lldp(?:rx|\.rx)\.neighbor\.)?(\d+)[. ]([a-z][a-z0-9._-]*):[ \t]*(.*)$/i.exec(line);
    if (row) {
      const fields = found.get(row[1]!) ?? new Map<string, string>();
      found.set(row[1]!, fields);
      const name = row[2]!.toLowerCase();
      if (!fields.has(name)) fields.set(name, row[3]!.trim());
      last = { fields, name };
    } else if (last?.name === "system.desc.data" && line.trim()) last.fields.set(last.name, `${last.fields.get(last.name)} ${line.trim()}`.trim());
  }
  return [...found.values()].flatMap((fields) => {
    const get = (name: string) => fields.get(name) ?? "";
    const chassis = get("chassis.data");
    const remoteName = get("system.name.data");
    const localInterface = get("port.txt");
    if (!localInterface || (!chassis && !remoteName)) return [];
    const portId = get("port.id.data");
    const portDescription = get("port.desc.data");
    const addresses = [...fields].filter(([name]) => /^address\.\d+\.addr$/.test(name)).map(([, value]) => value);
    const v4 = addresses.find((address) => isIP(address) === 4);
    const v6 = addresses.find((address) => isIP(address) === 6);
    return [
      {
        protocol: "lldp" as const,
        source: "ssh" as const,
        localInterface,
        remoteName,
        remoteInterface: normalizeMac(portId) && portDescription ? portDescription : portId || portDescription,
        remotePlatform: get("system.desc.data").slice(0, 200),
        remoteIp: v4 ?? (v6 ? canonicalIp(v6) : ""),
        remoteChassisId: normalizeMac(chassis) || chassis,
        remoteCapabilities: get("system.caps.enabled.txt"),
      },
    ];
  });
}

// --- RouterOS -----------------------------------------------------------------

/** One RouterOS item from a print command: its flags and its key=value fields. */
export type RouterOsItem = { flags: string; comment: string; fields: Record<string, string> };

/**
 * Read RouterOS `print terse` and `print detail` output. An item starts with
 * its number and any flags ("0 DC address=…"); indented lines continue it, and
 * a blank line ends it. A key that starts with a dot continues the prefix of
 * the key before it: "remote.address=… .as=65001" is remote.as=65001.
 */
export function routerOsItems(text: string): RouterOsItem[] {
  const out: RouterOsItem[] = [];
  let body: string[] = [];
  let head: { flags: string; comment: string } | null = null;
  const finish = () => {
    if (!head) return;
    const fields: Record<string, string> = {};
    let prefix = "";
    for (const match of body.join(" ").matchAll(/(?:^|\s)(\.?[a-z][\w.-]*)=("(?:[^"\\]|\\.)*"|\S*)/gi)) {
      let key = match[1]!;
      if (key.startsWith(".")) key = `${prefix}${key}`;
      else if (key.includes(".")) prefix = key.slice(0, key.indexOf("."));
      fields[key] = match[2]!.replace(/^"|"$/g, "").replace(/\\"/g, '"');
    }
    out.push({ ...head, fields });
    head = null;
    body = [];
  };
  for (const line of lines(text)) {
    const start = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (start && !/^\s*\d+\.\d/.test(line)) {
      finish();
      const rest = start[2]!;
      const comment = /;;;\s*(.*)$/.exec(rest)?.[1]?.trim() ?? "";
      const flags = /^([A-Z*]+)\s/.exec(`${rest} `)?.[1] ?? "";
      head = { flags, comment };
      body = [rest.replace(/;;;.*$/, "")];
      continue;
    }
    if (!line.trim()) {
      finish();
      continue;
    }
    if (head && /^\s/.test(line)) body.push(line.trim());
  }
  finish();
  return out;
}

/**
 * RouterOS `/ip address print terse`: one item per address with address=,
 * network=, and interface=. A disabled (X) or invalid (I) address is skipped.
 * Only interfaces with an address are listed.
 */
export function parseRouterOsAddresses(text: string): InterfaceSnapshot[] {
  const byName = new Map<string, InterfaceSnapshot>();
  for (const item of routerOsItems(text)) {
    const address = item.fields["address"];
    const name = item.fields["interface"];
    if (!address || !name || /[XI]/.test(item.flags)) continue;
    let iface = byName.get(name);
    if (!iface) {
      iface = blankInterface(byName.size + 1, name);
      if (item.comment) iface.alias = item.comment.slice(0, 200);
      byName.set(name, iface);
    }
    addAddress(iface, address);
  }
  return [...byName.values()];
}

/**
 * RouterOS `/ip neighbor print detail`: neighbors found by MNDP, CDP, and
 * LLDP in one list. interface= is the local port (the first name when it also
 * lists a bridge), identity= the neighbor's name, interface-name= its port.
 * RouterOS 7 names the protocols in discovered-by=; a neighbor only CDP found
 * is stored as CDP, any other as LLDP, the model's kind for a standard
 * neighbor protocol.
 */
export function parseRouterOsNeighbors(text: string): NeighborSnapshot[] {
  const out: NeighborSnapshot[] = [];
  for (const { fields } of routerOsItems(text)) {
    const remoteName = fields["identity"] ?? "";
    const chassis = normalizeMac(fields["mac-address"] ?? "");
    if (!remoteName && !chassis) continue;
    const found = (fields["discovered-by"] ?? "").toLowerCase().split(",");
    const v4 = [fields["address4"], fields["address"]].find((address) => isIP(address ?? "") === 4);
    const v6 = [fields["address6"], fields["address"]].find((address) => isIP(address ?? "") === 6);
    const description = fields["system-description"] ?? "";
    out.push({
      protocol: found.includes("cdp") && !found.includes("lldp") && !found.includes("mndp") ? "cdp" : "lldp",
      source: "ssh",
      localInterface: (fields["interface"] ?? "").split(",")[0]!.trim(),
      remoteName,
      remoteInterface: fields["interface-name"] ?? "",
      remotePlatform: (description || [fields["platform"], fields["board"], fields["version"]].filter(Boolean).join(" ")).slice(0, 200),
      remoteIp: v4 ?? (v6 ? canonicalIp(v6) : ""),
      remoteChassisId: chassis,
      remoteCapabilities: fields["system-caps-enabled"] ?? "",
    });
  }
  return out;
}

/** RouterOS `/routing ospf neighbor print`: router-id=, address=, interface= (when printed), and state=. */
export function parseRouterOsOspf(text: string): RoutingPeerSnapshot[] {
  const out: RoutingPeerSnapshot[] = [];
  for (const { fields } of routerOsItems(text)) {
    const remoteId = fields["router-id"] ?? "";
    const address = fields["address"] ?? "";
    if (isIP(remoteId) !== 4) continue;
    const state = fields["state"] ?? "";
    out.push({
      protocol: "ospf",
      source: "ssh",
      localInterface: fields["interface"] ?? "",
      localAddress: "",
      remoteAddress: isIP(address) ? canonicalIp(address) : "",
      remoteId,
      remoteAs: null,
      state: state ? ospfStateWord(state) : "",
      up: /^(FULL|2WAY|2-WAY)/i.test(state),
    });
  }
  return out;
}

/**
 * RouterOS 7 `/routing bgp session print`: a session per peer that answered,
 * with remote.address, remote.as, remote.id, local.address, and local.id.
 * The E flag marks an established session. A link-local address carries its
 * interface after "%".
 */
export function parseRouterOsBgpSessions(text: string): RoutingPeerSnapshot[] {
  const out: RoutingPeerSnapshot[] = [];
  for (const { flags, fields } of routerOsItems(text)) {
    const [address, scope] = (fields["remote.address"] ?? "").split("%");
    const as = asNumber(fields["remote.as"] ?? "");
    if (!address || isIP(address) === 0 || as === null) continue;
    const local = (fields["local.address"] ?? "").split("%")[0]!;
    const established = flags.includes("E");
    out.push({
      protocol: "bgp",
      source: "ssh",
      localInterface: scope ?? "",
      localAddress: isIP(local) ? canonicalIp(local) : "",
      remoteAddress: canonicalIp(address),
      remoteId: isIP(fields["remote.id"] ?? "") === 4 ? fields["remote.id"]! : "",
      localId: isIP(fields["local.id"] ?? "") === 4 ? fields["local.id"]! : "",
      remoteAs: as,
      state: established ? "Established" : "Not established",
      up: established,
    });
  }
  return out;
}

/** RouterOS 6 `/routing bgp peer print status` (#336), which RouterOS 7 does not have. A peer that never answered has no router ID. */
export function parseRouterOsBgpPeers(text: string): RoutingPeerSnapshot[] {
  return routerOsItems(text).flatMap(({ flags, fields }) => {
    const address = fields["remote-address"] ?? "";
    const as = asNumber(fields["remote-as"] ?? "");
    if (flags.includes("X") || isIP(address) === 0 || as === null) return [];
    const local = fields["local-address"] ?? "";
    const word = fields["state"] ?? (flags.includes("E") ? "established" : "");
    return [
      {
        protocol: "bgp" as const,
        source: "ssh" as const,
        localInterface: "",
        localAddress: isIP(local) ? canonicalIp(local) : "",
        remoteAddress: canonicalIp(address),
        remoteId: isIP(fields["remote-id"] ?? "") === 4 ? fields["remote-id"]! : "",
        localId: "",
        remoteAs: as,
        state: word ? word[0]!.toUpperCase() + word.slice(1) : "Not established",
        up: word === "established",
      },
    ];
  });
}

/** IF-MIB's types for RouterOS's. */
const ROUTEROS_TYPES: Record<string, number> = { ether: 6, bond: 161, bridge: 209, vlan: 135, loopback: 24, wlan: 71, wifi: 71, vrrp: 6 };

/** RouterOS `/interface print terse`: every interface, with an address or without. R is running, X disabled. */
export function parseRouterOsInterfaces(text: string): InterfaceSnapshot[] {
  const out: InterfaceSnapshot[] = [];
  for (const { flags, comment, fields } of routerOsItems(text)) {
    const name = fields["name"];
    if (!name) continue;
    const item = blankInterface(out.length + 1, name);
    item.alias = (fields["comment"] || comment).slice(0, 200);
    item.type = ROUTEROS_TYPES[fields["type"] ?? ""] ?? null;
    item.mtu = Number(fields["actual-mtu"] ?? fields["mtu"]) || null;
    item.mac = normalizeMac(fields["mac-address"] ?? "");
    item.adminStatus = flags.includes("X") ? "down" : "up";
    item.operStatus = flags.includes("R") ? "up" : "down";
    out.push(item);
  }
  return out;
}

const names = (value: string | undefined): string[] => (value ?? "").split(",").map((name) => name.trim()).filter(Boolean);

/** RouterOS `/interface bonding print terse`: a bond and its slaves. */
export function parseRouterOsBonds(text: string): BundleMember[] {
  return uniqueMembers(routerOsItems(text).flatMap(({ flags, fields }) => (fields["name"] && !flags.includes("X") ? names(fields["slaves"]).map((member) => ({ bundle: fields["name"]!, member })) : [])));
}

/** RouterOS 7 `/ip vrf print terse`: each VRF's interfaces. The one named main is the default table, and has the rest. */
export function parseRouterOsVrfs(text: string): VrfMember[] {
  return vrfMembers(
    routerOsItems(text).flatMap(({ flags, fields }) => {
      const vrf = fields["name"] ?? "";
      return vrf && vrf !== "main" && !flags.includes("X") ? names(fields["interfaces"]).map((name) => ({ vrf, interface: name })) : [];
    }),
  );
}

/**
 * RouterOS VLANs: the bridges that filter by VLAN (`/interface bridge print
 * terse`), their VLAN table, each bridge port's PVID, and the VLAN interfaces.
 * On a bridge that does not filter, the table does nothing, so its ports are
 * left out. A port is a trunk when a VLAN is tagged on it.
 */
export function parseRouterOsVlans([bridges = "", table = "", bridgePorts = "", vlanInterfaces = ""]: string[]): VlanReading {
  const filtering = new Set(routerOsItems(bridges).flatMap(({ flags, fields }) => (fields["name"] && !flags.includes("X") && /^(?:yes|true)$/.test(fields["vlan-filtering"] ?? "") ? [fields["name"]] : [])));
  const vlans = new Map<number, string>();
  for (const { flags, fields } of routerOsItems(vlanInterfaces)) {
    const id = Number(fields["vlan-id"]);
    if (isVlanId(id) && !flags.includes("X")) vlans.set(id, fields["name"] ?? "");
  }
  const tagged = new Map<string, Set<number>>();
  for (const { flags, comment, fields } of routerOsItems(table)) {
    const bridge = fields["bridge"] ?? "";
    if (/[XI]/.test(flags) || !filtering.has(bridge)) continue;
    const ids = parseVlanList(fields["vlan-ids"] ?? "") ?? [];
    for (const id of ids) vlans.set(id, (ids.length === 1 ? fields["comment"] || comment : "") || vlans.get(id) || "");
    for (const port of [...names(fields["tagged"]), ...names(fields["current-tagged"])]) {
      if (port === bridge) continue;
      const own = tagged.get(port) ?? new Set();
      for (const id of ids) own.add(id);
      tagged.set(port, own);
    }
  }
  const ports: PortVlans[] = [];
  for (const { flags, fields } of routerOsItems(bridgePorts)) {
    const port = fields["interface"];
    if (!port || flags.includes("X") || !filtering.has(fields["bridge"] ?? "")) continue;
    const pvid = Number(fields["pvid"] ?? 1);
    const carried = [...(tagged.get(port) ?? [])];
    // Untagged frames go into the PVID, unless the port takes none, or sends that VLAN tagged.
    const native = fields["frame-types"] === "admit-only-vlan-tagged" || carried.includes(pvid) || !isVlanId(pvid) ? null : pvid;
    if (carried.length === 0 && native === null) continue;
    ports.push(
      carried.length === 0
        ? { interface: port, mode: "access", accessVlan: native, nativeVlan: null, trunkVlans: null }
        : { interface: port, mode: "trunk", accessVlan: null, nativeVlan: native, trunkVlans: [...carried, ...(native === null ? [] : [native])].sort((a, b) => a - b) },
    );
  }
  return { vlans: mergeVlans([...vlans].map(([id, name]) => ({ id, name }))), ports };
}
