import { describe, expect, it } from "vitest";
import { PerspectiveCamera, Vector3 } from "three";
import { alongArc, bounds, boxFaces, cameraFor, DAIS, DAIS_REACH, fabricOf, HOME, linkArc, linkLook, markRect, overlap, pickAt, placeCards, placeNodes, SIZE, troubles, type CardAsk, type FabricKind, type Stage } from "../src/lib/fabric";
import { modelOf } from "../src/lib/fabricDevices";
import { aim } from "../src/lib/fabricScene";
import sceneSource from "../src/lib/fabricScene.ts?raw";
import { comparisonText, eventText } from "../src/lib/cluster";
import type { ClusterLink, ClusterNode, ClusterStatus } from "../src/lib/types";
import stylesheet from "../src/index.css?raw";

const node = (id: string, change: Partial<ClusterNode> = {}): ClusterNode => ({ id, name: id, role: "slave", active: false, self: false, agent: false, state: "online", version: "1.0.0", jobs: 0, address: "", ip: "", networks: [], misses: [], clockSkewSeconds: null, lastSeenAt: null, ...change }) as ClusterNode;
const masters = [node("poller1", { role: "master", active: true, self: true }), node("poller2", { role: "master" })];
const link = (from: string, to: string, kind: ClusterLink["kind"], state: ClusterLink["state"] = "up"): ClusterLink => ({ from, to, kind, state, ms: 3 });
const ha: NonNullable<ClusterStatus["ha"]> = { autoTakeover: true, standby: "poller2", copy: "in_step", behindSeconds: 0, problem: "", takeover: null, comparison: null };
const status = (nodes: ClusterNode[], links: ClusterLink[]): ClusterStatus => ({ role: "master", nodes, links, masters: [], ha }) as unknown as ClusterStatus;
const slaves = (count: number) => Array.from({ length: count }, (_, at) => node(`branch${at + 1}`));

describe("the picture of the cluster (#315)", () => {
  it("has every node by its kind, and a slave's own view of its masters", () => {
    const fabric = fabricOf(status([...masters, node("sw1", { agent: true })], [link("sw1", "poller1", "work")]));
    expect(fabric.nodes.map((each) => each.kind)).toEqual(["master", "standby", "agent"]);
    const own = fabricOf({ role: "slave", node: { id: "s", name: "s" }, jobs: 2, masters: [{ id: "a", name: "a", address: "", active: true, state: "up", ms: 1 }, { id: "b", name: "b", address: "", active: false, state: "down", ms: null }] } as unknown as ClusterStatus);
    expect(own.nodes.map(({ id, kind, state }) => `${id} ${kind} ${state}`)).toEqual(["a master online", "b standby offline", "s slave online"]);
    expect(own.links.map(({ kind, state }) => `${kind} ${state}`)).toEqual(["work up", "spare down"]);
  });

  it("says how each connection is, and lists what is wrong once", () => {
    const nodes = [...masters, node("s1", { jobs: 3 }), node("s2", { state: "offline" }), node("s3")];
    const fabric = fabricOf(status(nodes, [link("poller1", "poller2", "copy"), link("s1", "poller1", "work"), link("s2", "poller1", "work", "down"), link("s2", "poller2", "spare", "unknown"), link("s3", "poller2", "spare", "down")]));
    expect(fabric.links.map((each) => linkLook(each, fabric, ha).tone)).toEqual(["copy", "work", "down", "unknown", "down"]);
    expect(linkLook(fabric.links[1]!, fabric, ha).moving).toBe("fast");
    expect(linkLook(fabric.links[0]!, fabric, { ...ha, copy: "behind", behindSeconds: 300 })).toMatchObject({ tone: "warn", label: "5 minutes behind" });
    // The offline slave's broken connection is not a second problem.
    expect(troubles(fabric, ha).map((each) => each.text)).toEqual(["s2: offline", "s3 to poller2: not connected"]);
  });

  it("stands every node apart, and leaves each master where it was after a takeover", () => {
    for (const count of [0, 1, 3, 5, 6, 12, 40]) {
      const nodes = fabricOf(status([...masters, ...slaves(count)], [])).nodes;
      const spots = [...placeNodes(nodes).values()];
      expect(spots).toHaveLength(count + 2);
      for (const [at, a] of spots.entries()) for (const b of spots.slice(at + 1)) expect(Math.hypot(a.x - b.x, a.z - b.z), `${count} slaves`).toBeGreaterThan(1.9);
      const after = nodes.map((each) => ({ ...each, kind: (each.kind === "master" ? "standby" : each.kind === "standby" ? "master" : each.kind) as FabricKind }));
      expect(placeNodes(after)).toEqual(placeNodes(nodes));
    }
  });

  const stages: Stage[] = [{ width: 1000, height: 600 }, { width: 720, height: 600 }, { width: 318, height: 384 }];
  it("no name card covers another, and every device is in view, however many nodes there are and wherever it is turned", () => {
    for (const stage of stages) for (const count of [1, 3, 12, 40]) for (const flat of [false, true]) for (const yaw of flat ? [0] : [0, 0.9, 2.4, -1.6]) {
      const { nodes } = fabricOf(status([...masters, ...slaves(count)], []));
      const spots = placeNodes(nodes);
      const camera = cameraFor(nodes, spots, stage, { ...HOME, flat, yaw });
      const devices = nodes.map(({ id, kind }) => (flat ? markRect(camera, spots.get(id)!, kind) : bounds(boxFaces(camera, spots.get(id)!, SIZE[kind], kind === "master" || kind === "standby" ? DAIS : 0).flat())));
      const what = `${count} slaves, ${stage.width} wide, ${flat ? "2-D" : `3-D at ${yaw}`}`;
      if (yaw === 0) for (const box of devices) expect(box.x >= 0 && box.y >= 0 && box.x + box.w <= stage.width && box.y + box.h <= stage.height, what).toBe(true);
      const asks = nodes.map(({ id }, at): CardAsk => ({ id, device: devices[at]!, w: 120, h: count > 8 ? 30 : 47, prefer: "below", rank: at }));
      const cards = [...placeCards(asks, stage)].map(([id, { x, y }]) => ({ id, x, y, w: 120, h: asks.find((ask) => ask.id === id)!.h }));
      if (yaw === 0 && stage.width > 700 && count <= 3) expect(cards, what).toHaveLength(nodes.length);
      for (const [at, a] of cards.entries()) {
        expect(a.x >= 0 && a.y >= 0 && a.x + a.w <= stage.width && a.y + a.h <= stage.height, what).toBe(true);
        for (const b of cards.slice(at + 1)) expect(overlap(a, b), `${what}: ${a.id} and ${b.id}`).toBe(0);
      }
    }
  });

  const { nodes: some } = fabricOf(status([...masters, ...slaves(2)], []));
  const spots = placeNodes(some);
  const [wide] = stages as [Stage];

  it("sees at most three sides of a device, and draws connections with real numbers", () => {
    for (let turn = 0; turn < 12; turn += 1) {
      const camera = cameraFor(some, spots, wide, { ...HOME, flat: false, yaw: (turn * Math.PI) / 6 });
      const sides = boxFaces(camera, spots.get("branch1")!, SIZE.slave);
      expect(sides.length).toBeGreaterThan(1);
      expect(sides.length).toBeLessThanOrEqual(3);
    }
    for (const flat of [false, true]) {
      const arc = linkArc({ spot: spots.get("branch1")!, kind: "slave" }, { spot: spots.get("poller1")!, kind: "master" }, flat);
      expect(alongArc(arc, 0)).toEqual(arc.from);
      expect(alongArc(arc, 1)).toEqual(arc.to);
      expect(Object.values(alongArc(arc, 0.5)).every(Number.isFinite)).toBe(true);
    }
  });

  it("three.js sees every point where the name cards and the pointer expect it (#321)", () => {
    for (const stage of stages) for (const change of [{}, { yaw: 1.1, pitch: 0.2 }, { zoom: 2.2, panX: 80, panY: -40, yaw: -2 }]) {
      const camera = cameraFor(some, spots, stage, { ...HOME, flat: false, ...change });
      const eye = new PerspectiveCamera();
      aim(eye, camera, stage);
      eye.updateMatrixWorld();
      for (const point of [{ x: 0, y: 0, z: 0 }, { x: 3, y: 1.4, z: -2 }, { x: -4, y: 0.3, z: 4 }]) {
        const seen = new Vector3(point.x, point.y, point.z).project(eye);
        const drawn = camera.at(point);
        expect(((seen.x + 1) / 2) * stage.width).toBeCloseTo(drawn.x, 1);
        expect(((1 - seen.y) / 2) * stage.height).toBeCloseTo(drawn.y, 1);
      }
    }
  });

  it("finds the nearest device under the pointer, then a cable beside it, then nothing", () => {
    const camera = cameraFor(some, spots, wide, { ...HOME, flat: false });
    const devices = some.map(({ id, kind }) => ({ id, faces: boxFaces(camera, spots.get(id)!, SIZE[kind]), depth: camera.depth({ ...spots.get(id)!, y: 0 }) }));
    const arc = linkArc({ spot: spots.get("branch1")!, kind: "slave" }, { spot: spots.get("poller1")!, kind: "master" }, false);
    const pick = (point: { x: number; y: number }) => pickAt(camera, point, devices, [{ id: "cable", arc }]);
    for (const { id, kind } of some) expect(pick(camera.at({ ...spots.get(id)!, y: SIZE[kind].h / 2 }))).toBe(id);
    const beside = camera.at(alongArc(arc, 0.4));
    expect(pick({ x: beside.x + 3, y: beside.y })).toBe("cable");
    expect(pick({ x: 2, y: 2 })).toBeNull();
    // One in front of another gets the press.
    expect(pickAt(camera, camera.at({ x: 0, y: 0.5, z: 0 }), [{ id: "behind", faces: boxFaces(camera, { x: 0, z: 0 }, SIZE.master), depth: 0 }, { id: "front", faces: boxFaces(camera, { x: 0, z: 0 }, SIZE.master), depth: 1 }], [])).toBe("front");
  });

  it("models each device within the room it is given", () => {
    for (const kind of ["master", "standby", "slave", "agent"] as FabricKind[]) {
      const at = modelOf(kind).getAttribute("position").array;
      const reach = (axis: number, pick: (...values: number[]) => number) => Array.from({ length: at.length / 3 }, (_, index) => at[index * 3 + axis]!).reduce((a, b) => pick(a, b));
      const raised = kind === "master" || kind === "standby";
      const side = raised ? (Math.hypot(SIZE[kind].w, SIZE[kind].d) / 2) * DAIS_REACH : SIZE[kind].w / 2;
      expect(reach(1, Math.min), kind).toBeGreaterThan(-0.001);
      expect(reach(1, Math.max), kind).toBeLessThan(SIZE[kind].h + (raised ? DAIS : 0) + 0.03);
      expect(Math.max(reach(0, Math.max), -reach(0, Math.min)), kind).toBeLessThan(side + 0.05);
    }
  });
});

describe("contrast of the picture, in both themes", () => {
  const themes = [...stylesheet.matchAll(/^(?::root|html\[data-theme="dark"\]) \{([^}]*)\}/gm)].map((match) => match[1]!);
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (high + 0.05) / (low + 0.05);
  };
  it.each([["light", 0], ["dark", 1]] as const)("%s: devices, connections, and words stand out", (_name, at) => {
    const color = (name: string) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(themes[at]!)![1]!;
    for (const ground of ["bg-elevated", "bg-muted"]) {
      for (const drawn of ["fabric-master", "fabric-standby", "fabric-slave", "fabric-agent", "danger", "warn"]) expect(contrast(color(drawn), color(ground)), `${drawn} on ${ground}`).toBeGreaterThan(3);
      for (const words of ["ink", "ink-soft"]) expect(contrast(color(words), color(ground)), `${words} on ${ground}`).toBeGreaterThan(4.5);
    }
  });
});

describe("the scene's colors", () => {
  it("are all in both themes, as the six digits it can mix", () => {
    const names = [...sceneSource.matchAll(/read\("([a-z-]+)"\)/g)].map((match) => match[1]!).filter((name) => name !== "fabric-body");
    expect(names.length).toBeGreaterThan(12);
    const themes = [...stylesheet.matchAll(/^(?::root|html\[data-theme="dark"\]) \{([^}]*)\}/gm)].map((match) => match[1]!);
    for (const theme of themes.slice(0, 2)) for (const name of names) expect(theme, name).toMatch(new RegExp(`--${name}: #[0-9a-f]{6};`));
  });
});

describe("the copies and the history, in words", () => {
  it("says what a comparison found", () => {
    const found = { running: false, at: "2026-01-01T00:00:00Z", tables: 80, rows: 1200, differ: [], problem: "" };
    expect(comparisonText(found, "poller2")).toEqual({ kind: "ok", text: "The copies are the same: 1,200 rows in 80 tables." });
    expect(comparisonText({ ...found, differ: [{ table: "devices", here: 2, there: 1 }] }, "poller2")).toEqual({ kind: "warn", text: "The copies differ in 1 of 80 tables." });
    expect(comparisonText({ ...found, running: true }, "poller2").kind).toBe("busy");
    expect(comparisonText({ ...found, problem: "poller2 did not answer." }, "poller2")).toEqual({ kind: "warn", text: "poller2 did not answer." });
  });
  it("has words for each event, and marks a comparison that found a difference", () => {
    expect(eventText({ kind: "offline", detail: "" })).toEqual({ label: "Stopped answering", tone: "bad" });
    expect(eventText({ kind: "compared", detail: "Different in devices" }).tone).toBe("warn");
  });
});
