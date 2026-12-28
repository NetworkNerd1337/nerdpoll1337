/**
 * The Map's overlays (#137): what changed since a time, or what crypto scans
 * found, drawn over the same layout. The server sends a summary per device
 * and link only when an overlay asks for it (docs/api.md#topology); this
 * module turns it into a mark for each node and link, the ghosts of removed
 * devices, and the legend. Every mark has a shape or a pattern as well as a
 * color, so the overlay does not rely on color alone.
 */
import { NODE_GAP, ROW_GAP, type MapLayout, type MapLink, type MapModel, type MapNode } from "./mapLayout";
import { dateTime } from "./format";
import type { ChangeKind } from "./types";

export type OverlayKind = "none" | "changes" | "crypto";
export const OVERLAYS: { id: OverlayKind; label: string }[] = [
  { id: "none", label: "None" },
  { id: "changes", label: "Changes" },
  { id: "crypto", label: "Crypto" },
];

/** The windows the Changes overlay offers. A date (YYYY-MM-DD) is the fourth. */
export const SINCE: { id: string; label: string; range: string }[] = [
  { id: "last", label: "Since the last scan", range: "" },
  { id: "24h", label: "Last 24 hours", range: "24h" },
  { id: "7d", label: "Last 7 days", range: "7d" },
];

export type Severity = "critical" | "high" | "medium" | "low";
export const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low"];

export type ChangeOverlay = {
  kind: "changes";
  since: string;
  from: string | null;
  devices: { deviceId: number; state: "new" | "changed"; count: number; kinds: Partial<Record<ChangeKind, number>>; latestAt: string }[];
  links: { deviceId: number; otherDeviceId: number | null; subject: string; state: "gained" | "lost"; at: string }[];
  removed: { name: string; networkId: number | null; at: string; was: string }[];
  total: number;
  truncated: boolean;
};

export type CryptoOverlay = {
  kind: "crypto";
  devices: { deviceId: number; endpoints: number; worst: Severity | null; counts: Record<Severity, number>; keyExchange: { endpoints: number; postQuantum: number }; postQuantumReady: boolean }[];
};

export type MapOverlay = ChangeOverlay | CryptoOverlay;

/** A node's mark. Changes: new, changed, removed, or unchanged. Crypto: its worst finding, clean, or not scanned. */
export type NodeMark = "new" | "changed" | "removed" | "unchanged" | Severity | "clean" | "unscanned";
export type LinkMark = "gained" | "lost" | "unchanged";

export type Overlaid = {
  nodes: Map<string, { mark: NodeMark; postQuantum: boolean; note: string }>;
  links: Map<string, LinkMark>;
  /** Removed devices, drawn on a row of their own under the map, and links lost between two devices still drawn. */
  ghosts: MapNode[];
  lostLinks: MapLink[];
};

/** The text on each mark's badge: a shape as well as a color. */
export const MARK_BADGE: Record<NodeMark, string> = {
  new: "+",
  changed: "Δ",
  removed: "−",
  unchanged: "",
  critical: "C",
  high: "H",
  medium: "M",
  low: "L",
  clean: "✓",
  unscanned: "?",
};

export const MARK_TEXT: Record<NodeMark, string> = {
  new: "new",
  changed: "changed",
  removed: "removed",
  unchanged: "no change",
  critical: "worst finding critical",
  high: "worst finding high",
  medium: "worst finding medium",
  low: "worst finding low",
  clean: "no crypto findings",
  unscanned: "not crypto scanned",
};

/**
 * The marks for a model. A link gained between two devices known before is
 * gained; every link of a new device is new with it; a link lost between two
 * devices still drawn is drawn again, dashed, where it was.
 */
export function overlay(model: MapModel, data: MapOverlay | undefined, site = ""): Overlaid {
  const out: Overlaid = { nodes: new Map(), links: new Map(), ghosts: [], lostLinks: [] };
  if (!data) return out;
  const byDevice = new Map(model.nodes.filter((node) => node.deviceId !== null).map((node) => [node.deviceId!, node]));

  if (data.kind === "crypto") {
    const found = new Map(data.devices.map((device) => [device.deviceId, device]));
    for (const node of model.nodes) {
      if (node.deviceId === null || node.elsewhere) continue;
      const device = found.get(node.deviceId);
      const mark: NodeMark = device?.worst ?? (device && device.endpoints > 0 ? "clean" : "unscanned");
      const notes = [MARK_TEXT[mark]];
      if (device && device.endpoints === 0 && device.worst) notes.push("known from discovery, no crypto scan");
      if (device?.postQuantumReady) notes.push("post-quantum ready");
      out.nodes.set(node.id, { mark, postQuantum: device?.postQuantumReady ?? false, note: notes.join(", ") });
    }
    return out;
  }

  const devices = new Map(data.devices.map((device) => [device.deviceId, device]));
  for (const node of model.nodes) {
    if (node.deviceId === null || node.elsewhere) continue;
    const device = devices.get(node.deviceId);
    const mark: NodeMark = device?.state ?? "unchanged";
    out.nodes.set(node.id, { mark, postQuantum: false, note: device ? `${MARK_TEXT[mark]}, ${device.count} ${device.count === 1 ? "change" : "changes"}` : MARK_TEXT.unchanged });
  }

  const isNew = (id: string) => out.nodes.get(id)?.mark === "new";
  for (const link of model.links) out.links.set(link.id, isNew(link.a) || isNew(link.b) ? "gained" : "unchanged");
  for (const change of data.links) {
    const a = byDevice.get(change.deviceId);
    const b = change.otherDeviceId !== null ? byDevice.get(change.otherDeviceId) : undefined;
    if (!a) continue;
    if (change.state === "gained") {
      const match = model.links.find((link) => ends(link, a.id, b?.id) && startsWith(change.subject, link.a === a.id ? link.aInterface : link.bInterface));
      if (match) out.links.set(match.id, "gained");
      continue;
    }
    // A lost link to a neighbor NerdPoll did not poll has no far end to draw to: the device's own list shows it.
    if (!b) continue;
    const id = `lost${out.lostLinks.length}`;
    const aInterface = change.subject.split(" to ")[0] ?? "";
    out.lostLinks.push({ id, a: a.id, b: b.id, aInterface: aInterface === "(no interface)" ? "" : aInterface, bInterface: "", kind: "lost", inferred: false, label: change.subject, members: 0 });
    out.links.set(id, "lost");
  }

  // A removed device has no site, so it is drawn only when no site is chosen.
  if (!site) {
    data.removed.forEach((removed, index) => {
      const id = `r:${index}`;
      out.ghosts.push({ id, deviceId: null, name: removed.name, role: "", icon: "unknown", status: "unreachable", stale: false, networkId: removed.networkId, site: "", cloud: false, elsewhere: false, identified: "", address: "" });
      out.nodes.set(id, { mark: "removed", postQuantum: false, note: `removed ${dateTime(removed.at)}` });
    });
  }
  return out;
}

function ends(link: MapLink, a: string, b: string | undefined): boolean {
  return b === undefined ? link.a === a || link.b === a : (link.a === a && link.b === b) || (link.a === b && link.b === a);
}

const startsWith = (subject: string, port: string) => (port ? subject.startsWith(`${port} to `) : subject.startsWith("(no interface) to "));

/** The ghosts on a row of their own under the map, so the overlay moves nothing else. */
export function withGhosts(placed: MapLayout, ghosts: MapNode[]): MapLayout {
  if (ghosts.length === 0) return placed;
  const positions = new Map(placed.positions);
  const perRow = Math.max(1, Math.floor((placed.width - 60) / NODE_GAP));
  const top = placed.height + 40;
  ghosts.forEach((ghost, index) => positions.set(ghost.id, { x: 90 + (index % perRow) * NODE_GAP, y: top + Math.floor(index / perRow) * ROW_GAP, layer: 5 }));
  const rows = Math.ceil(ghosts.length / perRow);
  return {
    positions,
    width: Math.max(placed.width, 90 + Math.min(ghosts.length, perRow) * NODE_GAP),
    height: top + rows * ROW_GAP,
    layers: [...placed.layers, { name: "Removed", y: top }],
  };
}

/** What each overlay's legend shows, in the order it shows them. The keys are drawn with the same badge and outline as the map. */
export function legend(kind: OverlayKind): { mark: NodeMark | LinkMark | "pq"; label: string; line?: boolean }[] {
  if (kind === "changes") {
    return [
      { mark: "new", label: "New: found or moved in" },
      { mark: "changed", label: "Changed" },
      { mark: "removed", label: "Removed: dashed, on a row of its own" },
      { mark: "unchanged", label: "No change: faded" },
      { mark: "gained", label: "Link gained: heavy line", line: true },
      { mark: "lost", label: "Link lost: dotted, where it was", line: true },
    ];
  }
  if (kind === "crypto") {
    return [
      { mark: "critical", label: "Critical finding" },
      { mark: "high", label: "High" },
      { mark: "medium", label: "Medium" },
      { mark: "low", label: "Low" },
      { mark: "clean", label: "Scanned, no findings" },
      { mark: "unscanned", label: "Not crypto scanned" },
      { mark: "pq", label: "Post-quantum ready" },
    ];
  }
  return [];
}

/** The overlay and its window, from the address: ?overlay=changes&since=7d. A date must be YYYY-MM-DD. */
export function overlayParams(params: URLSearchParams): { kind: OverlayKind; since: string } {
  const raw = params.get("overlay");
  const kind: OverlayKind = raw === "changes" || raw === "crypto" ? raw : "none";
  const given = params.get("since") ?? "";
  const since = SINCE.some((item) => item.id === given) || /^\d{4}-\d{2}-\d{2}$/.test(given) ? given : "last";
  return { kind, since };
}

/** The Changes page for one device and the overlay's window. A date is not a window the page offers: it shows them all. */
export function changesHref(deviceId: number, since: string): string {
  const range = SINCE.find((item) => item.id === since)?.range ?? "all";
  return `/changes?deviceId=${deviceId}${range ? `&range=${range}` : ""}`;
}
