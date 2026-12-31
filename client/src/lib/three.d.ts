/**
 * The part of three.js that the picture of the cluster uses (#321). Its own types are a package of their own, which is
 * not approved. Add what you use here, and check it against the library's documentation.
 */
declare module "three" {
  export class Color {
    constructor(color?: string);
    set(color: string): this;
  }
  export class Vector3 {
    constructor(x?: number, y?: number, z?: number);
    x: number;
    y: number;
    z: number;
    set(x: number, y: number, z: number): this;
    copy(other: Vector3): this;
    project(camera: PerspectiveCamera): this;
  }
  export class Quaternion {
    setFromUnitVectors(from: Vector3, to: Vector3): this;
  }
  export class Matrix4 {
    compose(position: Vector3, turn: Quaternion, scale: Vector3): this;
  }
  export class Object3D {
    position: Vector3;
    rotation: { x: number; y: number; z: number };
    scale: Vector3;
    visible: boolean;
    renderOrder: number;
    frustumCulled: boolean;
    castShadow: boolean;
    receiveShadow: boolean;
    add(...objects: Object3D[]): this;
    clear(): this;
    lookAt(x: number, y: number, z: number): void;
  }
  export class Group extends Object3D {}
  export class Scene extends Object3D {
    environment: Texture | null;
    environmentIntensity: number;
  }
  export class PerspectiveCamera extends Object3D {
    fov: number;
    aspect: number;
    near: number;
    far: number;
    setViewOffset(fullWidth: number, fullHeight: number, x: number, y: number, width: number, height: number): void;
    updateProjectionMatrix(): void;
    updateMatrixWorld(): void;
  }
  export class WebGLRenderer {
    constructor(options: { canvas: HTMLCanvasElement; context: WebGL2RenderingContext });
    shadowMap: { enabled: boolean; autoUpdate: boolean; needsUpdate: boolean };
    toneMapping: number;
    setPixelRatio(value: number): void;
    setSize(width: number, height: number, updateStyle?: boolean): void;
    render(scene: Scene, camera: PerspectiveCamera): void;
    dispose(): void;
    forceContextLoss(): void;
  }
  export class PMREMGenerator {
    constructor(renderer: WebGLRenderer);
    fromScene(scene: Scene, sigma?: number): { texture: Texture; dispose(): void };
    dispose(): void;
  }
  export const NeutralToneMapping: number;

  export class BufferGeometry {
    index: object | null;
    getAttribute(name: string): { array: ArrayLike<number> };
    setAttribute(name: string, attribute: Float32BufferAttribute): this;
    toNonIndexed(): BufferGeometry;
    rotateX(angle: number): this;
    rotateY(angle: number): this;
    rotateZ(angle: number): this;
    translate(x: number, y: number, z: number): this;
    dispose(): void;
  }
  export class Float32BufferAttribute {
    constructor(array: ArrayLike<number>, itemSize: number);
  }
  export class BoxGeometry extends BufferGeometry {
    constructor(width: number, height: number, depth: number);
  }
  export class CylinderGeometry extends BufferGeometry {
    constructor(top: number, bottom: number, height: number, around?: number);
  }
  export class SphereGeometry extends BufferGeometry {
    constructor(radius: number, around?: number, up?: number);
  }
  export class TorusGeometry extends BufferGeometry {
    constructor(radius: number, tube: number, sides?: number, around?: number, arc?: number);
  }
  export class PlaneGeometry extends BufferGeometry {
    constructor(width: number, height: number);
  }
  export class CircleGeometry extends BufferGeometry {
    constructor(radius: number, segments?: number, start?: number, length?: number);
  }
  export class RingGeometry extends BufferGeometry {
    constructor(inner: number, outer: number, around?: number, across?: number, start?: number, length?: number);
  }
  export class QuadraticBezierCurve3 {
    constructor(from: Vector3, bend: Vector3, to: Vector3);
  }
  export class TubeGeometry extends BufferGeometry {
    constructor(path: QuadraticBezierCurve3, along: number, radius: number, around: number);
  }

  export class Texture {
    colorSpace: string;
    anisotropy: number;
    needsUpdate: boolean;
    dispose(): void;
  }
  export class CanvasTexture extends Texture {
    constructor(canvas: HTMLCanvasElement);
  }
  export class DataTexture extends Texture {
    constructor(data: Uint8Array, width: number, height: number);
  }
  export const SRGBColorSpace: string;

  type Shared = {
    transparent?: boolean;
    opacity?: number;
    depthWrite?: boolean;
    colorWrite?: boolean;
    side?: number;
    toneMapped?: boolean;
    stencilWrite?: boolean;
    stencilRef?: number;
    stencilFunc?: number;
    stencilZPass?: number;
    polygonOffset?: boolean;
  };
  export class Material {
    transparent: boolean;
    opacity: number;
    depthWrite: boolean;
    needsUpdate: boolean;
    dispose(): void;
  }
  export class MeshBasicMaterial extends Material {
    constructor(options?: Shared & { color?: string; map?: Texture });
    color: Color;
  }
  export class ShadowMaterial extends Material {
    constructor(options?: Shared);
  }
  export class MeshStandardMaterial extends Material {
    constructor(options?: Shared & { color?: string; map?: Texture; emissive?: string; emissiveMap?: Texture; emissiveIntensity?: number; roughness?: number; roughnessMap?: Texture; metalness?: number; metalnessMap?: Texture });
    color: Color;
    emissive: Color;
    emissiveIntensity: number;
    map: Texture | null;
    emissiveMap: Texture | null;
  }
  export const DoubleSide: number;
  export const EqualStencilFunc: number;
  export const ReplaceStencilOp: number;

  export class Mesh extends Object3D {
    constructor(geometry: BufferGeometry, material: Material);
    geometry: BufferGeometry;
    material: Material;
  }
  export class InstancedMesh extends Mesh {
    constructor(geometry: BufferGeometry, material: Material, count: number);
    instanceMatrix: { needsUpdate: boolean };
    instanceColor: { needsUpdate: boolean } | null;
    setMatrixAt(index: number, matrix: Matrix4): void;
    setColorAt(index: number, color: Color): void;
    dispose(): void;
  }
  export class DirectionalLight extends Object3D {
    constructor(color?: string, intensity?: number);
    color: Color;
    intensity: number;
    target: Object3D;
    shadow: {
      mapSize: { set(width: number, height: number): void };
      radius: number;
      bias: number;
      normalBias: number;
      camera: { left: number; right: number; top: number; bottom: number; near: number; far: number; updateProjectionMatrix(): void };
    };
  }
}

declare module "three/addons/geometries/RoundedBoxGeometry.js" {
  import type { BufferGeometry } from "three";
  export class RoundedBoxGeometry extends BufferGeometry {
    constructor(width: number, height: number, depth: number, segments?: number, radius?: number);
  }
}

declare module "three/addons/environments/RoomEnvironment.js" {
  import type { Scene } from "three";
  export class RoomEnvironment extends Scene {
    dispose(): void;
  }
}

declare module "three/addons/utils/BufferGeometryUtils.js" {
  import type { BufferGeometry } from "three";
  export function mergeGeometries(geometries: BufferGeometry[]): BufferGeometry;
}
