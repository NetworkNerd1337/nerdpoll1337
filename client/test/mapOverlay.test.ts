// The Map's overlays (#137): synthetic topology documents and overlay summaries only,
// example.com names and documentation addresses.
import { describe, expect, it } from "vitest";
import { layout, mapModel, type MapTopology } from "../src/lib/mapLayout";
import { MARK_BADGE, type PlanOverlay, changesHref, legend, overlay, overlayParams, withGhosts, type ChangeOverlay, type CryptoOverlay } from "../src/lib/mapOverlay";

type Device = MapTopology["devices"][number];
type Link = MapTopology["links"][number];

const device = (id: number, name: string, role = "router", site = "HQ"): Device => ({ id, networkId: 1, name, role, site, status: "up", polledVia: "snmp", staleSince: null });
const link = (a: number, aPort: string, b: number, bPort: string): Link => ({
  kind: "lldp",
  inferred: false,
  label: "",
  a: { deviceId: a, interface: aPort },
  b: { deviceId: b, interface: bPort, external: null },
  members: [],
});

const doc: MapTopology = {
  networks: [{ id: 1, name: "Lab", kind: "terrestrial" }],
  devices: [device(1, "r1.example.com"), device(2, "r2.example.com"), device(3, "r3.example.com"), device(4, "sw4.example.com", "switch")],
  links: [link(1, "Ethernet2", 2, "Ethernet2"), link(1, "Ethernet3", 3, "Ethernet1"), link(2, "Ethernet3", 4, "Ethernet1")],
  leftOutStale: 0,
} as MapTopology;

const changes: ChangeOverlay = {
  kind: "changes",
  since: "last",
  from: null,
  devices: [
    { deviceId: 1, state: "changed", count: 2, kinds: { link_gained: 1, link_lost: 1 }, latestAt: "2026-12-20T10:00:00.000Z" },
    { deviceId: 2, state: "changed", count: 3, kinds: { os_changed: 1, link_gained: 1, link_lost: 1 }, latestAt: "2026-12-20T10:00:00.000Z" },
    { deviceId: 3, state: "new", count: 1, kinds: { device_found: 1 }, latestAt: "2026-12-20T10:00:00.000Z" },
  ],
  links: [
    { deviceId: 1, otherDeviceId: 2, subject: "Ethernet2 to r2.example.com Ethernet2 (LLDP)", state: "gained", at: "2026-12-20T10:00:00.000Z" },
    { deviceId: 1, otherDeviceId: 2, subject: "Ethernet1 to r2.example.com Ethernet1 (LLDP)", state: "lost", at: "2026-12-20T10:00:00.000Z" },
    // A lost link to a neighbor NerdPoll did not poll: no far end to draw to.
    { deviceId: 2, otherDeviceId: null, subject: "Ethernet9 to phone.example.com (LLDP)", state: "lost", at: "2026-12-20T10:00:00.000Z" },
  ],
  removed: [{ name: "gone1.example.com", networkId: 1, at: "2026-12-20T10:00:00.000Z", was: "up" }],
  total: 6,
  truncated: false,
};

describe("the Changes overlay", () => {
  it("marks each device new, changed, or unchanged, with a badge that is a sign as well as a colour", () => {
    const model = mapModel(doc);
    const marks = overlay(model, changes);
    expect(marks.nodes.get("d1")).toMatchObject({ mark: "changed", note: "changed, 2 changes" });
    expect(marks.nodes.get("d3")).toMatchObject({ mark: "new" });
    expect(marks.nodes.get("d4")).toMatchObject({ mark: "unchanged", note: "no change" });
    expect(MARK_BADGE.new).toBe("+");
    expect(MARK_BADGE.changed).toBe("Δ");
    expect(MARK_BADGE.removed).toBe("−");
    expect(MARK_BADGE.unchanged).toBe("");
  });

  it("marks the gained link, every link of a new device, and draws a lost link between two devices where it was", () => {
    const model = mapModel(doc);
    const marks = overlay(model, changes);
    const id = (a: string, b: string) => model.links.find((item) => item.a === a && item.b === b)!.id;
    expect(marks.links.get(id("d1", "d2"))).toBe("gained");
    expect(marks.links.get(id("d1", "d3"))).toBe("gained");
    expect(marks.links.get(id("d2", "d4"))).toBe("unchanged");
    expect(marks.lostLinks).toHaveLength(1);
    expect(marks.lostLinks[0]).toMatchObject({ a: "d1", b: "d2", aInterface: "Ethernet1", kind: "lost", label: "Ethernet1 to r2.example.com Ethernet1 (LLDP)" });
    expect(marks.links.get(marks.lostLinks[0]!.id)).toBe("lost");
  });

  it("draws a removed device as a ghost on a row of its own under the map, and moves nothing else", () => {
    const model = mapModel(doc);
    const marks = overlay(model, changes);
    expect(marks.ghosts).toEqual([expect.objectContaining({ id: "r:0", name: "gone1.example.com", deviceId: null })]);
    expect(marks.nodes.get("r:0")?.mark).toBe("removed");
    const placed = layout(model.nodes, model.links);
    const drawn = withGhosts(placed, marks.ghosts);
    for (const [key, at] of placed.positions) expect(drawn.positions.get(key)).toEqual(at);
    expect(drawn.positions.get("r:0")!.y).toBeGreaterThan(placed.height);
    expect(drawn.height).toBeGreaterThan(placed.height);
    expect(drawn.layers.at(-1)?.name).toBe("Removed");
    expect(withGhosts(placed, [])).toBe(placed);
  });

  it("draws no ghosts with a site chosen: a removed device has no site", () => {
    const marks = overlay(mapModel(doc, "HQ"), changes, "HQ");
    expect(marks.ghosts).toEqual([]);
  });
});

describe("the Crypto overlay", () => {
  const crypto: CryptoOverlay = {
    kind: "crypto",
    devices: [
      { deviceId: 1, endpoints: 2, worst: "high", counts: { critical: 0, high: 1, medium: 2, low: 0 }, keyExchange: { endpoints: 2, postQuantum: 0 }, postQuantumReady: false },
      { deviceId: 2, endpoints: 0, worst: "high", counts: { critical: 0, high: 1, medium: 0, low: 0 }, keyExchange: { endpoints: 0, postQuantum: 0 }, postQuantumReady: false },
      { deviceId: 3, endpoints: 1, worst: null, counts: { critical: 0, high: 0, medium: 0, low: 0 }, keyExchange: { endpoints: 1, postQuantum: 1 }, postQuantumReady: true },
    ],
  };

  it("marks each device by its worst finding, clean, or not scanned, and flags post-quantum ready ones", () => {
    const marks = overlay(mapModel(doc), crypto);
    expect(marks.nodes.get("d1")).toMatchObject({ mark: "high", postQuantum: false, note: "worst finding high" });
    expect(marks.nodes.get("d2")).toMatchObject({ mark: "high", note: "worst finding high, known from discovery, no crypto scan" });
    expect(marks.nodes.get("d3")).toMatchObject({ mark: "clean", postQuantum: true, note: "no crypto findings, post-quantum ready" });
    expect(marks.nodes.get("d4")).toMatchObject({ mark: "unscanned", note: "not crypto scanned" });
    expect(marks.links.size).toBe(0);
    expect(marks.ghosts).toEqual([]);
    expect(MARK_BADGE.critical).toBe("C");
    expect(MARK_BADGE.unscanned).toBe("?");
  });

  it("no overlay marks nothing", () => {
    const marks = overlay(mapModel(doc), undefined);
    expect(marks.nodes.size).toBe(0);
    expect(marks.lostLinks).toEqual([]);
  });
});

describe("the Plans overlay", () => {
  const plans: PlanOverlay = {
    kind: "plans",
    devices: [
      { deviceId: 1, count: 1, kinds: { port: 1 } },
      { deviceId: 2, count: 120, kinds: { "no-subnet": 120 } },
    ],
    // The second is on a port with no link drawn.
    links: [
      { deviceId: 1, interface: "Ethernet2", message: "r1 Ethernet2 sees r2 Ethernet2. C1 records r1 Ethernet2 to r2 Ethernet9." },
      { deviceId: 2, interface: "Ethernet40", message: "another" },
    ],
    checkedNetworkIds: [1],
    withoutDevice: 0,
  };

  it("marks each device by how many differences it has, and the link on each port whose cabling differs", () => {
    const model = mapModel(doc);
    const marks = overlay(model, plans);
    expect(marks.nodes.get("d1")).toEqual({ mark: "differs", postQuantum: false, note: "1 difference from the plans", badge: "1" });
    expect(marks.nodes.get("d2")).toMatchObject({ mark: "differs", note: "120 differences from the plans", badge: "99+" });
    expect(marks.nodes.get("d3")).toMatchObject({ mark: "planned", note: "as planned" });
    const differs = model.links.filter((item) => marks.links.get(item.id) === "differs");
    expect(differs.map((item) => [item.a, item.b, item.aInterface])).toEqual([["d1", "d2", "Ethernet2"]]);
    expect(marks.linkNotes.get(differs[0]!.id)).toContain("C1 records r1 Ethernet2");
    expect(overlay(model, { ...plans, checkedNetworkIds: [] }).nodes.get("d3")).toMatchObject({ mark: "unchecked", note: "not checked against a plan" });
  });
});

describe("legends and the address", () => {
  it("each overlay's legend names every mark it draws, and lines for links", () => {
    expect(legend("none")).toEqual([]);
    expect(legend("changes").map((item) => item.mark)).toEqual(["new", "changed", "removed", "unchanged", "gained", "lost"]);
    expect(legend("changes").filter((item) => item.line).map((item) => item.mark)).toEqual(["gained", "lost"]);
    expect(legend("crypto").map((item) => item.mark)).toEqual(["critical", "high", "medium", "low", "clean", "unscanned", "pq"]);
    expect(legend("plans").map((item) => item.mark)).toEqual(["differs", "planned", "unchecked", "cabling"]);
  });

  it("reads the overlay and its window from the address, and ignores what it cannot read", () => {
    const read = (text: string) => overlayParams(new URLSearchParams(text));
    expect(read("")).toEqual({ kind: "none", since: "last" });
    expect(read("overlay=changes&since=7d")).toEqual({ kind: "changes", since: "7d" });
    expect(read("overlay=changes&since=2026-12-01")).toEqual({ kind: "changes", since: "2026-12-01" });
    expect(read("overlay=changes&since=yesterday")).toEqual({ kind: "changes", since: "last" });
    expect(read("overlay=crypto")).toEqual({ kind: "crypto", since: "last" });
    expect(read("overlay=plans")).toEqual({ kind: "plans", since: "last" });
    expect(read("overlay=heat")).toEqual({ kind: "none", since: "last" });
  });

  it("links to the Changes page for the device and the same window", () => {
    expect(changesHref(7, "last")).toBe("/changes?deviceId=7");
    expect(changesHref(7, "24h")).toBe("/changes?deviceId=7&range=24h");
    expect(changesHref(7, "7d")).toBe("/changes?deviceId=7&range=7d");
    expect(changesHref(7, "2026-12-01")).toBe("/changes?deviceId=7&range=all");
  });
});
