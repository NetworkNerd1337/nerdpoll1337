/**
 * The devices in the 3-D view of the cluster (#321), modeled part by part. Each kind is one geometry, so a node is one
 * thing to draw. A part takes its color, its shine, and its light from one cell of a small palette, so the same model
 * serves every theme and every state.
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { DAIS, DAIS_REACH, SIZE, type FabricKind } from "./fabric";

const CELLS = ["body", "trim", "face", "port", "metal", "screen", "glow", "ledA", "ledB", "ledC"] as const;
type Cell = (typeof CELLS)[number];

/** Rough and metal, from 0 to 1. */
const FINISH: Record<Cell, [number, number]> = {
  body: [0.34, 0.45],
  trim: [0.28, 0.55],
  face: [0.5, 0.25],
  port: [0.65, 0.1],
  metal: [0.22, 0.95],
  screen: [0.12, 0.2],
  glow: [0.5, 0],
  ledA: [0.5, 0],
  ledB: [0.5, 0],
  ledC: [0.5, 0],
};

type Place = { x?: number; y?: number; z?: number; rx?: number; ry?: number; rz?: number };

class Model {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly cells: number[] = [];

  add(part: THREE.BufferGeometry, cell: Cell, { x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0 }: Place = {}): this {
    part.rotateX(rx).rotateY(ry).rotateZ(rz).translate(x, y, z);
    const flat = part.index ? part.toNonIndexed() : part;
    const [position, normal] = [flat.getAttribute("position").array, flat.getAttribute("normal").array];
    const u = (CELLS.indexOf(cell) + 0.5) / CELLS.length;
    for (let at = 0; at < position.length; at += 1) {
      this.positions.push(position[at]!);
      this.normals.push(normal[at]!);
    }
    for (let at = 0; at < position.length / 3; at += 1) this.cells.push(u, 0.5);
    if (flat !== part) flat.dispose();
    part.dispose();
    return this;
  }

  geometry(): THREE.BufferGeometry {
    return new THREE.BufferGeometry()
      .setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3))
      .setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3))
      .setAttribute("uv", new THREE.Float32BufferAttribute(this.cells, 2));
  }
}

const LEDS: Cell[] = ["ledA", "ledB", "ledA", "ledC", "ledB", "ledA", "ledC"];
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const soft = (w: number, h: number, d: number, r: number) => new RoundedBoxGeometry(w, h, d, 3, r);
const disc = (r: number, h: number, around = 24) => new THREE.CylinderGeometry(r, r, h, around);
const led = (model: Model, x: number, y: number, z: number, at: number, r = 0.013) => model.add(disc(r, 0.012, 12), LEDS[at % LEDS.length]!, { x, y, z, rx: Math.PI / 2 });

/** One socket in a bright shell, with its light above it. */
function jack(model: Model, x: number, y: number, z: number, light: number) {
  model.add(box(0.066, 0.06, 0.014), "metal", { x, y, z });
  model.add(box(0.05, 0.042, 0.018), "port", { x, y: y - 0.002, z: z + 0.001 });
  model.add(box(0.018, 0.01, 0.018), LEDS[light % LEDS.length]!, { x: x - 0.014, y: y + 0.04, z });
}

/** Bars that show how busy it is, on a screen. */
function bars(model: Model, x: number, y: number, z: number, count: number, step: number, tall: number) {
  const heights = [0.45, 0.8, 0.6, 1, 0.35, 0.7, 0.9, 0.5];
  for (let at = 0; at < count; at += 1) {
    const h = tall * heights[at % heights.length]!;
    model.add(box(step * 0.6, h, 0.008), at % 3 === 1 ? "ledB" : "glow", { x: x + at * step, y: y - tall / 2 + h / 2, z });
  }
}

/** A round grille with a fan behind it, on the back. */
function fan(model: Model, x: number, y: number, z: number, r: number) {
  model.add(disc(r, 0.02, 32), "port", { x, y, z, rx: Math.PI / 2 });
  for (const part of [1, 0.66, 0.32]) model.add(new THREE.TorusGeometry(r * part, 0.008, 6, 32), "metal", { x, y, z: z - 0.012 });
}

/** A server tower on its dais. */
function tower(): Model {
  const model = new Model();
  const { w, h, d } = SIZE.master;
  const r = (Math.hypot(w, d) / 2) * DAIS_REACH;
  model.add(new THREE.CylinderGeometry(r * 0.965, r, DAIS, 72), "trim", { y: DAIS / 2 });
  model.add(disc(r * 0.9, 0.012, 72), "face", { y: DAIS + 0.002 });
  model.add(new THREE.TorusGeometry(r * 0.93, 0.011, 8, 96), "glow", { y: DAIS + 0.004, rx: Math.PI / 2 });
  const base = DAIS;
  for (const x of [-0.4, 0.4]) for (const z of [-0.33, 0.33]) model.add(disc(0.06, 0.05, 16), "port", { x, y: base + 0.025, z });
  model.add(soft(w, h - 0.05, d, 0.055), "body", { y: base + 0.05 + (h - 0.05) / 2 });
  const front = d / 2;
  model.add(soft(w - 0.12, h - 0.18, 0.03, 0.012), "face", { y: base + 0.775, z: front });
  for (const x of [-0.465, 0.465]) model.add(box(0.014, h - 0.26, 0.02), "glow", { x, y: base + 0.775, z: front + 0.013 });
  // What it is and how busy it is.
  const top = base + h - 0.26;
  model.add(soft(0.84, 0.25, 0.03, 0.012), "metal", { y: top, z: front + 0.012 });
  model.add(box(0.8, 0.21, 0.014), "screen", { y: top, z: front + 0.024 });
  for (const at of [0, 1, 2]) model.add(soft(0.19, 0.036, 0.01, 0.004), "glow", { x: -0.26, y: top - 0.056 + at * 0.056, z: front + 0.032 });
  bars(model, -0.08, top, front + 0.032, 7, 0.066, 0.14);
  // Its drives, a row in each unit.
  for (let row = 0; row < 5; row += 1) {
    const y = base + 0.21 + row * 0.182;
    model.add(soft(0.86, 0.156, 0.03, 0.01), "trim", { y, z: front + 0.014 });
    for (let bay = 0; bay < 5; bay += 1) {
      const x = -0.352 + bay * 0.134;
      model.add(box(0.118, 0.112, 0.014), "port", { x, y, z: front + 0.026 });
      model.add(box(0.09, 0.014, 0.014), "metal", { x, y: y + 0.032, z: front + 0.032 });
      model.add(box(0.09, 0.05, 0.008), "face", { x, y: y - 0.018, z: front + 0.033 });
    }
    led(model, 0.318, y + 0.028, front + 0.03, row);
    led(model, 0.318, y - 0.028, front + 0.03, row + 3);
    model.add(box(0.05, 0.09, 0.012), "metal", { x: 0.378, y, z: front + 0.03 });
  }
  for (const side of [-1, 1]) {
    model.add(box(0.012, h - 0.34, d - 0.26), "face", { x: side * (w / 2 - 0.002), y: base + 0.79 });
    for (let slot = 0; slot < 9; slot += 1) model.add(box(0.014, 0.018, d - 0.36), "port", { x: side * (w / 2 + 0.003), y: base + 0.44 + slot * 0.085 });
  }
  model.add(box(w - 0.16, h - 0.2, 0.014), "face", { y: base + 0.775, z: -front });
  for (const x of [-0.23, 0.23]) for (const y of [0.52, 1]) fan(model, x, base + y, -front - 0.008, 0.18);
  model.add(soft(w - 0.18, 0.014, d - 0.18, 0.006), "face", { y: base + h + 0.002 });
  return model;
}

/** A small appliance with a scope: it listens to its networks. */
function appliance(): Model {
  const model = new Model();
  const { w, h, d } = SIZE.slave;
  const front = d / 2;
  for (const x of [-0.5, 0.5]) for (const z of [-0.32, 0.32]) model.add(disc(0.05, 0.05, 16), "port", { x, y: 0.025, z });
  model.add(soft(w, h - 0.04, d, 0.075), "body", { y: 0.04 + (h - 0.04) / 2 });
  model.add(soft(w - 0.14, h - 0.17, 0.03, 0.012), "face", { y: h / 2 + 0.02, z: front });
  const scope = { x: -0.345, y: h / 2 + 0.02, z: front + 0.012 };
  model.add(disc(0.2, 0.03, 48), "metal", { ...scope, rx: Math.PI / 2 });
  model.add(disc(0.18, 0.012, 48), "screen", { ...scope, z: front + 0.026, rx: Math.PI / 2 });
  for (const r of [0.06, 0.12]) model.add(new THREE.TorusGeometry(r, 0.0035, 6, 40), "glow", { ...scope, z: front + 0.034 });
  model.add(disc(0.016, 0.01, 12), "ledB", { x: scope.x + 0.07, y: scope.y + 0.08, z: front + 0.034, rx: Math.PI / 2 });
  model.add(soft(0.62, 0.15, 0.024, 0.01), "metal", { x: 0.225, y: h - 0.17, z: front + 0.01 });
  model.add(box(0.59, 0.12, 0.012), "screen", { x: 0.225, y: h - 0.17, z: front + 0.022 });
  bars(model, -0.02, h - 0.17, front + 0.03, 8, 0.07, 0.085);
  for (let at = 0; at < 5; at += 1) jack(model, -0.045 + at * 0.09, 0.25, front + 0.016, at);
  led(model, 0.44, 0.27, front + 0.016, 0, 0.018);
  led(model, 0.5, 0.27, front + 0.016, 1, 0.018);
  model.add(box(0.61, 0.018, 0.012), "glow", { x: 0.225, y: 0.155, z: front + 0.014 });
  for (const side of [-1, 1]) for (let fin = 0; fin < 5; fin += 1) model.add(box(0.03, 0.022, d - 0.24), "trim", { x: (side * w) / 2, y: 0.16 + fin * 0.078 });
  for (const x of [-0.3, 0.3]) fan(model, x, h / 2 + 0.02, -front - 0.006, 0.15);
  model.add(soft(w - 0.22, 0.014, d - 0.22, 0.006), "face", { y: h + 0.001 });
  return model;
}

/** A switch, with the polling agent running on it. */
function networkSwitch(): Model {
  const model = new Model();
  const { w, h, d } = SIZE.agent;
  const front = d / 2;
  for (const x of [-0.7, 0.7]) for (const z of [-0.34, 0.34]) model.add(disc(0.05, 0.04, 16), "port", { x, y: 0.02, z });
  model.add(soft(w, h - 0.03, d, 0.04), "body", { y: 0.03 + (h - 0.03) / 2 });
  model.add(soft(w - 0.08, h - 0.1, 0.03, 0.01), "face", { y: h / 2 + 0.015, z: front });
  for (let at = 0; at < 12; at += 1) for (const row of [0, 1]) jack(model, -0.73 + at * 0.083 + Math.floor(at / 4) * 0.016, 0.265 - row * 0.105, front + 0.016, at + row * 2);
  for (const y of [0.265, 0.16]) {
    model.add(box(0.13, 0.066, 0.016), "metal", { x: 0.385, y, z: front + 0.016 });
    model.add(box(0.108, 0.044, 0.02), "port", { x: 0.385, y, z: front + 0.017 });
  }
  model.add(soft(0.27, 0.19, 0.024, 0.01), "metal", { x: 0.63, y: 0.23, z: front + 0.01 });
  model.add(box(0.24, 0.16, 0.012), "screen", { x: 0.63, y: 0.23, z: front + 0.022 });
  bars(model, 0.555, 0.23, front + 0.03, 4, 0.05, 0.1);
  for (let at = 0; at < 3; at += 1) led(model, 0.56 + at * 0.07, 0.1, front + 0.018, at, 0.014);
  model.add(box(1.2, 0.014, 0.012), "glow", { x: -0.13, y: 0.085, z: front + 0.015 });
  for (const side of [-1, 1]) {
    model.add(box(0.05, h - 0.09, 0.09), "metal", { x: side * (w / 2 + 0.015), y: h / 2 + 0.015, z: front - 0.06 });
    for (let slot = 0; slot < 7; slot += 1) model.add(box(0.012, 0.16, 0.03), "port", { x: (side * w) / 2, y: h / 2 + 0.015, z: -0.34 + slot * 0.075 });
  }
  for (const x of [-0.5, 0, 0.5]) fan(model, x, h / 2 + 0.015, -front - 0.006, 0.12);
  model.add(soft(w - 0.2, 0.012, d - 0.2, 0.005), "face", { y: h + 0.001 });
  return model;
}

export const modelOf = (kind: FabricKind): THREE.BufferGeometry => (kind === "slave" ? appliance() : kind === "agent" ? networkSwitch() : tower()).geometry();

/** Where the scope's sweep turns on a slave's front. */
export const SCOPE = { x: -0.345, y: SIZE.slave.h / 2 + 0.02, z: SIZE.slave.d / 2 + 0.036, r: 0.168 };

// --- colors ---------------------------------------------------------------------

/** What the scene reads from the theme: see the top of client/src/index.css. */
export type FabricTheme = Record<"master" | "standby" | "slave" | "agent" | "shade" | "etch" | "screen" | "glow" | "bg" | "ground" | "ink" | "accent" | "peach" | "danger" | "warn", string> & { body: number; dark: boolean };

/** Of `a` this much, and the rest of `b`: both as six hexadecimal digits after a #. */
export function mix(a: string, b: string, share: number): string {
  const part = (color: string, at: number) => parseInt(color.slice(at, at + 2), 16) || 0;
  return `#${[1, 3, 5].map((at) => Math.round(part(a, at) * share + part(b, at) * (1 - share)).toString(16).padStart(2, "0")).join("")}`;
}

/** How a node is lit: at work, with a warning, or dark because nobody hears from it. */
export type Lit = "live" | "warn" | "off";

export function skinColors(kind: FabricKind, lit: Lit, theme: FabricTheme): Record<Cell, string> {
  const own = lit === "off" ? mix(theme[kind], theme.dark ? theme.shade : theme.ink, 0.45) : theme[kind];
  const light = lit === "off" ? mix(theme.etch, theme.shade, 0.24) : lit === "warn" ? theme.peach : theme.glow;
  return {
    body: mix(own, theme.shade, theme.body),
    trim: mix(own, theme.shade, theme.body * 0.72),
    face: mix(own, theme.shade, theme.dark ? 0.16 : 0.3),
    port: mix(own, theme.screen, 0.06),
    metal: mix(theme.etch, theme.shade, 0.7),
    screen: theme.screen,
    glow: light,
    ledA: light,
    ledB: light,
    ledC: lit === "live" ? mix(theme.peach, theme.etch, 0.85) : light,
  };
}

/** The palette of a kind in a state, shared by every node that has it. */
export type Skin = { map: THREE.Texture; light: THREE.Texture; blink: (levels: [number, number, number]) => void; dispose: () => void };

export function makeSkin(kind: FabricKind, lit: Lit, theme: FabricTheme): Skin {
  const colors = skinColors(kind, lit, theme);
  const rgb = (cell: Cell, level = 1) => [1, 3, 5].map((at) => Math.round(parseInt(colors[cell].slice(at, at + 2), 16) * level));
  const texture = (data: Uint8Array) => {
    const made = new THREE.DataTexture(data, CELLS.length, 1);
    made.colorSpace = THREE.SRGBColorSpace;
    made.needsUpdate = true;
    return made;
  };
  const shines = lit !== "off";
  const own: Partial<Record<Cell, number>> = { body: 0.05, glow: shines ? 0.95 : 0, ledA: shines ? 1 : 0, ledB: shines ? 1 : 0, ledC: shines ? 1 : 0 };
  const paint = new Uint8Array(CELLS.flatMap((cell) => [...rgb(cell), 255]));
  const glow = new Uint8Array(CELLS.flatMap((cell) => [...rgb(cell, own[cell] ?? 0), 255]));
  const [map, light] = [texture(paint), texture(glow)];
  return {
    map,
    light,
    blink: (levels) => {
      if (!shines) return;
      (["ledA", "ledB", "ledC"] as const).forEach((cell, at) => glow.set(rgb(cell, levels[at]), CELLS.indexOf(cell) * 4));
      light.needsUpdate = true;
    },
    dispose: () => {
      map.dispose();
      light.dispose();
    },
  };
}

/** Rough in green and metal in blue, as three.js reads them. The same for every kind. */
export function finishTexture(): THREE.Texture {
  const made = new THREE.DataTexture(new Uint8Array(CELLS.flatMap((cell) => [0, Math.round(FINISH[cell][0] * 255), Math.round(FINISH[cell][1] * 255), 255])), CELLS.length, 1);
  made.needsUpdate = true;
  return made;
}
