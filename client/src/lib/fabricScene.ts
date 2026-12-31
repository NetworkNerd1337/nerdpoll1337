/**
 * The 3-D view of the cluster (#321), drawn with three.js: lit devices that stand on a floor and are reflected in it,
 * and cables between them. ClusterFabric.tsx loads this file only when the 3-D view opens, so no other page carries the
 * library.
 *
 * It decides nothing. fabric.ts says where everything stands and where the camera is, and the component says what is
 * chosen. That way the name cards, which are HTML, and what is under the pointer always agree with the picture.
 */
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { alongArc, clamp, DAIS_REACH, EMBLEM, SIZE, TURN, type Arc, type Camera, type FabricKind, type FabricState, type LinkLook, type Spot, type Stage, type Tone } from "./fabric";
import { finishTexture, makeSkin, mix, modelOf, SCOPE, type FabricTheme, type Lit, type Skin } from "./fabricDevices";

export type SceneNode = { id: string; kind: FabricKind; state: FabricState; busy: boolean; spot: Spot };
export type SceneCable = { id: string; copy: boolean; tone: Tone; moving: LinkLook["moving"]; arc: Arc };
export type ScenePicture = {
  nodes: SceneNode[];
  cables: SceneCable[];
  chosen: string | null;
  /** What is chosen or under the pointer, and what belongs to it. */
  near: ReadonlySet<string>;
  /** Whole pixels to one unit before anyone zooms: a cable is never thinner than a line. */
  unit: number;
};
export type FabricScene = {
  /** The processor draws, not a graphics card: then nothing moves by itself, and a picture is drawn only when something changed. */
  slow: boolean;
  set: (picture: ScenePicture) => void;
  look: (camera: Camera, stage: Stage) => void;
  move: (on: boolean) => void;
  dispose: () => void;
};

const FADED = 0.22;
/** Between two pictures while only the lights move: enough for that, and easy on a laptop's battery. */
const CALM_MS = 32;
/** The same on a computer that draws slowly, such as one without a graphics card. */
const SLOW_MS = 240;

function readTheme(): FabricTheme {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => style.getPropertyValue(`--${name}`).trim();
  return {
    master: read("fabric-master"),
    standby: read("fabric-standby"),
    slave: read("fabric-slave"),
    agent: read("fabric-agent"),
    shade: read("fabric-shade"),
    etch: read("fabric-etch"),
    screen: read("fabric-screen"),
    glow: read("fabric-glow"),
    bg: read("bg-elevated"),
    ground: read("bg-muted"),
    ink: read("ink-soft"),
    accent: read("accent"),
    peach: read("peach"),
    danger: read("danger"),
    warn: read("warn"),
    body: parseFloat(read("fabric-body")) / 100,
    dark: document.documentElement.getAttribute("data-theme") === "dark",
  };
}

const wireColor = (tone: Tone, theme: FabricTheme): string => ({ work: theme.slave, copy: theme.standby, spare: theme.ink, unknown: theme.ink, warn: theme.warn, down: theme.danger })[tone];
const litOf = (state: FabricState): Lit => (state === "online" ? "live" : state === "offline" || state === "unknown" ? "off" : "warn");
const radiusOf = (kind: FabricKind): number => Math.hypot(SIZE[kind].w, SIZE[kind].d) / 2;
const isMaster = (kind: FabricKind): boolean => kind === "master" || kind === "standby";
const raised = (kind: FabricKind): number => radiusOf(kind) * (isMaster(kind) ? DAIS_REACH : 1);

function canvasOf(size: number, draw: (paint: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const paint = canvas.getContext("2d");
  if (paint) draw(paint);
  const made = new THREE.CanvasTexture(canvas);
  made.colorSpace = THREE.SRGBColorSpace;
  made.anisotropy = 4;
  return made;
}

/** A soft round spot, for the shade under a device and the light around it. */
const spotTexture = () =>
  canvasOf(128, (paint) => {
    const shade = paint.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [at, alpha] of [[0, 1], [0.35, 0.72], [0.7, 0.2], [1, 0]] as const) shade.addColorStop(at, `rgba(255, 255, 255, ${alpha})`);
    paint.fillStyle = shade;
    paint.fillRect(0, 0, 128, 128);
  });

const emblemTexture = (kind: FabricKind) =>
  canvasOf(256, (paint) => {
    paint.translate(128, 128);
    paint.scale(4.4, 4.4);
    paint.lineWidth = 3.4;
    paint.lineCap = paint.lineJoin = "round";
    paint.strokeStyle = "white";
    paint.stroke(new Path2D(EMBLEM[kind]));
  });

/** The floor: a plate with rings and spokes, which show which way it is turned. It ends at `edge` of the texture. */
const EDGE = 0.9;
const floorTexture = (theme: FabricTheme, reach: number) =>
  canvasOf(2048, (paint) => {
    const [middle, radius] = [1024, 1024 * EDGE];
    const plate = paint.createRadialGradient(middle, middle, 0, middle, middle, radius);
    plate.addColorStop(0, mix(theme.accent, theme.dark ? theme.ground : theme.bg, theme.dark ? 0.2 : 0.16));
    plate.addColorStop(1, mix(theme.accent, theme.ground, theme.dark ? 0.05 : 0.04));
    paint.globalAlpha = 0.85;
    paint.fillStyle = plate;
    paint.beginPath();
    paint.arc(middle, middle, radius, 0, 2 * Math.PI);
    paint.fill();
    paint.strokeStyle = mix(theme.accent, theme.ink, 0.6);
    const rings = Math.max(3, Math.round(reach / 1.7));
    for (let at = 1; at <= rings; at += 1) {
      paint.globalAlpha = at === rings ? 0.55 : 0.26 * (1 - (at / rings) * 0.5);
      paint.lineWidth = at === rings ? 5 : 2.5;
      paint.beginPath();
      paint.arc(middle, middle, (radius * at) / rings, 0, 2 * Math.PI);
      paint.stroke();
    }
    paint.lineWidth = 2;
    for (let at = 0; at < 72; at += 1) {
      const [x, y] = [Math.sin((at / 36) * Math.PI), Math.cos((at / 36) * Math.PI)];
      const spoke = at % 3 === 0;
      paint.globalAlpha = spoke ? 0.13 : 0.4;
      paint.beginPath();
      paint.moveTo(middle + x * radius * (spoke ? 0.18 : 0.975), middle + y * radius * (spoke ? 0.18 : 0.975));
      paint.lineTo(middle + x * radius, middle + y * radius);
      paint.stroke();
    }
  });

const flat = <T extends THREE.BufferGeometry>(geometry: T): T => (geometry.rotateX(-Math.PI / 2), geometry);
/** Parts of a ring on the floor. */
const arcs = (inner: number, outer: number, parts: number, share: number) => flat(mergeGeometries(Array.from({ length: parts }, (_, at) => new THREE.RingGeometry(inner, outer, Math.max(3, Math.round(72 / parts)), 1, (at / parts) * 2 * Math.PI, (share * 2 * Math.PI) / parts))));

const vec = ({ x, y, z }: { x: number; y: number; z: number }) => new THREE.Vector3(x, y, z);

/** One cable. Broken, ready, and unknown ones are in pieces of their own length, so they differ by more than color. */
function cableGeometry(arc: Arc, tone: Tone, radius: number): THREE.BufferGeometry {
  const length = Math.hypot(arc.to.x - arc.from.x, arc.to.z - arc.from.z) * 1.1;
  const pieces = (piece: number, gap: number): [number, number][] => {
    const count = Math.max(2, Math.round(length / (piece + gap)));
    return Array.from({ length: count }, (_, at) => [at / count, (at + piece / (piece + gap)) / count]);
  };
  const spans: [number, number][] =
    tone === "spare" ? pieces(0.2, 0.17) : tone === "unknown" ? pieces(0.03, 0.2) : tone === "down" ? pieces(0.34, 0.2).filter(([from, to]) => to < 0.44 || from > 0.56) : [[0, 1]];
  const parts = spans.flatMap(([t0, t1]) => {
    // The part of a quadratic curve between two of its points is one too.
    const [a, b, c] = [(1 - t0) * (1 - t1), t0 * (1 - t1) + t1 * (1 - t0), t0 * t1];
    const bend = { x: arc.from.x * a + arc.bend.x * b + arc.to.x * c, y: arc.from.y * a + arc.bend.y * b + arc.to.y * c, z: arc.from.z * a + arc.bend.z * b + arc.to.z * c };
    const [from, to] = [alongArc(arc, t0), alongArc(arc, t1)];
    const tube = new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(vec(from), vec(bend), vec(to)), Math.max(3, Math.round((t1 - t0) * 56)), radius, 10);
    return [tube, ...[from, to].map((end) => new THREE.SphereGeometry(radius, 10, 6).translate(end.x, end.y, end.z))];
  });
  // A plug at each end.
  for (const end of [arc.from, arc.to]) parts.push(new THREE.SphereGeometry(Math.max(radius * 1.9, 0.055), 16, 10).translate(end.x, end.y, end.z));
  const made = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return made;
}

type Fades = { material: THREE.Material; full: number; goal: number };
type NodeMark = {
  node: SceneNode;
  body: THREE.MeshStandardMaterial;
  shell: THREE.Mesh;
  mirror: THREE.MeshStandardMaterial;
  emblem: THREE.MeshBasicMaterial;
  glow: THREE.MeshBasicMaterial;
  sweep: THREE.Mesh | null;
  alarm: THREE.Mesh;
  ripples: THREE.Mesh[];
  fades: Fades[];
};
type CableMark = { cable: SceneCable; material: THREE.MeshStandardMaterial; fades: Fades[]; length: number };

/** Whether the name of what draws is that of a program that does a graphics card's work: Chrome's, Linux's, and Windows' own. */
function drawnByProcessor(context: WebGL2RenderingContext): boolean {
  const names = context.getExtension("WEBGL_debug_renderer_info");
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(String(context.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : context.RENDERER)));
}

/** Sets the scene's camera to see exactly what the camera of fabric.ts sees. */
export function aim(camera: THREE.PerspectiveCamera, { eye, unit }: Camera, stage: Stage): void {
  camera.fov = (2 * Math.atan(stage.height / 2 / unit / eye.far) * 180) / Math.PI;
  camera.aspect = stage.width / stage.height;
  camera.near = eye.far * 0.2;
  camera.far = eye.far * 2.5;
  camera.position.set(eye.far * Math.sin(eye.yaw) * Math.cos(eye.pitch), eye.far * Math.sin(eye.pitch), eye.far * Math.cos(eye.yaw) * Math.cos(eye.pitch));
  camera.lookAt(0, 0, 0);
  camera.setViewOffset(stage.width, stage.height, stage.width / 2 - eye.middle.x, stage.height / 2 - eye.middle.y, stage.width, stage.height);
}

/** Draws on the canvas until it is disposed of. It throws when the browser gives no WebGL. `onLost`: the browser took it back. */
export function mountFabric(canvas: HTMLCanvasElement, onLost: () => void): FabricScene {
  const wanted: WebGLContextAttributes = { alpha: true, antialias: true, stencil: true, powerPreference: "low-power" };
  // Without a graphics card the processor draws. The browser refuses the first of these then, or says so in the name.
  const best = canvas.getContext("webgl2", { ...wanted, failIfMajorPerformanceCaveat: true });
  const context = best ?? canvas.getContext("webgl2", wanted);
  if (!context) throw new Error("This browser gives no WebGL.");
  const quick = best !== null && !drawnByProcessor(context);
  const renderer = new THREE.WebGLRenderer({ canvas, context });
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  // A lit room to reflect, so that metal looks like metal. It is made here, not downloaded.
  const rooms = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const surroundings = rooms.fromScene(room, 0.04);
  scene.environment = surroundings.texture;
  room.dispose();
  rooms.dispose();
  const sun = new THREE.DirectionalLight("white", 1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(quick ? 2048 : 1024, quick ? 2048 : 1024);
  sun.shadow.radius = 5;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.03;
  const fill = new THREE.DirectionalLight("white", 1);
  fill.position.set(8, 5, 7);
  const [ground, devices, cables, beads] = [new THREE.Group(), new THREE.Group(), new THREE.Group(), new THREE.Group()];
  scene.add(sun, sun.target, fill, ground, devices, cables, beads);

  let theme = readTheme();
  let picture: ScenePicture = { nodes: [], cables: [], chosen: null, near: new Set(), unit: 1 };
  let nodeMarks: NodeMark[] = [];
  let cableMarks: CableMark[] = [];
  let flow: { mesh: THREE.InstancedMesh; of: { mark: CableMark; phase: number }[] } | null = null;

  // What each part of the picture made, thrown away when that part is built again.
  type Trash = { dispose: () => void }[];
  const bins: Record<"nodes" | "cables" | "ground" | "always", Trash> = { nodes: [], cables: [], ground: [], always: [] };
  const empty = (bin: keyof typeof bins) => bins[bin].splice(0).forEach((each) => each.dispose());
  const keep = <T extends { dispose: () => void }>(bin: keyof typeof bins, made: T): T => (bins[bin].push(made), made);

  const finish = keep("always", finishTexture());
  const spot = keep("always", spotTexture());
  const chosenLook = keep("always", new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false }));
  const hull = keep("always", new THREE.MeshBasicMaterial({ colorWrite: false, transparent: true, depthWrite: true }));
  const ring = new THREE.Mesh(keep("always", arcs(1, 1.07, 3, 0.76)), chosenLook);
  ring.renderOrder = -1;
  scene.add(ring);
  const models = new Map<FabricKind, THREE.BufferGeometry>();
  const emblems = new Map<FabricKind, THREE.Texture>();
  const once = <K, V>(map: Map<K, V>, key: K, make: () => V): V => {
    if (!map.has(key)) map.set(key, make());
    return map.get(key)!;
  };
  let skins = new Map<string, Skin>();
  const skinOf = (kind: FabricKind, lit: Lit): Skin => once(skins, `${kind} ${lit}`, () => makeSkin(kind, lit, theme));

  const setTheme = () => {
    theme = readTheme();
    for (const skin of skins.values()) skin.dispose();
    skins = new Map();
    sun.intensity = theme.dark ? 1.7 : 2.1;
    fill.intensity = theme.dark ? 0.55 : 0.5;
    scene.environmentIntensity = theme.dark ? 0.6 : 0.85;
    chosenLook.color.set(theme.accent);
  };

  const buildGround = () => {
    empty("ground");
    ground.clear();
    const reach = Math.max(3.4, ...picture.nodes.map(({ spot: { x, z } }) => Math.hypot(x, z))) + 1.7;
    const layer = (geometry: THREE.BufferGeometry, material: THREE.Material, order: number, y: number) => {
      const mesh = new THREE.Mesh(keep("ground", geometry), keep("ground", material));
      mesh.renderOrder = order;
      mesh.position.y = y;
      ground.add(mesh);
      return mesh;
    };
    // The mirror first: devices are reflected only where the floor is, and the floor then covers most of it.
    layer(flat(new THREE.CircleGeometry(reach, 96)), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, stencilWrite: true, stencilRef: 1, stencilZPass: THREE.ReplaceStencilOp }), -10, 0);
    const size = (reach / EDGE) * 2;
    layer(flat(new THREE.PlaneGeometry(size, size)), new THREE.MeshBasicMaterial({ map: keep("ground", floorTexture(theme, reach)), transparent: true, depthWrite: false, toneMapped: false }), -5, 0);
    layer(flat(new THREE.CircleGeometry(reach, 96)), new THREE.ShadowMaterial({ transparent: true, opacity: theme.dark ? 0.5 : 0.2, depthWrite: false }), -4, 0.002).receiveShadow = true;
    sun.position.set(-reach * 0.75, reach * 1.7, reach * 0.8);
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.1, far: reach * 5 });
    sun.shadow.camera.updateProjectionMatrix();
  };

  const buildNodes = () => {
    empty("nodes");
    devices.clear();
    nodeMarks = picture.nodes.map((node) => {
      const { kind } = node;
      const master = isMaster(kind);
      const around = raised(kind);
      const model = once(models, kind, () => modelOf(kind));
      const standard = (mirrored: boolean) =>
        keep("nodes", new THREE.MeshStandardMaterial({ emissive: "white", roughness: 1, roughnessMap: finish, metalness: 1, metalnessMap: finish, ...(mirrored ? { stencilWrite: true, stencilRef: 1, stencilFunc: THREE.EqualStencilFunc } : {}) }));
      const basic = (options: ConstructorParameters<typeof THREE.MeshBasicMaterial>[0]) => keep("nodes", new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false, ...options }));
      const [body, mirror] = [standard(false), standard(true)];
      const place = new THREE.Group();
      place.position.set(node.spot.x, 0, node.spot.z);
      const turned = new THREE.Group();
      turned.rotation.y = TURN;
      place.add(turned);
      devices.add(place);

      const device = new THREE.Mesh(model, body);
      device.castShadow = device.receiveShadow = true;
      const reflection = new THREE.Mesh(model, mirror);
      reflection.scale.y = -1;
      reflection.renderOrder = -8;
      // While a device is faded, only its outside shows, not the parts behind it.
      const shell = new THREE.Mesh(model, hull);
      shell.renderOrder = 1;
      device.renderOrder = 2;
      turned.add(device, reflection, shell);

      const box = SIZE[kind];
      const emblem = basic({ map: once(emblems, kind, () => emblemTexture(kind)) });
      const size = kind === "agent" ? 0.72 : 0.66;
      const lid = new THREE.Mesh(keep("nodes", flat(new THREE.PlaneGeometry(size, size))), emblem);
      lid.renderOrder = 3;
      lid.position.y = box.h + (master ? 0.14 : 0) + 0.014;
      turned.add(lid);
      let sweep: THREE.Mesh | null = null;
      if (kind === "slave") {
        sweep = new THREE.Mesh(keep("nodes", new THREE.CircleGeometry(SCOPE.r, 20, 0, 1)), basic({ side: THREE.DoubleSide }));
        sweep.position.set(SCOPE.x, SCOPE.y, SCOPE.z);
        sweep.renderOrder = 3;
        turned.add(sweep);
      }

      const onFloor = (geometry: THREE.BufferGeometry, material: THREE.Material, y: number, order: number) => {
        const mesh = new THREE.Mesh(keep("nodes", geometry), material);
        mesh.position.y = y;
        mesh.renderOrder = order;
        place.add(mesh);
        return mesh;
      };
      const wide = around * 3.5;
      const glow = basic({ map: spot });
      onFloor(flat(new THREE.PlaneGeometry(wide, wide)), glow, 0.004, -3);
      const under = basic({ map: spot, color: theme.shade });
      const [w, d] = master ? [around * 2.35, around * 2.35] : [box.w * 1.3, box.d * 1.4];
      onFloor(flat(new THREE.PlaneGeometry(w, d)).rotateY(TURN), under, 0.006, -2);
      const alarm = onFloor(arcs(around * 1.16, around * 1.16 + 0.055, 18, 0.55), basic({}), 0.01, -1);
      const ripples = [0, 1].map(() => onFloor(arcs(around * 1.02, around * 1.02 + 0.035, 1, 1), basic({}), 0.008, -1));
      const fades: Fades[] = [
        { material: body, full: 1, goal: 1 },
        { material: mirror, full: 1, goal: 1 },
        { material: emblem, full: 0.92, goal: 0.92 },
        { material: glow, full: 1, goal: 1 },
        { material: under, full: theme.dark ? 0.75 : 0.42, goal: 1 },
        ...(sweep ? [{ material: sweep.material, full: 0.5, goal: 0.5 }] : []),
      ];
      return { node, body, shell, mirror, emblem, glow, sweep, alarm, ripples, fades };
    });
  };

  const buildCables = () => {
    empty("cables");
    cables.clear();
    beads.clear();
    cableMarks = picture.cables.map((cable) => {
      const thin = cable.tone === "spare" || cable.tone === "unknown";
      const radius = Math.max(thin ? 0.022 : cable.copy ? 0.055 : 0.04, (thin ? 0.7 : 1.1) / picture.unit);
      const material = keep("cables", new THREE.MeshStandardMaterial({ roughness: 0.38, metalness: 0.15 }));
      const mesh = new THREE.Mesh(keep("cables", cableGeometry(cable.arc, cable.tone, radius)), material);
      mesh.castShadow = mesh.receiveShadow = !thin;
      cables.add(mesh);
      return { cable, material, fades: [{ material, full: thin ? 0.8 : 1, goal: 1 }], length: Math.hypot(cable.arc.to.x - cable.arc.from.x, cable.arc.to.z - cable.arc.from.z) };
    });
    // Light that runs along the cables in use.
    const of = cableMarks.filter(({ cable }) => cable.moving).flatMap((mark) => {
      const count = Math.max(2, Math.round(mark.length / 0.95));
      return Array.from({ length: count }, (_, at) => ({ mark, phase: at / count }));
    });
    flow = null;
    if (!of.length) return;
    const mesh = keep("cables", new THREE.InstancedMesh(keep("cables", new THREE.SphereGeometry(1, 12, 8)), keep("cables", new THREE.MeshBasicMaterial({ toneMapped: false })), of.length));
    mesh.frustumCulled = false;
    beads.add(mesh);
    flow = { mesh, of };
  };

  /** What everything looks like now: its state, what is chosen, and what steps back. */
  const dress = () => {
    const { chosen, near } = picture;
    const back = (id: string) => chosen !== null && !near.has(id);
    for (const mark of nodeMarks) {
      mark.node = picture.nodes.find((node) => node.id === mark.node.id) ?? mark.node;
      const { node } = mark;
      const lit = litOf(node.state);
      const skin = skinOf(node.kind, lit);
      const hot = near.has(node.id);
      const fresh = mark.body.map === null;
      for (const material of [mark.body, mark.mirror]) {
        material.map = skin.map;
        material.emissiveMap = skin.light;
        material.emissiveIntensity = hot ? 1.5 : 1;
        if (fresh) material.needsUpdate = true;
      }
      mark.emblem.color.set(lit === "off" ? mix(theme.etch, theme.shade, 0.5) : theme.etch);
      mark.glow.color.set(hot ? theme.accent : lit === "off" ? theme.danger : lit === "warn" ? theme.warn : theme[node.kind]);
      mark.fades[3]!.full = node.state === "unknown" ? 0 : (hot ? 0.6 : 0.34) * (theme.dark ? 1 : 0.8);
      if (mark.sweep) {
        (mark.sweep.material as THREE.MeshBasicMaterial).color.set(theme.glow);
        mark.sweep.visible = lit !== "off";
      }
      (mark.alarm.material as THREE.MeshBasicMaterial).color.set(node.state === "offline" ? theme.danger : theme.warn);
      mark.alarm.visible = node.state !== "online" && node.state !== "unknown";
      for (const ripple of mark.ripples) {
        (ripple.material as THREE.MeshBasicMaterial).color.set(theme[node.kind]);
        ripple.visible = node.state === "online" && node.busy && !back(node.id);
      }
      for (const each of mark.fades) each.goal = each.full * (back(node.id) ? FADED : 1);
    }
    for (const { cable, material, fades } of cableMarks) {
      const color = wireColor(cable.tone, theme);
      material.color.set(color);
      material.emissive.set(near.has(cable.id) ? theme.accent : color);
      material.emissiveIntensity = near.has(cable.id) ? 0.55 : theme.dark ? 0.22 : 0.08;
      for (const each of fades) each.goal = each.full * (back(cable.id) ? FADED : 1);
    }
    if (flow) {
      const color = new THREE.Color();
      flow.of.forEach(({ mark }, at) => flow!.mesh.setColorAt(at, color.set(mix(theme.dark ? theme.etch : theme.glow, wireColor(mark.cable.tone, theme), 0.85))));
      if (flow.mesh.instanceColor) flow.mesh.instanceColor.needsUpdate = true;
    }
    const node = picture.nodes.find((each) => each.id === chosen);
    ring.visible = node !== undefined;
    if (node) {
      const around = raised(node.kind) * (isMaster(node.kind) ? 1.2 : 1.42);
      ring.scale.set(around, 1, around);
      ring.position.set(node.spot.x, 0.012, node.spot.z);
    }
  };

  const show = ({ material, goal }: Fades, opacity: number) => {
    material.opacity = opacity;
    // Solid again once it is all there, so that what is behind it stays behind it.
    const solid = material instanceof THREE.MeshStandardMaterial && opacity > 0.995;
    if (material instanceof THREE.MeshStandardMaterial && material.transparent === solid) {
      material.transparent = !solid;
      material.needsUpdate = true;
    }
    return opacity !== goal;
  };
  const fades = () => [...nodeMarks, ...cableMarks].flatMap((mark) => mark.fades);

  // --- time ---------------------------------------------------------------------
  let [moving, seen, gone, looked] = [false, true, false, false];
  let [clock, last, drawn, wait, asked] = [0, 0, 0, CALM_MS, 0];
  const at = new THREE.Vector3();
  const size = new THREE.Vector3();
  const [ahead, along] = [new THREE.Vector3(0, 0, 1), new THREE.Vector3()];
  const [turn, matrix] = [new THREE.Quaternion(), new THREE.Matrix4()];

  /** Everything that moves by itself, at a moment of the clock. */
  const pose = () => {
    const wave = (period: number, shift: number) => 0.62 + 0.38 * Math.sin((clock / period + shift) * 2 * Math.PI);
    for (const skin of skins.values()) skin.blink([1, wave(1.7, 0), wave(2.6, 0.4)]);
    for (const { sweep, ripples, alarm } of nodeMarks) {
      if (sweep) sweep.rotation.z = -clock * 1.3;
      if (alarm.visible) alarm.material.opacity = 0.65 + 0.35 * Math.cos(clock * 2.4);
      ripples.forEach((ripple, index) => {
        const part = (clock / 3 + index / 2) % 1;
        ripple.scale.set(1 + part * 0.5, 1, 1 + part * 0.5);
        ripple.material.opacity = 0.75 * Math.sin(part * Math.PI) * (1 - part * 0.5);
      });
    }
    ring.rotation.y = clock * 0.35;
    if (!flow) return;
    const radius = 0.052;
    flow.of.forEach(({ mark: { cable, fades: [fade], length }, phase }, index) => {
      const t = (phase + (clock * (cable.moving === "fast" ? 1.5 : 0.5)) / length) % 1;
      const [here, next] = [alongArc(cable.arc, t), alongArc(cable.arc, Math.min(1, t + 0.01))];
      const step = Math.hypot(next.x - here.x, next.y - here.y, next.z - here.z) || 1;
      along.set((next.x - here.x) / step, (next.y - here.y) / step, (next.z - here.z) / step);
      // Out of the one plug and into the other.
      const grown = clamp(Math.min(t, 1 - t) * length * 5, 0, 1) * (fade!.goal < fade!.full ? 0 : 1);
      const thick = Math.max(cable.copy ? 0.068 : radius, 1.5 / picture.unit) * grown;
      flow!.mesh.setMatrixAt(index, matrix.compose(at.set(here.x, here.y, here.z), turn.setFromUnitVectors(ahead, along), size.set(thick, thick, thick * 2.6)));
    });
    flow.mesh.instanceMatrix.needsUpdate = true;
  };

  const draw = () => {
    if (gone || !looked) return;
    for (const { shell, body } of nodeMarks) shell.visible = body.transparent;
    pose();
    renderer.render(scene, camera);
    drawn = performance.now();
  };
  /** Once for everything that changed together, and still in this frame. */
  let due = false;
  const redraw = () => {
    if (due) return;
    due = true;
    queueMicrotask(() => {
      due = false;
      draw();
    });
  };
  const ask = () => {
    if (!asked && !gone) asked = requestAnimationFrame(tick);
  };
  function tick(now: number) {
    asked = 0;
    const passed = Math.min(0.1, (now - last) / 1000);
    // A computer that cannot keep up gets fewer pictures, so that the page around this one stays quick.
    if (last && moving) wait = now - last > 120 ? Math.min(SLOW_MS, wait * 1.5) : Math.max(CALM_MS, wait * 0.98);
    last = now;
    let settling = false;
    for (const fade of fades()) {
      const gap = fade.goal - fade.material.opacity;
      if (gap) settling = show(fade, !moving || Math.abs(gap) < 0.01 ? fade.goal : fade.material.opacity + gap * (1 - Math.exp(-passed * 11))) || settling;
    }
    if (moving && seen) clock += passed;
    if (settling || now - drawn >= wait - 4) draw();
    if (settling || (moving && seen)) ask();
    else last = 0;
  }

  let from = "";
  let before = { nodes: "", cables: "", ground: "" };
  const build = () => {
    const nodes = JSON.stringify(picture.nodes.map(({ id, kind, spot: place }) => [id, kind, place]));
    const lines = JSON.stringify([picture.cables, picture.unit]);
    if (nodes !== before.ground) buildGround();
    if (nodes !== before.nodes) buildNodes();
    if (lines !== before.cables) buildCables();
    if (nodes !== before.nodes || lines !== before.cables) renderer.shadowMap.needsUpdate = true;
    const first = before.nodes === "";
    before = { nodes, cables: lines, ground: nodes };
    dress();
    if (first || !moving) for (const fade of fades()) show(fade, fade.goal);
  };

  const themes = new MutationObserver(() => {
    setTheme();
    before = { nodes: "", cables: "", ground: "" };
    build();
    draw();
  });
  themes.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  // Nothing moves while nobody can see it.
  const sight = new IntersectionObserver(([entry]) => {
    seen = entry?.isIntersecting ?? true;
    ask();
  });
  sight.observe(canvas);
  const lost = (event: Event) => {
    event.preventDefault();
    onLost();
  };
  canvas.addEventListener("webglcontextlost", lost);
  setTheme();

  return {
    slow: !quick,
    set: (next) => {
      picture = next;
      build();
      redraw();
      ask();
    },
    look: (view, stage) => {
      const seenFrom = JSON.stringify([view.eye, view.unit, stage]);
      if (seenFrom === from) return;
      from = seenFrom;
      const ratio = Math.min(quick ? 2 : 1, window.devicePixelRatio || 1);
      if (canvas.width !== Math.floor(stage.width * ratio) || canvas.height !== Math.floor(stage.height * ratio)) {
        renderer.setPixelRatio(ratio);
        renderer.setSize(stage.width, stage.height, false);
      }
      aim(camera, view, stage);
      looked = true;
      redraw();
    },
    move: (on) => {
      moving = on && quick;
      ask();
    },
    dispose: () => {
      gone = true;
      cancelAnimationFrame(asked);
      themes.disconnect();
      sight.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      for (const bin of Object.keys(bins) as (keyof typeof bins)[]) empty(bin);
      for (const each of [...models.values(), ...emblems.values(), ...skins.values(), surroundings]) each.dispose();
      renderer.dispose();
      // The browser allows only a few of these at a time, so give this one back now.
      renderer.forceContextLoss();
    },
  };
}
