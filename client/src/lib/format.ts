/** "3 min ago", "in 2 h", or a date for anything older than a week. */
export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "—";
  const seconds = Math.round((then - now) / 1000);
  const abs = Math.abs(seconds);
  const future = seconds > 0;
  const say = (value: number, unit: string) => (future ? `in ${value} ${unit}` : `${value} ${unit} ago`);
  if (abs < 45) return future ? "in a moment" : "just now";
  if (abs < 3600) return say(Math.round(abs / 60), "min");
  if (abs < 86400) return say(Math.round(abs / 3600), "h");
  if (abs < 7 * 86400) return say(Math.round(abs / 86400), abs < 1.5 * 86400 ? "day" : "days");
  return dayOf(iso);
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const value = new Date(iso);
  return Number.isNaN(value.getTime()) ? "—" : value.toLocaleString();
}

/** A date without its time, "Mar 5, 2027", in the reader's language: the one way the interface writes a day. */
export function dayOf(iso: string, timeZone?: string): string {
  return new Date(iso).toLocaleDateString(undefined, { timeZone, year: "numeric", month: "short", day: "numeric" });
}

/** A calendar day, `2031-01-01`, written the same: never moved by the reader's time zone. */
export function dayText(day: string): string {
  return dayOf(`${day}T00:00:00Z`, "UTC");
}

export function duration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function speed(mbps: number | null | undefined): string {
  if (!mbps) return "—";
  if (mbps >= 1000) return `${+(mbps / 1000).toFixed(1)} Gb/s`;
  return `${mbps} Mb/s`;
}

/** Minutes as "every 6 h", "every day", "every 30 min". */
export function every(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? "every day" : `every ${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? "every hour" : `every ${minutes / 60} h`;
  return `every ${minutes} min`;
}

export function initials(first: string, last: string, username: string): string {
  const text = `${first.trim()[0] ?? ""}${last.trim()[0] ?? ""}`;
  return (text || username.slice(0, 2)).toUpperCase();
}

export const KIND_LABEL: Record<string, string> = { snmp_v2c: "SNMP v2c", snmp_v3: "SNMP v3", ssh: "SSH", aws: "AWS", azure: "Azure", gcp: "GCP", gnmi: "gNMI", unifi: "UniFi", meraki: "Meraki", mist: "Juniper Mist", aruba_central: "Aruba Central", catalyst_center: "Catalyst Center", vcenter: "vCenter", proxmox: "Proxmox VE" };

/** VLAN ids as a switch prints them: 10,20,30-32. */
export function vlanList(ids: readonly number[]): string {
  const sorted = [...new Set(ids)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let index = 0; index < sorted.length; ) {
    let end = index;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end]! + 1) end += 1;
    parts.push(end === index ? String(sorted[index]) : `${sorted[index]}-${sorted[end]}`);
    index = end + 1;
  }
  return parts.join(",");
}

type SwitchportText = { mode: "access" | "trunk"; accessVlan: number | null; nativeVlan: number | null; trunkVlans: number[] | null };

/** A switch port's VLANs: "Access 10 (USERS)", "Trunk 10,20 · native 1", "Trunk all VLANs". */
export function switchportText(port: SwitchportText | null, names: ReadonlyMap<number, string> = new Map()): string {
  if (!port) return "—";
  const named = (id: number) => (names.get(id) ? `${id} (${names.get(id)})` : String(id));
  if (port.mode === "access") return port.accessVlan === null ? "Access" : `Access ${named(port.accessVlan)}`;
  const carried = port.trunkVlans === null ? "all VLANs" : port.trunkVlans.length === 0 ? "no VLANs" : vlanList(port.trunkVlans);
  return `Trunk ${carried}${port.nativeVlan === null ? "" : ` · native ${named(port.nativeVlan)}`}`;
}

/** Whether a switch port carries a VLAN: its access VLAN, or on a trunk its native VLAN or one it allows. */
export function carriesVlan(port: SwitchportText | null, id: number): boolean {
  if (!port) return false;
  if (port.mode === "access") return port.accessVlan === id;
  return port.nativeVlan === id || port.trunkVlans === null || port.trunkVlans.includes(id);
}

/** A routing peer's protocol as it is spoken of: OSPF over IPv4 (OSPFv2), OSPFv3 (over IPv6, or known by router ID alone), BGP, EIGRP, or IS-IS. */
export function peerProtocol(peer: { protocol: string; remoteAddress: string }): string {
  if (peer.protocol === "isis") return "IS-IS";
  if (peer.protocol !== "ospf") return peer.protocol.toUpperCase();
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(peer.remoteAddress) ? "OSPF" : "OSPFv3";
}

/** An IPv6 link-local address (fe80::/10): it names an interface on one link, not a device. */
export function isLinkLocal(address: string): boolean {
  return /^fe[89ab][0-9a-f]:/i.test(address);
}

/**
 * The time a running scan has left (#108), from its rate so far: "about 12 min left". Null until there is a
 * rate worth trusting (some addresses done, at least 5 seconds in), and once every address is done.
 */
export function timeLeft(done: number, total: number, startedAt: string | null | undefined, now = Date.now()): string | null {
  if (!startedAt || done <= 0 || total <= done) return null;
  const elapsed = (now - Date.parse(startedAt)) / 1000;
  if (!Number.isFinite(elapsed) || elapsed < 5) return null;
  const left = ((total - done) * elapsed) / done;
  if (left < 60) return "under a minute left";
  const minutes = Math.round(left / 60);
  if (minutes < 90) return `about ${minutes} min left`;
  const hours = Math.round((minutes / 60) * 10) / 10;
  if (hours < 48) return `about ${hours} h left`;
  return `about ${Math.round((hours / 24) * 10) / 10} days left`;
}

/** 1234 → 1.2 KB. */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
