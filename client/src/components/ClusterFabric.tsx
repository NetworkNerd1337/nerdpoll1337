import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Link } from "react-router-dom";
import { NODE_STATE, onlineText } from "../lib/cluster";
import {
  alongArc,
  arcPath,
  bounds,
  boxFaces,
  cameraFor,
  clamp,
  DAIS,
  fabricOf,
  floorRing,
  HOME,
  homePitch,
  KIND_NAME,
  linkArc,
  linkLook,
  markRect,
  nameOf,
  pickAt,
  PITCH,
  placeCards,
  placeNodes,
  SIZE,
  troubles,
  whatOf,
  ZOOM,
  type Arc,
  type Camera,
  type CardAsk,
  type CardSide,
  type Fabric,
  type FabricKind,
  type FabricLink,
  type FabricNode,
  type LinkLook,
  type Point,
  type Rect,
  type Spot,
  type Stage,
  type View,
} from "../lib/fabric";
import type { FabricScene, ScenePicture } from "../lib/fabricScene";
import type { ClusterStatus } from "../lib/types";
import { FabricSwatch, FrontArt } from "./FabricMarks";
import { Dash, When } from "./ui";

const REMEMBERED = "nerdpoll.fabric";
/** `spare` is null until someone chooses: the paths to the HA master then show while they are few enough to follow. */
type Remembered = { flat: boolean; spare: boolean | null; still: boolean };
const MANY = 12;

function remembered(): Remembered {
  try {
    const value = JSON.parse(localStorage.getItem(REMEMBERED) ?? "{}") as Partial<Remembered>;
    return { flat: value.flat === true, spare: typeof value.spare === "boolean" ? value.spare : null, still: value.still === true };
  } catch {
    return { flat: false, spare: null, still: false };
  }
}

const STATE_CLASS: Record<FabricNode["state"], string> = { online: "ok", offline: "bad", version: "warn", away: "warn", unknown: "none" };
const stateText = (node: FabricNode): string => (node.state === "unknown" ? "Not known" : NODE_STATE[node.state].label);
const statePill = (node: FabricNode): string => (node.state === "unknown" ? "" : NODE_STATE[node.state].pill);

type Drawn = { node: FabricNode; faces: Point[][]; rect: Rect; depth: number };
type Turn = Omit<View, "flat">;

/** The cluster as an interactive picture (#315): its nodes as devices, and each connection as it is now. */
export function ClusterFabric({ status }: { status: ClusterStatus }) {
  const fabric = useMemo(() => fabricOf(status), [status]);
  const [kept, setKept] = useState(remembered);
  const [view, setView] = useState<Omit<View, "flat">>(HOME);
  const [chosen, setChosen] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  /** This browser cannot draw the 3-D view: no WebGL, or its file did not arrive. */
  const [without, setWithout] = useState(false);
  const flat = kept.flat || without;
  const frame = useRef<HTMLDivElement>(null);

  const keep = (change: Partial<Remembered>) => {
    const next = { ...kept, ...change };
    setKept(next);
    try {
      localStorage.setItem(REMEMBERED, JSON.stringify(next));
    } catch {
      // Storage can be blocked. It still counts until the page is loaded again.
    }
  };
  useEffect(() => {
    const onChange = () => setFull(document.fullscreenElement !== null && document.fullscreenElement === frame.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const zoom = useCallback((factor: number) => setView((now) => ({ ...now, zoom: clamp(now.zoom * factor, ZOOM.min, ZOOM.max) })), []);
  // A node that left takes its place in the panel with it.
  const picked = chosen !== null && (fabric.nodes.some((node) => node.id === chosen) || fabric.links.some((link) => link.id === chosen)) ? chosen : null;
  const spare = kept.spare ?? fabric.nodes.length <= MANY;
  const hasSpare = fabric.links.some((link) => link.kind === "spare");

  return (
    <div className={`fabric${kept.still ? " fabric-still" : ""}`} ref={frame}>
      <div className="fabric-bar-top">
        <div className="fabric-views" role="group" aria-label="View">
          {[false, true].map((each) => (
            <button key={String(each)} type="button" className="btn btn-small" aria-pressed={flat === each} disabled={!each && without} onClick={() => (keep({ flat: each }), setView(HOME))}>
              {each ? "2-D view" : "3-D view"}
            </button>
          ))}
        </div>
        <div className="fabric-views">
          <button type="button" className="btn btn-small" onClick={() => zoom(1 / 1.25)} aria-label="Zoom out">
            −
          </button>
          <button type="button" className="btn btn-small" onClick={() => zoom(1.25)} aria-label="Zoom in">
            +
          </button>
          <button type="button" className="btn btn-small" onClick={() => setView(HOME)}>
            Reset view
          </button>
          {typeof document !== "undefined" && document.fullscreenEnabled ? (
            <button type="button" className="btn btn-small" onClick={() => void (full ? document.exitFullscreen() : frame.current?.requestFullscreen())}>
              {full ? "Leave full screen" : "Full screen"}
            </button>
          ) : null}
        </div>
        <div className="fabric-shows">
          {hasSpare ? (
            <label className="check">
              <input type="checkbox" checked={spare} onChange={(event) => keep({ spare: event.target.checked })} />
              <span>Paths to the HA master</span>
            </label>
          ) : null}
          <label className="check">
            <input type="checkbox" checked={!kept.still} onChange={(event) => keep({ still: !event.target.checked })} />
            <span>Movement</span>
          </label>
        </div>
      </div>
      <div className="fabric-body">
        <FabricStage fabric={fabric} ha={status.ha} goal={view} flat={flat} without={without} still={kept.still} spare={spare} chosen={picked} onChoose={setChosen} onView={setView} onZoom={zoom} onWithout={() => setWithout(true)} />
        <FabricPanel fabric={fabric} status={status} chosen={picked} onChoose={setChosen} />
      </div>
    </div>
  );
}

function useStage() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0, rem: 16 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight, rem: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16 });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  return { ref, size };
}

const REDUCED = "(prefers-reduced-motion: reduce)";
function useReduced(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia?.(REDUCED).matches ?? false);
  useEffect(() => {
    const query = window.matchMedia?.(REDUCED);
    const onChange = () => setReduced(query.matches);
    query?.addEventListener("change", onChange);
    return () => query?.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

/** The view on its way to where it was sent: it glides there, or is there at once. */
function useGlide(goal: Turn, atOnce: boolean): Turn {
  const [, draw] = useReducer((times: number) => times + 1, 0);
  const here = useRef(goal);
  if (atOnce) here.current = goal;
  useEffect(() => {
    if (atOnce) return;
    let last = performance.now();
    let frame = 0;
    const step = (time: number) => {
      const share = 1 - Math.exp(-Math.min(0.1, Math.max(0, time - last) / 1000) * 11);
      last = time;
      const next = { ...here.current };
      // The short way round after a few turns.
      next.yaw -= Math.round((next.yaw - goal.yaw) / (2 * Math.PI)) * 2 * Math.PI;
      let there = true;
      for (const key of ["yaw", "pitch", "zoom", "panX", "panY"] as const) {
        const gap = goal[key] - next[key];
        const close = Math.abs(gap) < (key.startsWith("pan") ? 0.3 : 0.0008);
        next[key] = close ? goal[key] : next[key] + gap * share;
        there &&= close;
      }
      here.current = there ? goal : next;
      // In this frame, not the next one: the name cards and the scene move together.
      flushSync(draw);
      if (!there) frame = requestAnimationFrame(step);
    };
    if (here.current !== goal) frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [goal, atOnce]);
  return here.current;
}

/** Past this many nodes, and on a stage this narrow, a name card has one line. */
const SHORT_CARDS = 14;
const NARROW = 34;

function FabricStage({
  fabric,
  ha,
  goal,
  flat,
  without,
  still,
  spare,
  chosen,
  onChoose,
  onView,
  onZoom,
  onWithout,
}: {
  fabric: Fabric;
  ha: ClusterStatus["ha"];
  goal: Turn;
  flat: boolean;
  without: boolean;
  still: boolean;
  spare: boolean;
  chosen: string | null;
  onChoose: (id: string | null) => void;
  onView: (change: (now: Turn) => Turn) => void;
  onZoom: (factor: number) => void;
  onWithout: () => void;
}) {
  const { ref, size } = useStage();
  const [over, setOver] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const sides = useRef<Map<string, CardSide>>(new Map());
  const [slow, setSlow] = useState(false);
  const calm = useReduced() || still || slow;
  const view: View = { ...useGlide(goal, dragging || calm), flat };

  // Only a node that joins, leaves, or changes its name or kind moves anything.
  const shape = fabric.nodes.map((node) => `${node.id} ${node.kind} ${node.name}`).join("\n");
  const spots = useMemo(() => placeNodes(fabric.nodes), [shape]);
  const camera = cameraFor(fabric.nodes, spots, size, view);

  const drawn: Drawn[] = fabric.nodes.map((node) => {
    const spot = spots.get(node.id)!;
    const faces = flat ? [] : boxFaces(camera, spot, SIZE[node.kind], node.kind === "master" || node.kind === "standby" ? DAIS : 0);
    return { node, faces, rect: flat ? markRect(camera, spot, node.kind) : bounds(faces.flat()), depth: camera.depth({ x: spot.x, y: 0, z: spot.z }) };
  });
  const links = useMemo(
    () =>
      fabric.links
        .filter((link) => spare || link.kind !== "spare" || link.id === chosen)
        .flatMap((link) => {
          const [from, to] = [link.from, link.to].map((id) => fabric.nodes.find((node) => node.id === id));
          if (!from || !to) return [];
          return [{ link, look: linkLook(link, fabric, ha), arc: linkArc({ spot: spots.get(from.id)!, kind: from.kind }, { spot: spots.get(to.id)!, kind: to.kind }, flat) }];
        }),
    [fabric, ha, spare, chosen, spots, flat],
  );

  // What belongs to the chosen node or connection stays bright, and the rest steps back.
  const mark = chosen ?? over;
  const markedLink = fabric.links.find((link) => link.id === mark);
  const near = useMemo(
    () => new Set<string>(mark ? [mark, ...(markedLink ? [markedLink.from, markedLink.to] : fabric.links.filter((link) => link.from === mark || link.to === mark).flatMap((link) => [link.id, link.from, link.to]))] : []),
    [mark, markedLink, fabric],
  );
  const faded = (id: string) => (chosen !== null && !near.has(id) ? " fabric-faded" : "");

  const narrow = size.width < NARROW * size.rem;
  const short = narrow || fabric.nodes.length > SHORT_CARDS;
  const asks: CardAsk[] = drawn.map(({ node, rect, depth }) => {
    const name = node.name.length * 0.54;
    const wide = clamp(Math.max(name, short ? 0 : node.note.length * 0.46) + 2.7, 5, narrow ? 8.5 : 14);
    const master = node.kind === "master" || node.kind === "standby";
    return { id: node.id, device: rect, w: wide * size.rem, h: (short ? 1.85 : 2.95) * size.rem, prefer: master || (!flat && depth < 0) ? "above" : "below", rank: node.id === chosen ? 0 : master ? 1 : node.state !== "online" ? 2 : 3 };
  });
  const cards = placeCards(asks, size, sides.current);
  sides.current = new Map([...cards].map(([id, { side }]) => [id, side]));

  // Drag to turn, or to move the 2-D view; two fingers to zoom. A press that does not move chooses what is under it.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const press = useRef<{ x: number; y: number; target: string | null; moved: boolean } | null>(null);
  /** How fast the last movement was, in pixels a millisecond, and when. */
  const speed = useRef({ x: 0, y: 0, at: 0 });
  const apart = () => {
    const [a, b] = [...pointers.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  const first = homePitch(fabric.nodes.length, size);
  const move = (dx: number, dy: number) => onView((now) => (flat ? { ...now, panX: now.panX + dx, panY: now.panY + dy } : { ...now, yaw: now.yaw - dx * 0.008, pitch: clamp(now.pitch + dy * 0.006, PITCH.min - first, PITCH.max - first) }));
  const under = (event: ReactPointerEvent<HTMLDivElement>): string | null => {
    if (flat) return (event.target as Element).closest("[data-id]")?.getAttribute("data-id") ?? null;
    const edge = event.currentTarget.getBoundingClientRect();
    return pickAt(camera, { x: event.clientX - edge.left, y: event.clientY - edge.top }, drawn.map(({ node, faces, depth }) => ({ id: node.id, faces, depth })), links.map(({ link, arc }) => ({ id: link.id, arc })));
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    event.currentTarget.setPointerCapture(event.pointerId);
    if (pointers.current.size === 1) press.current = { x: event.clientX, y: event.clientY, target: under(event), moved: false };
    else if (press.current) press.current.moved = true;
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const last = pointers.current.get(event.pointerId);
    if (!last || !press.current) return setOver(under(event));
    if (!press.current.moved && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) < 4) return;
    press.current.moved = true;
    setDragging(true);
    const before = apart();
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) {
      const now = apart();
      if (before > 0 && now > 0) onZoom(now / before);
    } else if (event.shiftKey) onView((now) => ({ ...now, panX: now.panX + event.clientX - last.x, panY: now.panY + event.clientY - last.y }));
    else {
      const [dx, dy, passed] = [event.clientX - last.x, event.clientY - last.y, Math.max(1, event.timeStamp - speed.current.at)];
      speed.current = { x: dx / passed, y: dy / passed, at: event.timeStamp };
      move(dx, dy);
    }
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(event.pointerId) || pointers.current.size > 0) return;
    if (press.current && !press.current.moved && event.type === "pointerup") onChoose(press.current.target);
    // Let go while it still turns, and it comes to rest by itself.
    if (press.current?.moved && !flat && !calm && event.timeStamp - speed.current.at < 60) move(clamp(speed.current.x, -2, 2) * 90, clamp(speed.current.y, -2, 2) * 90);
    press.current = null;
    setDragging(false);
  };
  // Ctrl or ⌘ with the wheel zooms, which is also how a trackpad's pinch arrives. The wheel alone scrolls the page.
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      onZoom(Math.exp(-clamp(event.deltaY, -60, 60) * 0.006));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [ref, onZoom]);
  const onKeyDown = (event: ReactKeyboardEvent) => {
    const keys: Record<string, () => void> = {
      ArrowLeft: () => move(-24, 0),
      ArrowRight: () => move(24, 0),
      ArrowUp: () => move(0, -24),
      ArrowDown: () => move(0, 24),
      "+": () => onZoom(1.25),
      "=": () => onZoom(1.25),
      "-": () => onZoom(1 / 1.25),
      "0": () => onView(() => HOME),
      Escape: () => onChoose(null),
    };
    const act = event.ctrlKey || event.metaKey || event.altKey ? undefined : keys[event.key];
    if (!act) return;
    event.preventDefault();
    act();
  };

  const stateOf = (id: string) => `${faded(id)}${near.has(id) ? " fabric-near" : ""}`;
  const unit = Math.round(camera.unit / view.zoom);
  // Kept once it is there, so that changing between the views takes no time.
  const [three, setThree] = useState(!flat);
  if (!flat && !three) setThree(true);
  const picture = useMemo(
    (): ScenePicture => ({
      nodes: fabric.nodes.map((node) => ({ id: node.id, kind: node.kind, state: node.state, busy: node.jobs > 0, spot: spots.get(node.id)! })),
      cables: links.map(({ link, look, arc }) => ({ id: link.id, copy: link.kind === "copy", tone: look.tone, moving: look.moving, arc })),
      chosen,
      near,
      unit,
    }),
    [fabric, spots, links, chosen, near, unit],
  );

  return (
    <div
      ref={ref}
      className={`fabric-stage${dragging ? " fabric-dragging" : ""}`}
      role="group"
      tabIndex={0}
      aria-label={`The nodes and their connections, in ${flat ? "2-D" : "3-D"}. Use the arrow keys to ${flat ? "move" : "turn"} it, + and − to zoom, and 0 to reset it. Tab to a node and press Enter to see its details and connections beside the picture.`}
      onKeyDown={onKeyDown}
    >
      {size.width > 0 ? (
        <>
          <div className={`fabric-surface${over ? " fabric-surface-over" : ""}`} aria-hidden="true" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onPointerLeave={() => setOver(null)}>
            {three && !without ? <FabricCanvas shown={!flat} picture={picture} camera={camera} stage={size} moving={!calm} onSlow={setSlow} onWithout={onWithout} /> : null}
            <svg width={size.width} height={size.height} focusable="false">
              {flat ? (
                <>
                  <defs>
                    <radialGradient id="fabric-floor">
                      <stop className="fabric-floor-in" offset="0" />
                      <stop className="fabric-floor-out" offset="1" />
                    </radialGradient>
                    <radialGradient id="fabric-under">
                      <stop className="fabric-under-in" offset="0.15" />
                      <stop className="fabric-under-out" offset="1" />
                    </radialGradient>
                    <linearGradient id="fabric-gloss" x1="0" y1="0" x2="0.35" y2="1">
                      <stop className="fabric-gloss-in" offset="0" />
                      <stop className="fabric-gloss-out" offset="0.6" />
                    </linearGradient>
                  </defs>
                  <Floor camera={camera} spots={spots} />
                  {links.map((each) => (
                    <Wire key={each.link.id} {...each} camera={camera} state={stateOf(each.link.id)} />
                  ))}
                  {drawn.map(({ node, rect }) => (
                    <Device key={node.id} node={node} rect={rect} state={stateOf(node.id)} chosen={node.id === chosen} />
                  ))}
                </>
              ) : (
                links.map(({ link, look, arc }) => (
                  <g key={link.id} className={`fabric-tone-${look.tone}${stateOf(link.id)}`}>
                    <Sign tone={look.tone} at={camera.at(alongArc(arc, 0.5))} />
                  </g>
                ))
              )}
            </svg>
          </div>
          <ul className="fabric-cards" aria-label="Nodes in the picture">
            {drawn.map(({ node, rect }) => {
              const card = cards.get(node.id);
              const ask = asks.find((each) => each.id === node.id)!;
              // One without room is a dot on its device, and opens over the others when it is chosen or reached with Tab.
              const at = card ?? { x: clamp(rect.x + rect.w / 2 - 9, 2, size.width - 20), y: clamp(rect.y - 12, 2, size.height - 20) };
              return (
                <li key={node.id} style={{ transform: `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)` }}>
                  <button
                    type="button"
                    className={`fabric-card fabric-${node.kind} fabric-is-${STATE_CLASS[node.state]}${card ? "" : " fabric-dot"}${short ? " fabric-card-short" : ""}${faded(node.id)}`}
                    style={card ? { width: ask.w, height: ask.h } : undefined}
                    aria-pressed={node.id === chosen}
                    aria-label={`${node.name}, ${whatOf(node)}, ${stateText(node)}`}
                    onClick={() => onChoose(node.id === chosen ? null : node.id)}
                    onPointerEnter={() => setOver(node.id)}
                    onPointerLeave={() => setOver(null)}
                  >
                    <span className="fabric-card-dot" />
                    <span className="fabric-card-text">
                      <strong>{node.name}</strong>
                      {short ? null : <span>{node.note}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="fabric-hint small muted">
            {without ? "This browser cannot draw the 3-D view. " : ""}
            {flat ? "Drag to move" : "Drag to turn"}
            {narrow ? ", pinch to zoom." : ". Ctrl or ⌘ and scroll, or pinch, to zoom."}
          </p>
        </>
      ) : null}
    </div>
  );
}

/** The 3-D view: a canvas that three.js draws on. Its file is loaded when this shows for the first time. */
function FabricCanvas({ shown, picture, camera, stage, moving, onSlow, onWithout }: { shown: boolean; picture: ScenePicture; camera: Camera; stage: Stage; moving: boolean; onSlow: (slow: boolean) => void; onWithout: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [scene, setScene] = useState<FabricScene | null>(null);
  /** The browser can take the drawing back, after sleep for one. Then it starts again on a new canvas, twice at most. */
  const [attempt, setAttempt] = useState(0);
  const fail = useRef(onWithout);
  fail.current = onWithout;
  useEffect(() => {
    if (attempt > 2) return fail.current();
    let made: FabricScene | null = null;
    let gone = false;
    import("../lib/fabricScene")
      .then(({ mountFabric }) => {
        if (gone || !canvas.current) return;
        made = mountFabric(canvas.current, () => setAttempt((now) => now + 1));
        setScene(made);
        onSlow(made.slow);
      })
      .catch(() => (gone ? undefined : fail.current()));
    return () => {
      gone = true;
      setScene(null);
      made?.dispose();
    };
  }, [attempt, onSlow]);
  useLayoutEffect(() => (shown ? scene?.look(camera, stage) : undefined));
  useLayoutEffect(() => (shown ? scene?.set(picture) : undefined), [scene, shown, picture]);
  useEffect(() => scene?.move(moving && shown), [scene, shown, moving]);
  return <canvas key={attempt} ref={canvas} className={`fabric-canvas${scene && shown ? " fabric-canvas-ready" : ""}`} />;
}

const SPOKES = 24;

/** The floor of the 2-D view: rings and spokes around the masters. */
function Floor({ camera, spots }: { camera: Camera; spots: Map<string, Spot> }) {
  const reach = Math.max(3.4, ...[...spots.values()].map((spot) => Math.hypot(spot.x, spot.z))) + 1.7;
  const count = Math.max(3, Math.round(reach / 1.7));
  const middle = { x: 0, z: 0 };
  return (
    <g className="fabric-ground">
      <path className="fabric-floor" d={floorRing(camera, middle, reach)} />
      {Array.from({ length: SPOKES }, (_, at) => {
        const angle = (at / SPOKES) * 2 * Math.PI;
        const [a, b] = [reach * 0.18, reach].map((far) => camera.at({ x: Math.sin(angle) * far, y: 0, z: Math.cos(angle) * far })) as [Point, Point];
        return <line key={at} className="fabric-spoke" x1={a.x} y1={a.y} x2={b.x} y2={b.y} />;
      })}
      {Array.from({ length: count }, (_, at) => (
        <path key={at} className="fabric-ring" d={floorRing(camera, middle, (reach * (at + 1)) / count)} opacity={1 - (at / count) * 0.65} />
      ))}
    </g>
  );
}

/** One node in the 2-D view: its front, and what says how it is. */
function Device({ node, rect, state, chosen }: { node: FabricNode; rect: Rect; state: string; chosen: boolean }) {
  const [w, h] = [SIZE[node.kind].w * 100, SIZE[node.kind].h * 100];
  return (
    <g className={`fabric-device fabric-${node.kind} fabric-is-${STATE_CLASS[node.state]}${node.state === "online" ? " fabric-live" : ""}${state}`} data-id={node.id} transform={`translate(${rect.x} ${rect.y}) scale(${rect.w / w})`}>
      <ellipse className="fabric-under" cx={w / 2} cy={h + 3} rx={w * 0.62} ry={13} />
      {chosen || node.state === "offline" || node.state === "version" || node.state === "away" ? <rect className={chosen ? "fabric-chosen" : "fabric-alarm"} x={-10} y={-10} width={w + 20} height={h + 20} rx={18} /> : null}
      <rect className="fabric-face-front" width={w} height={h} rx={9} />
      <FrontArt kind={node.kind} />
      <rect className="fabric-gloss" width={w} height={h} rx={9} />
    </g>
  );
}

/** What says that a connection is broken, has a problem, or is not known, beside its color and its line. */
function Sign({ tone, at }: { tone: LinkLook["tone"]; at: Point }) {
  if (tone !== "down" && tone !== "warn" && tone !== "unknown") return null;
  return (
    <g className="fabric-sign" transform={`translate(${at.x} ${at.y})`}>
      <circle r={9} />
      <path d={tone === "down" ? "M-3.4-3.4L3.4 3.4M3.4-3.4L-3.4 3.4" : tone === "warn" ? "M0-4.4V1M0 4.2V4.3" : "M-2.6-2.2C-2.6-5.6 2.8-5.4 2.6-2.2C2.5-.4 0-.3 0 1.500M0 4.4V4.500"} />
    </g>
  );
}

/** One connection in the 2-D view. */
function Wire({ link, look, arc, camera, state }: { link: FabricLink; look: LinkLook; arc: Arc; camera: Camera; state: string }) {
  const width = clamp(camera.unit * (look.tone === "spare" || look.tone === "unknown" ? 0.04 : link.kind === "copy" ? 0.085 : 0.062), 1.6, 8);
  const path = arcPath(camera, arc);
  return (
    <g className={`fabric-wire fabric-tone-${look.tone}${state}`} data-id={link.id}>
      <path className="fabric-wire-halo" d={path} strokeWidth={width + 5} />
      <path className="fabric-wire-line" d={path} strokeWidth={width} />
      {look.moving ? <path className={`fabric-flow fabric-flow-${look.moving}`} d={path} strokeWidth={width * 0.72} pathLength={100} /> : null}
      <path className="fabric-wire-hit" d={path} />
      <Sign tone={look.tone} at={camera.at(alongArc(arc, 0.5))} />
    </g>
  );
}

// --- beside the picture -------------------------------------------------------------

function FabricPanel({ fabric, status, chosen, onChoose }: { fabric: Fabric; status: ClusterStatus; chosen: string | null; onChoose: (id: string | null) => void }) {
  const node = fabric.nodes.find((each) => each.id === chosen);
  const link = fabric.links.find((each) => each.id === chosen);
  return (
    <aside className="fabric-panel" aria-label="About the picture" aria-live="polite">
      {node ? (
        <NodePanel node={node} fabric={fabric} status={status} onChoose={onChoose} />
      ) : link ? (
        <LinkPanel link={link} fabric={fabric} status={status} onChoose={onChoose} />
      ) : (
        <Overview fabric={fabric} status={status} onChoose={onChoose} />
      )}
    </aside>
  );
}

function Overview({ fabric, status, onChoose }: { fabric: Fabric; status: ClusterStatus; onChoose: (id: string) => void }) {
  const wrong = troubles(fabric, status.ha);
  const working = fabric.links.filter((link) => link.state === "up").length;
  const reads = fabric.nodes.reduce((sum, node) => sum + node.jobs, 0);
  const kinds = (["master", "standby", "slave", "agent"] as FabricKind[]).filter((kind) => fabric.nodes.some((node) => node.kind === kind));
  const tones: [string, string][] = [
    ["work", "Works for"],
    ...(fabric.links.some((link) => link.kind === "copy") ? ([["copy", "Copies"]] as [string, string][]) : []),
    ...(fabric.links.some((link) => link.kind === "spare") ? ([["spare", "Ready for a takeover"]] as [string, string][]) : []),
    ["down", "Not connected"],
  ];
  return (
    <>
      <h3>Now</h3>
      <dl className="fabric-facts">
        {status.nodes.length ? (
          <Fact label="Nodes">{onlineText(status.nodes).replace(/ nodes?/, "")}</Fact>
        ) : null}
        <Fact label="Connections">{fabric.links.length ? `${working} of ${fabric.links.length} working` : "None yet"}</Fact>
        <Fact label="Reads under way">{reads.toLocaleString()}</Fact>
      </dl>
      {wrong.length ? (
        <ul className="fabric-list" aria-label="Problems">
          {wrong.slice(0, 6).map((each) => (
            <li key={each.id}>
              <button type="button" className="fabric-row fabric-row-bad" onClick={() => onChoose(each.id)}>
                <span>{each.text}</span>
              </button>
            </li>
          ))}
          {wrong.length > 6 ? <li className="small muted">And {wrong.length - 6} more.</li> : null}
        </ul>
      ) : null}
      <h3>Legend</h3>
      <ul className="fabric-legend">
        {kinds.map((kind) => (
          <li key={kind}>
            <FabricSwatch kind={kind} />
            {KIND_NAME[kind]}
          </li>
        ))}
        {tones.map(([tone, label]) => (
          <li key={tone}>
            <svg className={`fabric-sample fabric-tone-${tone}`} viewBox="0 0 34 14" aria-hidden="true" focusable="false">
              <path className="fabric-wire-line" d="M2 7H32" strokeWidth={tone === "spare" ? 2 : 3.5} />
            </svg>
            {label}
          </li>
        ))}
      </ul>
      <p className="small muted">Choose a node or a connection to see more.</p>
    </>
  );
}

function PanelHead({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return (
    <div className="fabric-panel-head">
      {children}
      <button type="button" className="btn btn-small btn-ghost" onClick={onClose} aria-label="Back to the overview">
        ✕
      </button>
    </div>
  );
}

function NodePanel({ node, fabric, status, onChoose }: { node: FabricNode; fabric: Fabric; status: ClusterStatus; onChoose: (id: string | null) => void }) {
  const own = fabric.links.filter((link) => link.from === node.id || link.to === node.id);
  const more = node.node;
  return (
    <>
      <PanelHead onClose={() => onChoose(null)}>
        <FabricSwatch kind={node.kind} />
        <div>
          <h3>{node.name}</h3>
          <span className="small muted">
            {whatOf(node)}
            {node.self ? " · this node" : ""}
          </span>
        </div>
      </PanelHead>
      <dl className="fabric-facts">
        <Fact label="State">
          <span className={`pill ${statePill(node)}`}>{stateText(node)}</span>
        </Fact>
        {more ? (
          <>
            <Fact label={more.role === "master" ? "Address" : "Connects from"}>
              <span className="mono">{(more.role === "master" ? more.address : more.ip) || <Dash />}</span>
            </Fact>
            <Fact label="Version">
              <span className="mono">{more.version || <Dash />}</span>
            </Fact>
            {more.self ? null : (
              <Fact label="Last heard">
                <When at={more.lastSeenAt} />
              </Fact>
            )}
            {node.kind === "standby" ? null : <Fact label="Networks">{more.networks.length ? more.networks.length.toLocaleString() : "None"}</Fact>}
          </>
        ) : null}
      </dl>
      {own.length ? (
        <>
          <h3>Connections</h3>
          <ul className="fabric-list">
            {(own.length > 8 ? own.slice(0, 7) : own).map((link) => {
              const look = linkLook(link, fabric, status.ha);
              const other = link.from === node.id ? link.to : link.from;
              return (
                <li key={link.id}>
                  <button type="button" className="fabric-row" onClick={() => onChoose(link.id)}>
                    <span>{nameOf(fabric, other)}</span>
                    <span className={`pill ${look.pill}`}>{look.label}</span>
                  </button>
                </li>
              );
            })}
            {own.length > 8 ? <li className="small muted">And {own.length - 7} more.</li> : null}
          </ul>
        </>
      ) : null}
      {more ? (
        <Link className="btn btn-small" to={`/cluster/nodes/${node.id}`}>
          Everything about {node.name}
        </Link>
      ) : null}
    </>
  );
}

const LINK_TITLE: Record<FabricLink["kind"], string> = { work: "Works for", spare: "Path for a takeover", copy: "Copy of the master" };

function LinkPanel({ link, fabric, status, onChoose }: { link: FabricLink; fabric: Fabric; status: ClusterStatus; onChoose: (id: string | null) => void }) {
  const look = linkLook(link, fabric, status.ha);
  return (
    <>
      <PanelHead onClose={() => onChoose(null)}>
        <div>
          <h3>
            {nameOf(fabric, link.from)} to {nameOf(fabric, link.to)}
          </h3>
          <span className="small muted">{LINK_TITLE[link.kind]}</span>
        </div>
      </PanelHead>
      <dl className="fabric-facts">
        <Fact label="State">
          <span className={`pill ${look.pill}`}>{look.label}</span>
        </Fact>
        <Fact label="Answers in">{link.ms === null ? <Dash /> : `${link.ms.toLocaleString()} ms`}</Fact>
      </dl>
      <p className="small">{look.text}</p>
      <div className="fabric-ends">
        {[link.from, link.to].map((id) => (
          <button key={id} type="button" className="btn btn-small" onClick={() => onChoose(id)}>
            {nameOf(fabric, id)}
          </button>
        ))}
      </div>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
