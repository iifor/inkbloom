// Figures built from smooth solids hung from joints. Each distinct shape is drawn once for
// the whole crowd. A rig is posed for one figure at a time and its matrices copied out.
// Figures stand on y = 0 and face -z, like the rest of the game's models.
import * as THREE from 'three';
import { color } from '@/content/palette';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';

export type Shape = 'blob' | 'limb' | 'stroke';

/** One drawn piece. `paint` is a slot name the figure's owner turns into a palette index. */
export interface Part {
  readonly node: THREE.Object3D;
  readonly shape: Shape;
  readonly paint: string;
}

export class RigBuilder {
  readonly parts: Part[] = [];

  joint(parent: THREE.Object3D, x: number, y: number, z: number): THREE.Object3D {
    const j = new THREE.Object3D();
    j.position.set(x, y, z);
    parent.add(j);
    return j;
  }

  /** An ellipsoid with radii rx, ry, rz centred at (x, y, z); returns its node. */
  blob(
    parent: THREE.Object3D,
    x: number,
    y: number,
    z: number,
    rx: number,
    ry: number,
    rz: number,
    paint: string,
  ): THREE.Object3D {
    const n = new THREE.Object3D();
    n.position.set(x, y, z);
    n.scale.set(rx, ry, rz);
    parent.add(n);
    this.parts.push({ node: n, shape: 'blob', paint });
    return n;
  }

  /** Rounded root and a fine tip. The section flattens against the requested plane. */
  stroke(
    parent: THREE.Object3D,
    start: [number, number, number],
    end: [number, number, number],
    width: number,
    depth: number,
    paint: string,
    face: 'x' | 'y' | 'z' = 'z',
  ): THREE.Object3D {
    const n = this.joint(parent, ...start);
    const axis = new THREE.Vector3(...end).sub(n.position);
    const length = axis.length();
    axis.normalize();
    const normal = new THREE.Vector3();
    normal[face] = 1;
    if (Math.abs(normal.dot(axis)) > 0.999) normal.set(face === 'x' ? 0 : 1, face === 'x' ? 1 : 0, 0);
    const across = new THREE.Vector3().crossVectors(axis, normal).normalize();
    normal.crossVectors(across, axis);
    n.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(across, axis, normal));
    n.scale.set(width, length, depth);
    this.parts.push({ node: n, shape: 'stroke', paint });
    return n;
  }

  /** A limb hanging down from a new joint; returns the joint and where its far end is. `rz`
   * flattens it front to back (a scarf, a strap). */
  limb(
    parent: THREE.Object3D,
    x: number,
    y: number,
    z: number,
    len: number,
    r: number,
    paint: string,
    rz = r,
  ): { joint: THREE.Object3D; end: number } {
    const j = this.joint(parent, x, y, z);
    const n = new THREE.Object3D();
    n.scale.set(r, len, rz);
    j.add(n);
    this.parts.push({ node: n, shape: 'limb', paint });
    return { joint: j, end: -len };
  }
}

// A single continuous profile from the shoulder of an ink drop to its pointed tip.
const strokeProfile = [
  [0, 0], [0.48, 0.038], [0.83, 0.125], [1, 0.26], [0.95, 0.415],
  [0.73, 0.6], [0.41, 0.765], [0.13, 0.91], [0, 1],
].map(([r, y]) => new THREE.Vector2(r, y));

/** Highest point in the rig's own space. Include plumes even when they lie obliquely. */
export function rigTop(root: THREE.Object3D, parts: readonly Part[]): number {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const matrix = new THREE.Matrix4();
  let top = 0;
  for (const { node, shape } of parts) {
    if (shape === 'limb') continue;
    const m = matrix.multiplyMatrices(inv, node.matrixWorld).elements;
    const radial = Math.hypot(m[1], m[9]);
    if (shape === 'blob') top = Math.max(top, m[13] + Math.hypot(radial, m[5]));
    else for (const p of strokeProfile) top = Math.max(top, m[13] + m[5] * p.y + radial * p.x);
  }
  return top;
}

export function unitGeometry(shape: Shape, instanced = false): THREE.BufferGeometry {
  const g = new GeometryBuilder();
  const ink = color('ink');
  if (shape === 'blob')
    g.meshSmooth(new THREE.SphereGeometry(1, instanced ? 12 : 16, instanced ? 8 : 12), new THREE.Matrix4(), ink, ALWAYS_COLOR);
  else if (shape === 'stroke')
    g.meshSmooth(new THREE.LatheGeometry(strokeProfile, 10), new THREE.Matrix4(), ink, ALWAYS_COLOR);
  else {
    // a soft tapered stroke hanging from its joint (y 0 to -1), rounded at both ends
    const profile = [
      [0, -1],
      [0.45, -0.99],
      [0.74, -0.95],
      [0.86, -0.88],
      [0.95, -0.5],
      [1, -0.14],
      [0.86, -0.06],
      [0.55, -0.015],
      [0, 0],
    ].map(([r, y]) => new THREE.Vector2(r, y));
    g.meshSmooth(new THREE.LatheGeometry(profile, 12), new THREE.Matrix4(), ink, ALWAYS_COLOR);
  }
  return g.build();
}

const INK = color('ink');

/** Lazily allocate a batch on first use. The ink creatures share just blobs and strokes. */
export class FigureRenderer {
  private readonly meshes = new Map<Shape, THREE.InstancedMesh>();
  private readonly c = new THREE.Color();
  private readonly local = new THREE.Matrix4();

  constructor(
    private readonly parent: THREE.Object3D,
    private readonly material: THREE.Material,
  ) {}

  private make(shape: Shape, capacity: number, geometry = unitGeometry(shape, true)): THREE.InstancedMesh {
    const m = new THREE.InstancedMesh(geometry, this.material, capacity);
    m.frustumCulled = false;
    m.count = 0;
    // instance colours carry the palette index of each part
    m.setColorAt(0, this.c.setRGB(INK, 0, 0));
    this.parent.add(m);
    this.meshes.set(shape, m);
    return m;
  }

  /** Double a mesh's capacity, keeping what has been written this frame. */
  private grow(shape: Shape, old: THREE.InstancedMesh): THREE.InstancedMesh {
    // Only the per-instance buffers grow. Transfer ownership of the unchanged unit mesh.
    const m = this.make(shape, old.instanceMatrix.count * 2, old.geometry);
    const n = old.count;
    m.count = n;
    m.position.copy(old.position);
    m.instanceMatrix.array.set(old.instanceMatrix.array.subarray(0, n * 16));
    m.instanceColor!.array.set(old.instanceColor!.array.subarray(0, n * 3));
    old.removeFromParent();
    old.dispose();
    return m;
  }

  begin(): void {
    for (const m of this.meshes.values()) m.count = 0;
  }

  /** Copy out a posed rig. Its matrices must be up to date (updateMatrixWorld). */
  add(parts: readonly Part[], paint: (part: Part) => number, surface?: (part: Part) => number): void {
    for (const part of parts) {
      const shape = part.shape;
      let m = this.meshes.get(shape) ?? this.make(shape, 256);
      if (m.count >= m.instanceMatrix.count) m = this.grow(shape, m);
      const i = m.count++;
      // Keep fine details such as pupils aligned even far from the world origin.
      // Subtract the shared origin before setMatrixAt rounds translations to Float32.
      const matrix = this.local.copy(part.node.matrixWorld);
      if (i === 0) m.position.setFromMatrixPosition(matrix).divideScalar(64).round().multiplyScalar(64);
      matrix.elements[12] -= m.position.x;
      matrix.elements[13] -= m.position.y;
      matrix.elements[14] -= m.position.z;
      m.setMatrixAt(i, matrix);
      m.setColorAt(i, this.c.setRGB(paint(part), surface?.(part) ?? 0, 0));
    }
  }

  end(): void {
    for (const m of this.meshes.values()) {
      if (!m.count) continue;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const m of this.meshes.values()) {
      m.geometry.dispose();
      m.removeFromParent();
      m.dispose();
    }
    this.meshes.clear();
  }
}
