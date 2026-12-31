/**
 * The cluster's connections as a picture (#315), kept apart from the component that draws it: which nodes and
 * connections there are, where they stand, how the camera sees them, and where each name card fits.
 *
 * The world is measured in units of about a rack's width: x to the right, z toward whoever looks, y up. The camera
 * below is the one there is: the 2-D view (SVG), the name cards, and what is under the pointer use it as it is, and the
 * three.js scene (fabricScene.ts, #321) sets its own to see exactly the same.
 */
import { copyText as standing, jobsText, NODE_STATE, nowText, roleText } from "./cluster";
import type { ClusterLink, ClusterNode, ClusterStatus } from "./types";

export type FabricKind = "master" | "standby" | "slave" | "agent";
export type FabricState = ClusterNode["state"] | "unknown";
export type FabricNode = {
  id: string;
  name: string;
  kind: FabricKind;
  state: FabricState;
  self: boolean;
  /** How many reads it has under way. */
  jobs: number;
  /** The second line of its name card. */
  note: string;
  /** Everything the master says about it. A slave knows only the names of its masters. */
  node: ClusterNode | null;
};
export type FabricLink = ClusterLink & { id: string };
export type Fabric = { nodes: FabricNode[]; links: FabricLink[] };

export const KIND_NAME: Record<FabricKind, string> = { master: "Master", standby: "HA master", slave: "Slave", agent: "Polling agent" };

export const linkId = (link: Pick<ClusterLink, "from" | "to">): string => `${link.from}>${link.to}`;

const kindOf = (node: ClusterNode): FabricKind => (node.role === "master" ? (node.active ? "master" : "standby") : node.agent ? "agent" : "slave");

/** What there is to draw. A slave sees itself and the masters it knows. */
export function fabricOf(status: ClusterStatus): Fabric {
  if (status.role === "slave") {
    const self = status.node!;
    const link = (master: ClusterStatus["masters"][number]): ClusterLink => ({ from: self.id, to: master.id, kind: master.active ? "work" : "spare", state: master.state, ms: master.ms });
    return {
      nodes: [
        ...status.masters.map((master): FabricNode => ({
          id: master.id,
          name: master.name,
          kind: master.active ? "master" : "standby",
          state: master.state === "up" ? "online" : master.state === "down" ? "offline" : "unknown",
          self: false,
          jobs: 0,
          note: KIND_NAME[master.active ? "master" : "standby"],
          node: null,
        })),
        { id: self.id, name: self.name, kind: "slave", state: "online", self: true, jobs: status.jobs, note: jobsText(status.jobs), node: null },
      ],
      links: status.masters.map(link).map((each) => ({ ...each, id: linkId(each) })),
    };
  }
  return {
    nodes: status.nodes.map((node) => ({ id: node.id, name: node.name, kind: kindOf(node), state: node.state, self: node.self, jobs: node.jobs, note: noteOf(node), node })),
    links: status.links.map((link) => ({ ...link, id: linkId(link) })),
  };
}

function noteOf(node: ClusterNode): string {
  if (node.state !== "online") return NODE_STATE[node.state].label;
  if (node.role === "master" && !node.active) return "HA master";
  if (node.role === "master") return node.jobs ? jobsText(node.jobs) : "Master";
  return nowText(node);
}

/** How a connection is drawn, and what it says of itself. */
export type Tone = "work" | "spare" | "copy" | "warn" | "down" | "unknown";
export type LinkLook = { tone: Tone; label: string; pill: string; text: string; moving: "" | "slow" | "fast" };

export function linkLook(link: ClusterLink, fabric: Fabric, ha: ClusterStatus["ha"]): LinkLook {
  const from = fabric.nodes.find((node) => node.id === link.from);
  const to = fabric.nodes.find((node) => node.id === link.to);
  const [a, b] = [from?.name ?? "A node", to?.name ?? "a node"];
  if (link.kind === "copy") {
    const copy = ha ? standing(ha) : null;
    if (link.state === "down") return { tone: "down", label: "Not connected", pill: "pill-bad", text: `${b} does not get the changes ${a} makes.`, moving: "" };
    if (from?.state === "version" || to?.state === "version") return { tone: "warn", label: "Other version", pill: "pill-warn", text: `${b} copies nothing until both masters run the same version.`, moving: "" };
    if (copy && ha!.copy !== "in_step") return { tone: ha!.copy === "copying" ? "copy" : "warn", label: copy.label, pill: copy.pill, text: copy.detail, moving: "fast" };
    return { tone: "copy", label: copy?.label ?? "Connected", pill: "pill-ok", text: `${b} copies every change ${a} makes, about a second later.`, moving: "slow" };
  }
  if (link.state === "unknown") return { tone: "unknown", label: "Not known", pill: "", text: from?.state === "offline" ? `Only ${a} can say whether it reaches ${b}, and it does not answer.` : `${a} has not said yet whether it reaches ${b}.`, moving: "" };
  if (link.kind === "spare") {
    if (link.state === "down") return { tone: "down", label: "Not connected", pill: "pill-bad", text: `${a} does not reach ${b}, so it could not work for it after a takeover. Open the cluster port between them.`, moving: "" };
    return { tone: "spare", label: "Ready", pill: "pill-ok", text: `${a} reaches ${b}, and works for it after a takeover.`, moving: "" };
  }
  if (link.state === "down") return { tone: "down", label: "Not connected", pill: "pill-bad", text: `${a} does not answer ${b}. It keeps trying.`, moving: "" };
  if (from?.state === "version") return { tone: "warn", label: "Other version", pill: "pill-warn", text: `${a} answers, but gets no work until it runs the same version as ${b}.`, moving: "" };
  return { tone: "work", label: "Connected", pill: "pill-ok", text: `${a} polls for ${b}. ${jobsText(from?.jobs ?? 0)}.`, moving: from?.jobs ? "fast" : "slow" };
}

/** What is wrong now, worst first: for the list beside the picture. Each names the node or the connection to open. */
export function troubles(fabric: Fabric, ha: ClusterStatus["ha"]): { id: string; text: string }[] {
  const nodes = fabric.nodes.filter((node) => node.state !== "online" && node.state !== "unknown").map((node) => ({ id: node.id, text: `${node.name}: ${node.node ? NODE_STATE[node.state as ClusterNode["state"]].label.toLowerCase() : "does not answer"}` }));
  const offline = new Set(fabric.nodes.filter((node) => node.state === "offline").map((node) => node.id));
  const links = fabric.links
    .filter((link) => !offline.has(link.from) && !offline.has(link.to))
    .map((link) => ({ link, found: linkLook(link, fabric, ha) }))
    .filter(({ found, link }) => found.tone === "down" || (found.tone === "warn" && link.kind === "copy" && ha?.copy === "behind"))
    .map(({ link, found }) => ({ id: link.id, text: `${nameOf(fabric, link.from)} to ${nameOf(fabric, link.to)}: ${found.label.toLowerCase()}` }));
  return [...nodes, ...links];
}

export const nameOf = (fabric: Fabric, id: string): string => fabric.nodes.find((node) => node.id === id)?.name ?? "";

/** What a node is, for its card's label and the panel. */
export const whatOf = (node: FabricNode): string => (node.node ? roleText(node.node) : KIND_NAME[node.kind]);

// --- where everything stands ------------------------------------------------------

export type Vec = { x: number; y: number; z: number };
export type Spot = { x: number; z: number };
export type Box = { w: number; h: number; d: number };

export const SIZE: Record<FabricKind, Box> = {
  master: { w: 1.1, h: 1.5, d: 0.95 },
  standby: { w: 1.1, h: 1.5, d: 0.95 },
  slave: { w: 1.3, h: 0.62, d: 0.9 },
  agent: { w: 1.7, h: 0.4, d: 0.95 },
};

/** What is drawn on the lid of each kind, as a path around its middle: the data a master holds, the same data twice, a dish that listens around itself, and a program in a chip. */
export const EMBLEM: Record<FabricKind, string> = {
  master: "M-17-12C-17-21 17-21 17-12S-17-3-17-12V12C-17 21 17 21 17 12V-12M-17 0C-17 9 17 9 17 0",
  standby: "M-21-9C-21-16 5-16 5-9S-21-2-21-9V9C-21 16 5 16 5 9V-9M10-15C17-15 21-12.5 21-9.500V9C21 13 17 15 11 15.5",
  slave: "M-9 9A13 13 0 0 1-9-9M9-9A13 13 0 0 1 9 9M-17 17A24 24 0 0 1-17-17M17-17A24 24 0 0 1 17 17",
  agent: "M-13-13H13V13H-13ZM-7-13V-20M7-13V-20M-7 13V20M7 13V20M-13-7H-20M-13 7H-20M13-7H20M13 7H20",
};

/** How high the masters stand on their dais. */
export const DAIS = 0.14;
/** How far the dais reaches, against half the diagonal of the device on it. Connections plug into its rim. */
export const DAIS_REACH = 1.32;
/** How far the devices are turned, so that their fronts and one side show at first. */
export const TURN = 0.42;
const PAIR = 1.75;
const FIRST_RING = 4.3;
const RING_STEP = 2.7;
/** The least room along a ring for one slave. */
const ROOM = 2.5;

/** The masters in the middle, the slaves around them: a few in an arc in front, more all the way round, and many in several rings. */
export function placeNodes(nodes: Pick<FabricNode, "id" | "kind" | "name">[]): Map<string, Spot> {
  const spots = new Map<string, Spot>();
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true });
  // By name, not by who is in charge: after a takeover, each stays where it was.
  const masters = nodes.filter((node) => node.kind === "master" || node.kind === "standby").sort(byName);
  masters.forEach((node, at) => spots.set(node.id, { x: masters.length === 1 ? 0 : (at * 2 - (masters.length - 1)) * PAIR, z: 0 }));
  const slaves = nodes.filter((node) => !spots.has(node.id)).sort(byName);
  if (slaves.length <= 5) {
    const step = slaves.length <= 3 ? 0.86 : 0.68;
    slaves.forEach((node, at) => {
      const angle = (at - (slaves.length - 1) / 2) * step;
      spots.set(node.id, { x: Math.sin(angle) * FIRST_RING * 1.2, z: Math.cos(angle) * FIRST_RING });
    });
    return spots;
  }
  for (let ring = 0, done = 0; done < slaves.length; ring += 1) {
    const radius = FIRST_RING + ring * RING_STEP;
    const room = Math.floor((2 * Math.PI * radius) / ROOM);
    const left = slaves.length - done;
    const here = Math.min(room, left);
    for (let at = 0; at < here; at += 1) {
      const angle = ((at + (ring % 2 ? 0.5 : 0)) / here) * 2 * Math.PI;
      spots.set(slaves[done + at]!.id, { x: Math.sin(angle) * radius * 1.12, z: Math.cos(angle) * radius });
    }
    done += here;
  }
  return spots;
}

// --- the camera -------------------------------------------------------------------

export type Point = { x: number; y: number };
export type View = {
  flat: boolean;
  /** Radians around the middle, and how much steeper than at first the camera looks down. Not used when flat. */
  yaw: number;
  pitch: number;
  zoom: number;
  /** In pixels. */
  panX: number;
  panY: number;
};
export type Stage = { width: number; height: number };
export type Camera = {
  /** Where a point of the world is on the stage. */
  at: (point: Vec) => Point;
  /** How near it is. */
  depth: (point: Vec) => number;
  /** The same camera for three.js: how far it stands from the middle of the floor, from where, and where that middle is on the stage. */
  eye: { far: number; yaw: number; pitch: number; middle: Point };
  /** Pixels to one unit in the middle. */
  unit: number;
  flat: boolean;
};

export const HOME: Omit<View, "flat"> = { yaw: 0, pitch: 0, zoom: 1, panX: 0, panY: 0 };
export const PITCH = { min: 0.22, max: 1.32 };
export const ZOOM = { min: 0.5, max: 4 };
/** How steeply the camera looks down at first, in radians from the horizon: more for many nodes and on a narrow stage, so that they do not hide each other. */
export const homePitch = (nodes: number, stage: Stage): number => clamp(Math.max(0.62 + (nodes - 8) * 0.03, 1.28 - (stage.width / stage.height) * 0.5), 0.62, 1.02);
/** How far the camera stands off: near enough for depth, and far enough that the nodes in front do not tower over the others. */
const farOf = (spots: Map<string, Spot>): number => Math.max(17, 2.8 * Math.max(0, ...[...spots.values()].map((spot) => Math.hypot(spot.x, spot.z))));
/** The largest a device is drawn before anyone zooms in. */
const MAX_UNIT = 104;

export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

function look(view: Pick<View, "flat" | "yaw" | "pitch">, far: number): (point: Vec) => { x: number; y: number; depth: number } {
  if (view.flat) return ({ x, z }) => ({ x, y: z, depth: z });
  const [cy, sy, cp, sp] = [Math.cos(view.yaw), Math.sin(view.yaw), Math.cos(view.pitch), Math.sin(view.pitch)];
  return ({ x, y, z }) => {
    const across = x * cy - z * sy;
    const toward = x * sy + z * cy;
    const depth = toward * cp + y * sp;
    const scale = far / (far - Math.min(depth, far * 0.8));
    return { x: across * scale, y: (toward * sp - y * cp) * scale, depth };
  };
}

/** Room kept free at the edges of the stage, for the name cards. */
const EDGE = { x: 58, top: 66, bottom: 88 };

/** A camera that has every node in view when nothing is moved yet, whatever the size of the stage. */
export function cameraFor(nodes: Pick<FabricNode, "id" | "kind">[], spots: Map<string, Spot>, stage: Stage, view: View): Camera {
  const first = homePitch(nodes.length, stage);
  const far = farOf(spots);
  const home = look({ flat: view.flat, yaw: HOME.yaw, pitch: first }, far);
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const node of nodes) {
    const spot = spots.get(node.id)!;
    const box = SIZE[node.kind];
    const raised = node.kind === "master" || node.kind === "standby";
    const reach = (Math.hypot(box.w, box.d) / 2) * (raised ? DAIS_REACH : 1);
    const corners = view.flat
      ? [-1, 1].map((sign) => ({ x: spot.x + (sign * box.w) / 2, y: spot.z + (sign * box.h) / 2 }))
      : [0, box.h + (raised ? DAIS : 0)].flatMap((y) => [[-reach, 0], [reach, 0], [0, -reach], [0, reach]].map(([x, z]) => home({ x: spot.x + x!, y, z: spot.z + z! })));
    for (const corner of corners) {
      left = Math.min(left, corner.x);
      right = Math.max(right, corner.x);
      top = Math.min(top, corner.y);
      bottom = Math.max(bottom, corner.y);
    }
  }
  if (!Number.isFinite(left)) [left, right, top, bottom] = [-1, 1, -1, 1];
  const edge = Math.min(EDGE.x, stage.width * 0.1);
  const fit = Math.min((stage.width - 2 * edge) / (right - left), (stage.height - EDGE.top - EDGE.bottom) / (bottom - top), MAX_UNIT);
  const unit = Math.max(6, fit) * view.zoom;
  const middle = { x: (left + right) / 2, y: (top + bottom) / 2 };
  const pitch = clamp(first + view.pitch, PITCH.min, PITCH.max);
  const seen = look({ ...view, pitch }, far);
  const at = (point: Vec): Point => {
    const p = seen(point);
    return { x: stage.width / 2 + view.panX + (p.x - middle.x) * unit, y: EDGE.top + (stage.height - EDGE.top - EDGE.bottom) / 2 + view.panY + (p.y - middle.y) * unit };
  };
  return {
    at,
    depth: (point) => seen(point).depth,
    eye: { far, yaw: view.yaw, pitch, middle: at({ x: 0, y: 0, z: 0 }) },
    unit,
    flat: view.flat,
  };
}

// --- a device as a box --------------------------------------------------------------

const round = (value: number) => Math.round(value * 100) / 100;

/** The sides of a turned box that face the camera, each as its corners: where a device is on the stage. */
export function boxFaces(camera: Camera, spot: Spot, box: Box, base = 0, turn = TURN): Point[][] {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const [w, h, d] = [box.w / 2, box.h, box.d / 2];
  const at = (x: number, y: number, z: number): Point => camera.at({ x: spot.x + x * c + z * s, y: base + y, z: spot.z - x * s + z * c });
  // Each clockwise as seen from outside.
  const sides = [
    [at(w, h, -d), at(-w, h, -d), at(-w, 0, -d), at(w, 0, -d)],
    [at(-w, h, -d), at(-w, h, d), at(-w, 0, d), at(-w, 0, -d)],
    [at(w, h, d), at(w, h, -d), at(w, 0, -d), at(w, 0, d)],
    [at(-w, h, d), at(w, h, d), at(w, 0, d), at(-w, 0, d)],
    [at(-w, h, -d), at(w, h, -d), at(w, h, d), at(-w, h, d)],
  ] as [Point, Point, Point, Point][];
  return sides.filter(([o, u, , v]) => (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x) > 0.5);
}

/** Whether a point is inside corners that go round one way. */
const inside = (point: Point, corners: Point[]): boolean => corners.every((a, at) => {
  const b = corners[(at + 1) % corners.length]!;
  return (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x) >= 0;
});

/** A circle on the floor, as a path. */
export function floorRing(camera: Camera, center: Spot, radius: number, y = 0, from = 0, to = 2 * Math.PI): string {
  const steps = Math.max(8, Math.round(((to - from) / (2 * Math.PI)) * 56));
  const whole = to - from >= 2 * Math.PI - 0.001;
  const points = Array.from({ length: whole ? steps : steps + 1 }, (_, step) => {
    const angle = from + ((to - from) * step) / steps;
    return camera.at({ x: center.x + Math.sin(angle) * radius, y, z: center.z + Math.cos(angle) * radius });
  });
  return `M${points.map((point) => `${round(point.x)} ${round(point.y)}`).join("L")}${whole ? "Z" : ""}`;
}

/** The rectangle around a device on the stage. */
export type Rect = { x: number; y: number; w: number; h: number };
export function bounds(points: Point[]): Rect {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** The mark of a node in the 2-D view: its front, upright at its spot. */
export function markRect(camera: Camera, spot: Spot, kind: FabricKind): Rect {
  const at = camera.at({ x: spot.x, y: 0, z: spot.z });
  const [w, h] = [SIZE[kind].w * camera.unit, SIZE[kind].h * camera.unit];
  return { x: at.x - w / 2, y: at.y - h / 2, w, h };
}

// --- the connections ------------------------------------------------------------------

type End = { spot: Spot; kind: FabricKind };
/** A connection's way through the world: its two ends, and the point that bends it (a quadratic curve). */
export type Arc = { from: Vec; bend: Vec; to: Vec };

/** How far from its middle a connection leaves a device. */
function edgeOf(kind: FabricKind, dx: number, dz: number, flat: boolean): number {
  const box = SIZE[kind];
  const [across, along] = flat ? [box.w / 2, box.h / 2] : [box.w / 2, box.d / 2];
  const angle = flat ? 0 : TURN;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const x = Math.abs(dx * c - dz * s);
  const z = Math.abs(dx * s + dz * c);
  return Math.min(x > 0.001 ? across / x : Infinity, z > 0.001 ? along / z : Infinity) + (flat ? 0.1 : -0.02);
}

/** A connection between two devices: a cable that rises over the floor, or in the 2-D view a slight bend. */
export function linkArc(from: End, to: End, flat: boolean): Arc {
  const [dx, dz] = [to.spot.x - from.spot.x, to.spot.z - from.spot.z];
  const length = Math.hypot(dx, dz) || 1;
  const [nx, nz] = [dx / length, dz / length];
  const socket = (end: End, sign: 1 | -1): Vec => {
    const box = SIZE[end.kind];
    const raised = !flat && (end.kind === "master" || end.kind === "standby");
    const reach = raised ? (Math.hypot(box.w, box.d) / 2) * DAIS_REACH - 0.02 : edgeOf(end.kind, nx, nz, flat);
    return { x: end.spot.x + sign * nx * reach, y: raised ? DAIS * 0.55 : box.h * 0.5, z: end.spot.z + sign * nz * reach };
  };
  const [a, b] = [socket(from, 1), socket(to, -1)];
  const lift = flat ? 0 : clamp(length * 0.2, 0.35, 1.5);
  const bend = flat ? clamp(length * 0.035, 0, 0.22) : 0;
  return { from: a, bend: { x: (a.x + b.x) / 2 - nz * bend, y: (a.y + b.y) / 2 + lift * 1.6, z: (a.z + b.z) / 2 + nx * bend }, to: b };
}

/** A point of it, from 0 at its start to 1 at its end. */
export function alongArc({ from, bend, to }: Arc, t: number): Vec {
  const [p, q, r] = [(1 - t) * (1 - t), 2 * t * (1 - t), t * t];
  return { x: from.x * p + bend.x * q + to.x * r, y: from.y * p + bend.y * q + to.y * r, z: from.z * p + bend.z * q + to.z * r };
}

/** A connection in the 2-D view, as a path. */
export function arcPath(camera: Camera, { from, bend, to }: Arc): string {
  const [p, q, r] = [from, bend, to].map((point) => camera.at(point)).map((point) => `${round(point.x)} ${round(point.y)}`);
  return `M${p}Q${q} ${r}`;
}

/** The node or the connection under a point of the 3-D view: the nearest device there, or a cable within reach. */
export function pickAt(camera: Camera, point: Point, devices: { id: string; faces: Point[][]; depth: number }[], cables: { id: string; arc: Arc }[], reach = 9): string | null {
  const device = devices.filter((each) => each.faces.some((face) => inside(point, face))).sort((a, b) => b.depth - a.depth)[0];
  if (device) return device.id;
  let best: { id: string; gap: number } | null = null;
  for (const { id, arc } of cables) {
    let last = camera.at(arc.from);
    for (let step = 1; step <= 20; step += 1) {
      const next = camera.at(alongArc(arc, step / 20));
      const [dx, dy] = [next.x - last.x, next.y - last.y];
      const t = clamp(((point.x - last.x) * dx + (point.y - last.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
      const gap = Math.hypot(point.x - last.x - dx * t, point.y - last.y - dy * t);
      if (gap <= reach && (!best || gap < best.gap)) best = { id, gap };
      last = next;
    }
  }
  return best?.id ?? null;
}

// --- the name cards -------------------------------------------------------------------

export type CardSide = "below" | "above" | "right" | "left" | "belowRight" | "belowLeft" | "aboveRight" | "aboveLeft";
export type CardAsk = { id: string; device: Rect; w: number; h: number; prefer: CardSide; /** Who gets a place first. */ rank: number };
export type Placed = { x: number; y: number; side: CardSide };

const GAP = 8;
const SIDES: CardSide[] = ["below", "above", "right", "left", "belowRight", "belowLeft", "aboveRight", "aboveLeft"];

function cardAt({ device, w, h }: CardAsk, side: CardSide): Rect {
  const middle = device.x + device.w / 2;
  const y = side.startsWith("below") ? device.y + device.h + GAP : side.startsWith("above") ? device.y - h - GAP : device.y + device.h / 2 - h / 2;
  const x =
    side === "right" ? device.x + device.w + GAP : side === "left" ? device.x - w - GAP : side.endsWith("Right") ? middle : side.endsWith("Left") ? middle - w : middle - w / 2;
  return { x, y, w, h };
}

export const overlap = (a: Rect, b: Rect, gap = 0): number => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + gap) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + gap);

/**
 * A place for every name card, so that none covers another. One that fits nowhere has none: its node shows a dot, and
 * its card when it is chosen. `before` keeps a card on its side while the picture turns.
 */
export function placeCards(asks: CardAsk[], stage: Stage, before: ReadonlyMap<string, CardSide> = new Map()): Map<string, Placed> {
  const placed = new Map<string, Placed>();
  const taken: Rect[] = [];
  for (const ask of [...asks].sort((a, b) => a.rank - b.rank)) {
    let best: { rect: Rect; side: CardSide; cost: number } | null = null;
    for (const side of SIDES) {
      const rect = cardAt(ask, side);
      // Inside the stage, as long as that does not push it over its own device.
      if (rect.x < 4 || rect.x + rect.w > stage.width - 4 || rect.y < 4 || rect.y + rect.h > stage.height - 4) {
        const x = clamp(rect.x, 4, Math.max(4, stage.width - 4 - rect.w));
        if (rect.y < 4 || rect.y + rect.h > stage.height - 4) continue;
        rect.x = x;
      }
      if (taken.some((other) => overlap(rect, other, 4) > 0)) continue;
      const covers = asks.reduce((sum, other) => sum + overlap(rect, other.device) / Math.max(1, other.device.w * other.device.h), 0);
      // Better no card than one that hides another device.
      if (covers > 0.22) continue;
      const cost = covers * 100 + SIDES.indexOf(side) + (side === ask.prefer ? -10 : 0) + (side === before.get(ask.id) ? -4 : 0);
      if (!best || cost < best.cost) best = { rect, side, cost };
    }
    if (!best) continue;
    taken.push(best.rect);
    placed.set(ask.id, { x: best.rect.x, y: best.rect.y, side: best.side });
  }
  return placed;
}
