/**
 * Change history (#36): what a network looked like when a scan started and
 * when it ended, and the differences between the two. Worked out from the
 * device store alone, so every collector (SNMP, SSH, AWS, Azure, GCP) gets it
 * without changes of its own. Crypto scans and the checks against NerdGram add
 * kinds of their own (#256, ../changes/crypto.ts and ../consumers/differences.ts). Nothing here holds a credential or a host key.
 */
import { canonicalInterface, type DerivedLink } from "./links.js";

export type ChangeKind =
  | "device_found"
  | "device_moved"
  | "device_removed"
  | "device_status"
  | "device_stale"
  | "device_seen_again"
  | "os_changed"
  | "serial_changed"
  | "host_key_changed"
  | "component_added"
  | "component_removed"
  | "component_replaced"
  | "config_changed"
  | "interface_added"
  | "interface_removed"
  | "interface_status"
  | "interface_addresses"
  | "link_gained"
  | "link_lost"
  | "hybrid_link_gained"
  | "hybrid_link_lost"
  | "peer_up"
  | "peer_down"
  | "redundancy_changed"
  | "spanning_tree_changed"
  | "crypto_endpoint_new"
  | "crypto_endpoint_gone"
  | "crypto_certificate_changed"
  | "cabling_differs"
  | "cabling_cleared"
  | "ipplan_differs"
  | "ipplan_cleared";

export const CHANGE_KINDS: readonly ChangeKind[] = [
  "device_found",
  "device_moved",
  "device_removed",
  "device_status",
  "device_stale",
  "device_seen_again",
  "os_changed",
  "serial_changed",
  "host_key_changed",
  "component_added",
  "component_removed",
  "component_replaced",
  "config_changed",
  "interface_added",
  "interface_removed",
  "interface_status",
  "interface_addresses",
  "link_gained",
  "link_lost",
  "hybrid_link_gained",
  "hybrid_link_lost",
  "peer_up",
  "peer_down",
  "redundancy_changed",
  "spanning_tree_changed",
  "crypto_endpoint_new",
  "crypto_endpoint_gone",
  "crypto_certificate_changed",
  "cabling_differs",
  "cabling_cleared",
  "ipplan_differs",
  "ipplan_cleared",
];

/** One difference. deviceName is the device's name at the time, kept when the device is deleted. */
export type ChangeEvent = {
  kind: ChangeKind;
  deviceId: number | null;
  /** The device at a link's far end, when NerdPoll holds it. */
  otherDeviceId: number | null;
  deviceName: string;
  /** The interface, link, or routing peer the change is about; "" for the device itself. */
  subject: string;
  before: string;
  after: string;
};

/** What found a change (#256): a discovery scan, a crypto scan, or a check against NerdGram's cable maps and IP plans. */
export type ChangeSource = "scan" | "crypto" | "check";

export type DeviceFacts = { name: string; status: string; osVersion: string; serial: string; firstSeenAt: string; stale: boolean; /** It presented another SSH host key than the one stored (#254), and that still holds. */ hostKeyChanged?: boolean };

/** What ageing did after a completed scan (#40): the network's timers and the devices it removed. */
export type Ageing = { staleDays: number; removeDays: number; removed: Set<number> };
export type LinkFacts = { a: number; b: number | null; other: number | null; text: string; hybrid: boolean };

/** A network's state at one moment: its devices, their interfaces and routing peers, and its links. */
export type NetworkState = {
  devices: Map<number, DeviceFacts>;
  /** By device id and interface name. */
  interfaces: Map<string, { deviceId: number; name: string; oper: string; addresses: string }>;
  /** By both ends, in either order. */
  links: Map<string, LinkFacts>;
  /** By device id, protocol, VRF, and the peer's address or router ID. */
  peers: Map<string, { deviceId: number; text: string; up: boolean }>;
  /** Each device's place in its gateway groups and firewall pair (#296), by device id, kind, interface, and group. Absent in a state taken before there was any. */
  redundancy?: Map<string, { deviceId: number; text: string; role: string; state: string; unit: string }>;
  /** Each switch's root bridge and blocked ports (#300), by device id. Absent in a state taken before there was any. */
  spanningTree?: Map<number, { rootMac: string; root: string; blocked: { interface: string; state: string }[] }>;
  /** Each device's hardware (#132), by device id and componentKeys. Absent in a state taken before there was any. */
  components?: Map<string, { deviceId: number; label: string; model: string; serial: string; chassis: boolean }>;
  /** Each device's newest configuration backup (#134), by device id. Absent in a state taken before there was any. */
  configs?: Map<number, { backupId: number; added: number | null; removed: number | null }>;
};

/** The most events one scan records; the log counts the rest. */
export const CHANGES_PER_SCAN = 10000;
/** The longest before or after value stored. */
export const CHANGE_VALUE_MAX = 200;

const STATUS_TEXT: Record<string, string> = { up: "up", reachable: "no management access", unreachable: "unreachable" };
export const statusText = (status: string) => STATUS_TEXT[status] ?? status;

/** A link's key: its two ends, sorted, so a link reported from either side is one link. */
export function linkKey(link: DerivedLink): string {
  const far = link.b.deviceId !== null ? String(link.b.deviceId) : `x:${link.b.external?.key ?? ""}`;
  return [`${link.a.deviceId}|${canonicalInterface(link.a.interface)}`, `${far}|${canonicalInterface(link.b.interface)}`].sort().join("~");
}

/** How a link reads in a change: `Gi1/0/2 to sw9.example.com Gi0/1 (LLDP)`. */
export function linkText(link: DerivedLink, names: Map<number, string>): string {
  const far = link.b.deviceId !== null ? (names.get(link.b.deviceId) ?? `device ${link.b.deviceId}`) : (link.b.external?.label ?? "");
  const remote = [far, link.b.interface].filter(Boolean).join(" ");
  // A neighbor link has no label of its own: name the protocol that found it.
  const tag = link.label || (link.kind === "lldp" || link.kind === "cdp" ? link.kind.toUpperCase() : "");
  return `${link.a.interface || "(no interface)"} to ${remote}${tag ? ` (${tag})` : ""}`;
}

const days = (n: number) => (n === 1 ? "day" : `${n} days`);

/** A name or value as a change stores it. */
export const clipChange = (text: string) => (text.length > CHANGE_VALUE_MAX ? `${text.slice(0, CHANGE_VALUE_MAX - 1)}…` : text);

/**
 * The differences between two states of one network. A device seen for the
 * first time gets one device_found (or device_moved, when it was in another
 * network) and no events for its interfaces, links, or peers: they are its
 * baseline. A link is compared only when the devices at both its polled ends
 * were in the network before. `since` is when the scan started; `exists` says
 * whether a device that left the network is still held (it moved elsewhere).
 * `ageing` names the devices that ageing removed and the timers, for the
 * events' wording.
 */
export function diffStates(
  before: NetworkState,
  after: NetworkState,
  since: string,
  exists: (id: number) => boolean,
  ageing: Ageing = { staleDays: 0, removeDays: 0, removed: new Set() },
): ChangeEvent[] {
  const events: ChangeEvent[] = [];
  const nameOf = (id: number) => after.devices.get(id)?.name ?? before.devices.get(id)?.name ?? `device ${id}`;
  const push = (kind: ChangeKind, deviceId: number | null, subject: string, beforeValue: string, afterValue: string, otherDeviceId: number | null = null) =>
    events.push({
      kind,
      deviceId,
      otherDeviceId,
      deviceName: clipChange(deviceId === null ? "" : nameOf(deviceId)),
      subject: clipChange(subject),
      before: clipChange(beforeValue),
      after: clipChange(afterValue),
    });

  const known = (id: number) => before.devices.has(id) && after.devices.has(id);
  for (const [id, now] of after.devices) {
    const was = before.devices.get(id);
    if (!was) {
      push(now.firstSeenAt >= since ? "device_found" : "device_moved", id, "", "", statusText(now.status));
      continue;
    }
    if (was.status !== now.status) push("device_status", id, "", statusText(was.status), statusText(now.status));
    if (!was.stale && now.stale) push("device_stale", id, "", "", ageing.staleDays > 0 ? `not seen in the last ${days(ageing.staleDays)}` : "");
    if (was.stale && !now.stale) push("device_seen_again", id, "", "stale", statusText(now.status));
    if (now.osVersion && was.osVersion !== now.osVersion) push("os_changed", id, "", was.osVersion, now.osVersion);
    if (was.serial && now.serial && was.serial !== now.serial) push("serial_changed", id, "", was.serial, now.serial);
    // Once, while it lasts: until the stored key is forgotten, or the device presents it again. Neither key is named.
    if (now.hostKeyChanged && !was.hostKeyChanged) push("host_key_changed", id, "", "", "");
  }
  for (const [id, was] of before.devices) {
    if (!after.devices.has(id) && !exists(id)) {
      const aged = ageing.removed.has(id) ? `not seen in the last ${days(ageing.removeDays)}` : "";
      events.push({ kind: "device_removed", deviceId: null, otherDeviceId: null, deviceName: clipChange(was.name), subject: "", before: statusText(was.status), after: aged });
    }
  }

  // Hardware (#132): only for a device that had an inventory before, so its first one is its baseline. The chassis
  // that carries the device's own serial number is serial_changed already.
  const hadHardware = new Set([...(before.components?.values() ?? [])].map((item) => item.deviceId));
  const deviceSerial = (id: number) => [before.devices.get(id)?.serial ?? "", after.devices.get(id)?.serial ?? ""];
  const ownChassis = (item: { deviceId: number; serial: string; chassis: boolean }) => item.chassis && deviceSerial(item.deviceId).includes(item.serial);
  const hardware = (item: { model: string; serial: string }) => [item.model, item.serial ? `serial ${item.serial}` : ""].filter(Boolean).join(", ");
  for (const [key, now] of after.components ?? new Map()) {
    if (!known(now.deviceId) || !hadHardware.has(now.deviceId)) continue;
    const was = before.components?.get(key);
    if (!was) push("component_added", now.deviceId, now.label, "", hardware(now));
    else if (was.serial && now.serial && was.serial !== now.serial && !ownChassis(was) && !ownChassis(now)) push("component_replaced", now.deviceId, now.label, hardware(was), hardware(now));
  }
  // A device whose poll listed no hardware keeps what is stored, so a component gone is one the device no longer lists.
  const hasHardware = new Set([...(after.components?.values() ?? [])].map((item) => item.deviceId));
  for (const [key, was] of before.components ?? new Map()) {
    if (known(was.deviceId) && hasHardware.has(was.deviceId) && !after.components?.has(key)) {
      push("component_removed", was.deviceId, was.label, hardware(was), "");
    }
  }

  // Configuration backups (#134): a device's first backup is its baseline. A newer backup means its masked
  // configuration changed; the event names the two backups, never a line of either.
  for (const [deviceId, now] of after.configs ?? new Map()) {
    const was = before.configs?.get(deviceId);
    if (!known(deviceId) || !was || was.backupId === now.backupId) continue;
    const lines = now.added === null || now.removed === null ? "too different to count lines" : `+${now.added} −${now.removed} lines`;
    push("config_changed", deviceId, "configuration", `backup ${was.backupId}`, `backup ${now.backupId} (${lines})`);
  }

  for (const [key, now] of after.interfaces) {
    if (!known(now.deviceId)) continue;
    const was = before.interfaces.get(key);
    if (!was) {
      push("interface_added", now.deviceId, now.name, "", now.addresses);
      continue;
    }
    if (was.oper && now.oper && was.oper !== now.oper) push("interface_status", now.deviceId, now.name, was.oper, now.oper);
    if (was.addresses !== now.addresses) push("interface_addresses", now.deviceId, now.name, was.addresses || "none", now.addresses || "none");
  }
  for (const [key, was] of before.interfaces) {
    if (known(was.deviceId) && !after.interfaces.has(key)) push("interface_removed", was.deviceId, was.name, was.addresses, "");
  }

  const comparable = (link: LinkFacts) => known(link.a) && (link.b === null || known(link.b));
  for (const [key, now] of after.links) {
    if (before.links.has(key) || !comparable(now)) continue;
    push(now.hybrid ? "hybrid_link_gained" : "link_gained", now.a, now.text, "", "up", now.other);
  }
  for (const [key, was] of before.links) {
    if (after.links.has(key) || !comparable(was)) continue;
    push(was.hybrid ? "hybrid_link_lost" : "link_lost", was.a, was.text, "up", "", was.other);
  }

  for (const [key, now] of after.peers) {
    if (!known(now.deviceId)) continue;
    const was = before.peers.get(key);
    if (now.up && !was?.up) push("peer_up", now.deviceId, now.text, was ? "down" : "", "up");
    if (!now.up && was?.up) push("peer_down", now.deviceId, now.text, "up", "down");
  }
  for (const [key, was] of before.peers) {
    if (known(was.deviceId) && was.up && !after.peers.has(key)) push("peer_down", was.deviceId, was.text, "up", "gone");
  }

  // A failover (#296): a device that carried the traffic no longer does, or the other way round. A firewall pair whose
  // units swap their addresses answers at the same address in the same role, as the other unit. A member that waits in
  // neither role, such as a third HSRP router, changes nothing by passing from one waiting state to another.
  for (const [key, now] of after.redundancy ?? new Map()) {
    const was = before.redundancy?.get(key);
    if (!was || !known(now.deviceId)) continue;
    const swapped = was.unit !== "" && now.unit !== "" && was.unit !== now.unit;
    if (was.role === now.role && !swapped) continue;
    const words = (item: { state: string; unit: string }) => `${item.state}${swapped ? ` (${item.unit} unit)` : ""}`;
    push("redundancy_changed", now.deviceId, now.text, words(was), words(now));
  }

  // Spanning tree (#300): another root, or a port that starts or stops blocking. A port that went down stops too, but
  // that is the port's own change.
  for (const [deviceId, now] of after.spanningTree ?? new Map()) {
    const was = before.spanningTree?.get(deviceId);
    if (!was || !known(deviceId)) continue;
    if (was.rootMac !== now.rootMac) push("spanning_tree_changed", deviceId, "", was.root, now.root);
    const stateIn = (tree: typeof was, name: string) => tree.blocked.find((port) => port.interface === name)?.state;
    for (const name of new Set([...was.blocked, ...now.blocked].map((port) => port.interface))) {
      const up = (state: NetworkState) => state.interfaces.get(`${deviceId}|${name}`)?.oper === "up";
      const [then, since] = [stateIn(was, name) ?? (up(before) ? "forwarding" : ""), stateIn(now, name) ?? (up(after) ? "forwarding" : "")];
      if (then !== since && since) push("spanning_tree_changed", deviceId, name, then || "down", since);
    }
  }
  return events;
}

const NOUNS: Record<ChangeKind, [string, string]> = {
  device_found: ["device found", "devices found"],
  device_moved: ["device moved here from another network", "devices moved here from another network"],
  device_removed: ["device removed", "devices removed"],
  device_status: ["status change", "status changes"],
  device_stale: ["device went stale", "devices went stale"],
  device_seen_again: ["stale device seen again", "stale devices seen again"],
  os_changed: ["OS version changed", "OS versions changed"],
  serial_changed: ["serial number changed", "serial numbers changed"],
  host_key_changed: ["SSH host key changed", "SSH host keys changed"],
  component_added: ["component added", "components added"],
  component_removed: ["component removed", "components removed"],
  component_replaced: ["component replaced", "components replaced"],
  config_changed: ["configuration changed", "configurations changed"],
  interface_added: ["interface added", "interfaces added"],
  interface_removed: ["interface removed", "interfaces removed"],
  interface_status: ["interface status change", "interface status changes"],
  interface_addresses: ["interface address change", "interface address changes"],
  link_gained: ["link gained", "links gained"],
  link_lost: ["link lost", "links lost"],
  hybrid_link_gained: ["hybrid link gained", "hybrid links gained"],
  hybrid_link_lost: ["hybrid link lost", "hybrid links lost"],
  peer_up: ["routing peer up", "routing peers up"],
  peer_down: ["routing peer down", "routing peers down"],
  redundancy_changed: ["redundancy role changed", "redundancy roles changed"],
  spanning_tree_changed: ["spanning tree change", "spanning tree changes"],
  crypto_endpoint_new: ["new crypto endpoint", "new crypto endpoints"],
  crypto_endpoint_gone: ["crypto endpoint gone", "crypto endpoints gone"],
  crypto_certificate_changed: ["certificate changed", "certificates changed"],
  cabling_differs: ["cabling difference found", "cabling differences found"],
  cabling_cleared: ["cabling difference cleared", "cabling differences cleared"],
  ipplan_differs: ["IP plan difference found", "IP plan differences found"],
  ipplan_cleared: ["IP plan difference cleared", "IP plan differences cleared"],
};

/** `1 device found, 2 links lost`, in the order of CHANGE_KINDS. */
export function summarizeChanges(events: { kind: ChangeKind }[]): string {
  const counts = new Map<ChangeKind, number>();
  for (const event of events) counts.set(event.kind, (counts.get(event.kind) ?? 0) + 1);
  return summarizeCounts(counts);
}

/** The same line from counts by kind. */
export function summarizeCounts(counts: Map<ChangeKind, number>): string {
  return CHANGE_KINDS.filter((kind) => (counts.get(kind) ?? 0) > 0)
    .map((kind) => {
      const n = counts.get(kind)!;
      return `${n} ${NOUNS[kind][n === 1 ? 0 : 1]}`;
    })
    .join(", ");
}

/** One change in words, after the device's name: `OS version 17.9.4a → 17.12.1`. */
export function describeChange(event: Pick<ChangeEvent, "kind" | "subject" | "before" | "after">): string {
  const { subject, before, after } = event;
  switch (event.kind) {
    case "device_found":
      return `found, new to NerdPoll (${after})`;
    case "device_moved":
      return `found here, moved from another network (${after})`;
    case "device_removed":
      return after ? `removed: ${after}` : "removed: the scan no longer reports it";
    case "device_status":
      return `status ${before} → ${after}`;
    case "device_stale":
      return after ? `stale: ${after}` : "stale";
    case "device_seen_again":
      return `seen again after being stale (${after})`;
    case "os_changed":
      return `OS version ${before || "unknown"} → ${after}`;
    case "serial_changed":
      return `serial number ${before} → ${after}: the hardware may have been replaced`;
    case "host_key_changed":
      return "presented a different SSH host key than the one stored";
    case "component_added":
      return `hardware added: ${subject}${after ? ` (${after})` : ""}`;
    case "component_removed":
      return `hardware removed: ${subject}${before ? ` (${before})` : ""}`;
    case "component_replaced":
      return `hardware replaced: ${subject}, ${before} → ${after}`;
    case "config_changed":
      return `configuration changed: ${before} → ${after}`;
    case "interface_added":
      return `interface ${subject} added${after ? ` (${after})` : ""}`;
    case "interface_removed":
      return `interface ${subject} removed`;
    case "interface_status":
      return `interface ${subject} ${before} → ${after}`;
    case "interface_addresses":
      return `interface ${subject} addresses ${before} → ${after}`;
    case "link_gained":
      return `link gained: ${subject}`;
    case "link_lost":
      return `link lost: ${subject}`;
    case "hybrid_link_gained":
      return `hybrid link gained: ${subject}`;
    case "hybrid_link_lost":
      return `hybrid link lost: ${subject}`;
    case "peer_up":
      return `routing peer ${subject} up`;
    case "peer_down":
      return after === "gone" ? `routing peer ${subject} down: no longer reported` : `routing peer ${subject} down`;
    case "redundancy_changed":
      return `${subject}: ${before} → ${after}`;
    case "spanning_tree_changed":
      return subject ? `spanning tree on ${subject}: ${before} → ${after}` : `spanning tree root ${before} → ${after}`;
    case "crypto_endpoint_new":
      return `new endpoint ${subject}${after ? `: ${after}` : ""}`;
    case "crypto_endpoint_gone":
      return `endpoint ${subject} gone${after ? `: ${after}` : ""}`;
    case "crypto_certificate_changed":
      return `certificate on ${subject} changed: ${after}`;
    case "cabling_differs":
      return `cabling differs from the plan: ${after}`;
    case "cabling_cleared":
      return `cabling difference cleared: ${before}`;
    case "ipplan_differs":
      return `differs from the IP plan: ${after}`;
    case "ipplan_cleared":
      return `IP plan difference cleared: ${before}`;
  }
}
