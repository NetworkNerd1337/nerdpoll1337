// The Map's model and layout (#76). Pure functions, no DOM: the page draws
// what these return, and test/mapLayout.test.ts checks them.
//
// The model comes from the topology export (#72), so the map, the device pages,
// NerdGram, and other apps agree on what a link is. The layout puts devices in
// layers by role (cloud and WAN at the top, then core, distribution, access,
// and endpoints), then moves each device toward the devices it links to, a few
// times over, keeping them apart. It uses no randomness and sorts its input
// first, so the same network always gets the same layout.

/** Draw no more devices than this at once: over it, the page asks for one network or a site. */
export const MAP_LIMIT = 500;

export type MapIcon = "cloud" | "router" | "switch" | "firewall" | "wireless" | "server" | "power" | "unknown";
export type MapStatus = "up" | "reachable" | "unreachable" | "neighbor";

export type MapNode = {
  /** "d12" for device 12; "x:<name>" for a neighbor NerdPoll did not poll. */
  id: string;
  /** The device to open, or null for a neighbor NerdPoll did not poll. */
  deviceId: number | null;
  name: string;
  role: string;
  icon: MapIcon;
  /** neighbor: not a device of the networks drawn, so NerdPoll has no status for it here. */
  status: MapStatus;
  stale: boolean;
  networkId: number | null;
  site: string;
  cloud: boolean;
  /** A device NerdPoll holds in a network that is not drawn. */
  elsewhere: boolean;
  /** What a person accepted a neighbor or host as, from AI identification (#238). "" for none. */
  identified: string;
  /** Who or what named it: `identified by AI`, `named by admin`, or `from the IP plan HQ`. "" when nothing did. */
  identifiedBy: string;
  /** The address of a neighbor or host NerdPoll does not poll, when known. */
  address: string;
  /** What it does in its gateway groups, firewall pair, and MLAG pair (#296), such as "HA active". "" for none. */
  redundancy: string;
};

export type MapLink = {
  id: string;
  a: string;
  b: string;
  aInterface: string;
  bInterface: string;
  kind: string;
  inferred: boolean;
  label: string;
  /** Member ports of a port-channel drawn as this one line. */
  members: number;
  /** The ends whose switch blocks the line by spanning tree (#300). */
  blocked: ("a" | "b")[];
};

export type MapModel = { nodes: MapNode[]; links: MapLink[]; leftOutStale: number };

/** The parts of the topology document (docs/api.md#topology) the map reads. */
export type MapTopology = {
  networks: { id: number; name: string; kind: string; nerdgram?: { path: string }[] }[];
  devices: { id: number; networkId: number | null; name: string; role: string; site: string; status: string; polledVia: string; staleSince: string | null; redundancy?: string }[];
  links: {
    kind: string;
    inferred: boolean;
    label: string;
    a: { deviceId: number; interface: string };
    b: { deviceId: number | null; interface: string; external: { name: string; platform: string; role: string; address: string; deviceId: number | null; identified?: { name: string; role: string; by: string } } | null };
    members: { a: string; b: string }[];
    blocked?: ("a" | "b")[];
  }[];
  leftOutStale: number;
};

const CLOUD = new Set(["aws", "azure", "gcp"]);

/** The icon for a role. A gateway, in a cloud or out of one, is the cloud gateway. */
export function iconFor(role: string): MapIcon {
  switch (role.trim().toLowerCase()) {
    case "gateway":
      return "cloud";
    case "router":
      return "router";
    case "switch":
    case "core":
    case "distribution":
    case "access":
      return "switch";
    case "firewall":
      return "firewall";
    case "wireless":
      return "wireless";
    case "server":
    case "load balancer":
    case "endpoint":
      return "server";
    case "power":
      return "power";
    default:
      return "unknown";
  }
}

/**
 * The map's devices and links, from a topology document. With a site, only
 * that site's devices, the neighbors linked to them, and the links between
 * those. A device in a network that is not drawn is a node that still opens
 * its page; a neighbor NerdPoll did not poll is a node of its own, once.
 */
export function mapModel(topology: MapTopology, site = ""): MapModel {
  const nodes = new Map<string, MapNode>();
  for (const device of topology.devices) {
    if (site && device.site !== site) continue;
    nodes.set(`d${device.id}`, {
      id: `d${device.id}`,
      deviceId: device.id,
      name: device.name,
      role: device.role,
      icon: iconFor(device.role),
      status: device.status === "up" || device.status === "reachable" || device.status === "unreachable" ? device.status : "unreachable",
      stale: device.staleSince !== null,
      networkId: device.networkId,
      site: device.site,
      cloud: CLOUD.has(device.polledVia),
      elsewhere: false,
      identified: "",
      identifiedBy: "",
      address: "",
      redundancy: device.redundancy ?? "",
    });
  }

  const links: MapLink[] = [];
  const seen = new Map<string, number>();
  topology.links.forEach((link, index) => {
    const a = `d${link.a.deviceId}`;
    if (!nodes.has(a)) return;
    let b: string;
    if (link.b.deviceId !== null) {
      b = `d${link.b.deviceId}`;
      if (!nodes.has(b)) return;
    } else {
      const far = link.b.external;
      if (!far) return;
      if (far.deviceId !== null) {
        b = `d${far.deviceId}`;
        // A device whose network is not drawn: drawn once, at the edge.
        if (!nodes.has(b)) {
          nodes.set(b, { ...edge(b, far.name || far.address, far.role), deviceId: far.deviceId, elsewhere: true });
        }
      } else {
        const name = far.name || far.address;
        b = `x:${name ? name.toLowerCase() : `link-${index}`}`;
        const known = nodes.get(b);
        // What a person accepted decides the icon: a phone and a wireless bridge both report themselves as switches.
        const role = far.identified?.role || far.role;
        // A host that reported no name goes by what it was accepted as, with its address below.
        if (!known) nodes.set(b, { ...edge(b, far.name || far.identified?.name || far.address || "Unknown neighbor", role), identified: far.identified?.name ?? "", identifiedBy: far.identified?.by ?? "", address: far.address });
        else if (!known.identified && far.identified) nodes.set(b, { ...known, role, icon: iconFor(role), identified: far.identified.name, identifiedBy: far.identified.by, address: far.address });
      }
    }
    // Links between the same two ends with the same interfaces are one line.
    const key = [a, link.a.interface, b, link.b.interface, link.kind].join("|");
    if (seen.has(key)) return;
    seen.set(key, links.length);
    links.push({
      id: `l${links.length}`,
      a,
      b,
      aInterface: link.a.interface,
      bInterface: link.b.interface,
      kind: link.kind,
      inferred: link.inferred,
      label: link.label,
      members: link.members.length,
      blocked: link.blocked ?? [],
    });
  });
  return { nodes: [...nodes.values()], links, leftOutStale: topology.leftOutStale };
}

function edge(id: string, name: string, role: string): MapNode {
  return { id, deviceId: null, name, role, icon: iconFor(role), status: "neighbor", stale: false, networkId: null, site: "", cloud: false, elsewhere: false, identified: "", identifiedBy: "", address: "", redundancy: "" };
}

/** The layers, top to bottom. */
export const LAYERS = ["Cloud and WAN", "Core", "Distribution", "Access", "Endpoints"] as const;

/**
 * Which layer a node goes in, from its role: gateways, and routers in a cloud,
 * at the top; routers and firewalls are the core; a switch linked to the core
 * or above is distribution, any other switch access; servers, load balancers,
 * UPSes and PDUs (role power), and endpoints at the bottom. The roles wan, core, distribution, and access
 * name their own layer. null for a role that says nothing: layout()
 * puts such a node one layer under the highest node it links to, and in
 * access when it links to nothing placed.
 */
export function layerOf(node: MapNode, neighbors: MapNode[]): number | null {
  if (node.role.trim().toLowerCase() === "distribution") return 2;
  const own = roleLayer(node);
  if (own !== 2) return own;
  return neighbors.some((other) => (roleLayer(other) ?? 9) <= 1) ? 2 : 3;
}

/**
 * The layer a role says, with every switch as 2; null when the role says
 * nothing. An administrator's own role names a layer too: wan, core,
 * distribution, or access.
 */
function roleLayer(node: MapNode): number | null {
  const role = node.role.trim().toLowerCase();
  if (role === "gateway" || role === "wan" || (node.cloud && role === "router")) return 0;
  if (role === "router" || role === "firewall" || role === "core") return 1;
  if (role === "switch" || role === "distribution") return 2;
  if (role === "wireless" || role === "access") return 3;
  if (node.icon === "server" || node.icon === "power") return 4;
  return null;
}

export type Placed = { x: number; y: number; layer: number };
export type MapLayout = { positions: Map<string, Placed>; width: number; height: number; layers: { name: string; y: number }[] };

/** Space between the centres of two devices side by side, and between two rows. */
export const NODE_GAP = 140;
export const ROW_GAP = 120;
/** A layer with more devices than this wraps onto more rows. */
export const ROW_MAX = 12;
const MARGIN = 90;
const ROUNDS = 24;

/**
 * Where each node goes. The result depends only on the nodes and links given,
 * not on their order: both are sorted first (network, then name, then id).
 * Each group of linked devices is laid out on its own, then the groups go side
 * by side, biggest first, on the same rows, and onto shelves below when a row
 * of groups would be much wider than a screen; devices linked to nothing
 * share one group at the end.
 */
export function layout(nodes: MapNode[], links: Pick<MapLink, "a" | "b">[]): MapLayout {
  const sorted = [...nodes].sort(compareNodes);
  const byId = new Map(sorted.map((node) => [node.id, node]));
  const adjacent = new Map<string, string[]>(sorted.map((node) => [node.id, []]));
  const pairs = links
    .filter((link) => link.a !== link.b && byId.has(link.a) && byId.has(link.b))
    .map((link) => (link.a < link.b ? [link.a, link.b] : [link.b, link.a]) as [string, string])
    .sort((left, right) => left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]));
  for (const [a, b] of pairs) {
    adjacent.get(a)!.push(b);
    adjacent.get(b)!.push(a);
  }

  // Layers.
  const layerFor = new Map<string, number>();
  const unplaced: string[] = [];
  for (const node of sorted) {
    const layer = layerOf(node, adjacent.get(node.id)!.map((id) => byId.get(id)!));
    if (layer === null) unplaced.push(node.id);
    else layerFor.set(node.id, layer);
  }
  // Nodes whose role says nothing, after the rest: under the highest node they link to.
  for (const id of unplaced) {
    const above = adjacent.get(id)!.map((other) => layerFor.get(other)).filter((layer): layer is number => layer !== undefined);
    layerFor.set(id, above.length ? Math.min(Math.min(...above) + 1, LAYERS.length - 1) : 3);
  }

  // Groups of linked devices, each in the sorted order; lone devices together, last.
  const groups: string[][] = [];
  const lone: string[] = [];
  const grouped = new Set<string>();
  for (const node of sorted) {
    if (grouped.has(node.id)) continue;
    if (adjacent.get(node.id)!.length === 0) {
      lone.push(node.id);
      grouped.add(node.id);
      continue;
    }
    const members: string[] = [];
    const queue = [node.id];
    grouped.add(node.id);
    while (queue.length) {
      const id = queue.shift()!;
      members.push(id);
      for (const other of adjacent.get(id)!) {
        if (grouped.has(other)) continue;
        grouped.add(other);
        queue.push(other);
      }
    }
    const rank = new Map(sorted.map((item, index) => [item.id, index]));
    groups.push(members.sort((left, right) => rank.get(left)! - rank.get(right)!));
  }
  groups.sort((left, right) => right.length - left.length);
  if (lone.length) groups.push(lone);

  const placedGroups = groups.map((members) => placeGroup(members, layerFor, adjacent));

  // Shelves: groups go left to right, biggest first, and start a new shelf
  // below when a shelf is full, so a map of many groups is about as wide as
  // a screen is, not one long strip. A shelf is as wide as the biggest group,
  // or SHELF_ASPECT times as wide as the groups would be tall in a square.
  const gap = NODE_GAP * 1.5;
  const area = placedGroups.reduce((sum, group) => sum + (group.width + gap) * group.rows.reduce((rows, count) => rows + count, 0) * ROW_GAP, 0);
  const shelfWidth = Math.max(...placedGroups.map((group) => group.width), Math.sqrt(area * SHELF_ASPECT));
  const shelves: (typeof placedGroups)[] = [];
  let used = Infinity;
  for (const group of placedGroups) {
    if (used + gap + group.width > shelfWidth && used !== Infinity) used = Infinity;
    if (used === Infinity) {
      shelves.push([]);
      used = -gap;
    }
    shelves.at(-1)!.push(group);
    used += gap + group.width;
  }

  const positions = new Map<string, Placed>();
  const bands: { name: string; y: number }[] = [];
  let y = MARGIN;
  let width = 0;
  for (const shelf of shelves) {
    // Each layer is as many rows tall as the shelf's tallest group needs.
    const rowsIn = LAYERS.map((_, layer) => Math.max(0, ...shelf.map((group) => group.rows[layer]!)));
    const layerTop: number[] = [];
    rowsIn.forEach((rows, layer) => {
      layerTop[layer] = y;
      if (rows === 0) return;
      bands.push({ name: LAYERS[layer]!, y });
      y += rows * ROW_GAP;
    });
    y += SHELF_GAP;
    let left = MARGIN;
    for (const group of shelf) {
      for (const [id, place] of group.places) positions.set(id, { x: round2(left + place.x), y: layerTop[place.layer]! + place.row * ROW_GAP, layer: place.layer });
      left += group.width + gap;
    }
    width = Math.max(width, left - gap + MARGIN);
  }
  if (positions.size === 0) return { positions, width: MARGIN * 2, height: MARGIN * 2, layers: [] };
  return { positions, width: round2(width), height: y - SHELF_GAP - ROW_GAP + MARGIN, layers: bands };
}

/** How much wider than tall a map of many groups is laid out: about a screen's shape. */
const SHELF_ASPECT = 1.8;
/** The space between one shelf of groups and the next. */
const SHELF_GAP = 70;

type GroupPlace = { x: number; layer: number; row: number };

/** One group of linked devices: x from 0 to width, and the rows each layer takes. */
function placeGroup(members: string[], layerFor: Map<string, number>, adjacent: Map<string, string[]>): { places: Map<string, GroupPlace>; width: number; rows: number[] } {
  const layers: string[][] = LAYERS.map(() => []);
  for (const id of members) layers[layerFor.get(id)!]!.push(id);

  // Start evenly spaced, centred on 0.
  const x = new Map<string, number>();
  for (const layer of layers) layer.forEach((id, index) => x.set(id, (index - (layer.length - 1) / 2) * NODE_GAP));

  // The force step: each device moves toward the mean of the devices it links
  // to, then the layer is put back in order with at least NODE_GAP between
  // neighbours, centred where its devices want to be. Sweeps go down, then up,
  // so both ends of a link pull.
  for (let round = 0; round < ROUNDS; round += 1) {
    const order = round % 2 === 0 ? layers : layers.toReversed();
    for (const layer of order) {
      if (layer.length === 0) continue;
      const target = new Map<string, number>();
      for (const id of layer) {
        const others = adjacent.get(id)!;
        target.set(id, others.length ? others.reduce((sum, other) => sum + x.get(other)!, 0) / others.length : x.get(id)!);
      }
      const rank = new Map(layer.map((id, index) => [id, index]));
      layer.sort((left, right) => target.get(left)! - target.get(right)! || rank.get(left)! - rank.get(right)!);
      let previous = -Infinity;
      const placed = layer.map((id) => {
        previous = Math.max(target.get(id)!, previous + NODE_GAP);
        return previous;
      });
      const shift = layer.reduce((sum, id) => sum + target.get(id)!, 0) / layer.length - placed.reduce((sum, value) => sum + value, 0) / layer.length;
      layer.forEach((id, index) => x.set(id, round2(placed[index]! + shift)));
    }
    // Keep the group centred on 0, so it cannot wander off.
    const centre = members.reduce((sum, id) => sum + x.get(id)!, 0) / members.length;
    for (const id of members) x.set(id, round2(x.get(id)! - centre));
  }

  // A long layer wraps, in its final order, onto rows of ROW_MAX, evenly
  // spaced and centred where that layer's devices wanted to be.
  const places = new Map<string, GroupPlace>();
  const rows = LAYERS.map(() => 0);
  layers.forEach((layer, index) => {
    if (layer.length === 0) return;
    if (layer.length <= ROW_MAX) {
      for (const id of layer) places.set(id, { x: x.get(id)!, layer: index, row: 0 });
      rows[index] = 1;
      return;
    }
    const middle = layer.reduce((sum, id) => sum + x.get(id)!, 0) / layer.length;
    for (let start = 0, row = 0; start < layer.length; start += ROW_MAX, row += 1) {
      const slice = layer.slice(start, start + ROW_MAX);
      slice.forEach((id, column) => places.set(id, { x: round2(middle + (column - (slice.length - 1) / 2) * NODE_GAP), layer: index, row }));
      rows[index] = row + 1;
    }
  });
  const xs = [...places.values()].map((place) => place.x);
  const low = Math.min(...xs);
  for (const place of places.values()) place.x = round2(place.x - low);
  return { places, width: Math.max(...xs) - low, rows };
}

function compareNodes(left: MapNode, right: MapNode): number {
  return (
    (left.networkId ?? Number.MAX_SAFE_INTEGER) - (right.networkId ?? Number.MAX_SAFE_INTEGER) ||
    left.name.localeCompare(right.name, "en", { sensitivity: "base" }) ||
    (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  );
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Several links between the same two devices are drawn as curves side by side: each one's bend, 0 for a single link. */
export function bends(links: Pick<MapLink, "id" | "a" | "b">[]): Map<string, number> {
  const groups = new Map<string, string[]>();
  for (const link of links) {
    const key = link.a < link.b ? `${link.a}|${link.b}` : `${link.b}|${link.a}`;
    groups.set(key, [...(groups.get(key) ?? []), link.id]);
  }
  const bend = new Map<string, number>();
  for (const ids of groups.values()) ids.forEach((id, index) => bend.set(id, (index - (ids.length - 1) / 2) * 26));
  return bend;
}

/** The text a link shows on hover and in the links table: both ends, and how NerdPoll knows of it. */
export function linkText(link: MapLink, names: Map<string, string>): string {
  const end = (id: string, port: string) => `${names.get(id) ?? id}${port ? ` ${port}` : ""}`;
  const how = `${KIND_TEXT[link.kind] ?? link.kind}${link.inferred ? ", inferred" : ""}`;
  const members = link.members ? `, port-channel of ${link.members}` : "";
  return `${end(link.a, link.aInterface)} to ${end(link.b, link.bInterface)} (${how}${members})${link.label ? `: ${link.label}` : ""}${blockedText(link, names)}`;
}

/** Where spanning tree blocks a line (#300): `, blocked by spanning tree at dist2 Gi0/1`. */
export function blockedText(link: MapLink, names: Map<string, string>): string {
  if (link.blocked.length === 0) return "";
  return `, blocked by spanning tree at ${link.blocked.map((end) => (end === "a" ? `${names.get(link.a) ?? link.a} ${link.aInterface}` : `${names.get(link.b) ?? link.b} ${link.bInterface}`)).join(" and ")}`;
}

export const KIND_TEXT: Record<string, string> = {
  cdp: "CDP",
  lldp: "LLDP",
  cloud: "cloud",
  ipsec: "IPsec",
  ospf: "OSPF",
  bgp: "BGP",
  eigrp: "EIGRP",
  isis: "IS-IS",
  mac: "seen by MAC address",
  subnet: "shared subnet",
  port: "learned on the switch port",
};
