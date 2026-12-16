import * as T from 'three';
import type { Rng } from '@/world/math/rng';

export const tau = Math.PI * 2;
export type XYZ = [number, number, number];
const up = new T.Vector3(0, 1, 0);

// Batch hand-built surfaces by material, including the small bronze fittings and leaves.
export class Craft {
  get length() {
    return this.vertices.length / 3;
  }
  private readonly movements: { start: number; end: number; rate: number; anchor: number }[] = [];
  windSince(start: number, anchor: number, rate: number) {
    this.movements.push({ start, end: this.length, rate, anchor });
  }
  private readonly boards: { start: number; end: number; axis: number }[] = [];
  timberSince(start: number, axis: number) {
    this.boards.push({ start, end: this.length, axis });
  }
  private vertices: number[] = [];
  private colors: number[] = [];
  private c = new T.Color();
  private p = new T.Vector3();
  private mat = new T.Matrix4();
  private offset = new T.Vector3();
  private aim = new T.Vector3();
  private rotation = new T.Quaternion();
  private scale = new T.Vector3();
  private tone(col: number) {
    this.c.setHex(col);
  }
  private vertex(x: number, y: number, z: number, gain = 1) {
    this.vertices.push(x, y, z);
    this.colors.push(this.c.r * gain, this.c.g * gain, this.c.b * gain);
  }
  triangle(col: number, a: XYZ, b: XYZ, c: XYZ, v = 1, w = 1, u = 1) {
    this.tone(col);
    this.vertex(...a, v);
    this.vertex(...b, w);
    this.vertex(...c, u);
  }
  quad(col: number, a: XYZ, b: XYZ, c: XYZ, d: XYZ, base = 1, top = 1) {
    this.triangle(col, a, b, c, base, base, top);
    this.triangle(col, c, d, a, top, top, base);
  }
  private append(geo: T.BufferGeometry, col: number) {
    const p = geo.getAttribute('position'),
      index = geo.index;
    this.tone(col);
    for (let i = 0; i < (index?.count ?? p.count); i++) {
      const v = this.p.fromBufferAttribute(p, index ? index.getX(i) : i).applyMatrix4(this.mat);
      this.vertex(v.x, v.y, v.z);
    }
  }
  shape(geo: T.BufferGeometry, col: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    this.mat.makeRotationFromEuler(new T.Euler(rx, ry, rz)).setPosition(x, y, z);
    this.append(geo, col);
    geo.dispose();
  }
  box(c: number, x: number, y: number, z: number, w: number, h: number, d: number, yaw = 0) {
    this.mat
      .makeRotationY(yaw)
      .scale(this.scale.set(w, h, d))
      .setPosition(x, y, z);
    this.append(cube, c);
  }
  rod(c: number, a: XYZ, b: XYZ, r: number, tip = r, n = 6) {
    const axis = this.aim.fromArray(b).sub(this.offset.fromArray(a));
    const height = axis.length();
    if (height < 0.00001) return;
    this.offset.addScaledVector(axis, 0.5);
    this.mat.compose(
      this.offset,
      this.rotation.setFromUnitVectors(up, axis.normalize()),
      this.scale.set(1, height, 1),
    );
    const geo = new T.CylinderGeometry(tip, r, 1, n, 1, true);
    this.append(geo, c);
    geo.dispose();
  }
  // Radius / height bands of a turned profile, with optional swept roof corners.
  lathe(c: number, x: number, y: number, z: number, bands: readonly [number, number][], n = 12, sweep = 0) {
    const point = (i: number, j: number): XYZ => {
      const [r, h] = bands[j]!,
        a = (tau * (i + 0.5)) / n;
      return [x + Math.sin(a) * r, y + h + sweep * r * r * Math.cos(a * 6), z + Math.cos(a) * r];
    };
    for (let j = 1; j < bands.length; j++)
      for (let i = 0; i < n; i++) {
        this.quad(c, point(i, j - 1), point(i + 1, j - 1), point(i + 1, j), point(i, j), 0.77, 1.06);
      }
  }
  // Chipped paving stones. Shade the recessed joint, narrow bevel and broken corners individually.
  slab(rng: Rng, col: number, x: number, y: number, z: number, w: number, d: number) {
    const u = w * 0.5 - 0.008,
      v = d * 0.5 - 0.008;
    const notch = () => rng.range(0.025, 0.15) * Math.min(1, w, d);
    const ring = [
      [-u + notch(), -v],
      [u - notch(), -v],
      [u, -v + notch()],
      [u, v - notch()],
      [u - notch(), v],
      [-u + notch(), v],
      [-u, v - notch()],
      [-u, -v + notch()],
    ];
    const edge = ring.map(([a, b]): XYZ => [x + a!, y - 0.035, z + b!]);
    const top = ring.map(([a, b]): XYZ => [x + a! * 0.967, y + rng.range(-0.006, 0.003), z + b! * 0.94]);
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8,
        A = edge[i]!,
        B = edge[j]!,
        C = top[j]!,
        D = top[i]!;
      this.quad(col, [A[0], y - 0.2, A[2]], [B[0], y - 0.2, B[2]], B, A, 0.2, 0.48);
      this.quad(col, A, B, C, D, 0.48, 0.94);
      this.triangle(col, D, C, [x, y, z], 0.93, 0.93, 1.03);
    }
  }
  // Folded blade or petal, with a sunlit central rib and darker root.
  leaf(c: number, a: XYZ, b: XYZ, width: number, bend: number, angle: number) {
    const dx = Math.cos(angle) * width,
      dz = -Math.sin(angle) * width;
    const x = a[0] * 0.42 + b[0] * 0.58,
      y = a[1] * 0.42 + b[1] * 0.58 + bend,
      z = a[2] * 0.42 + b[2] * 0.58;
    const ridge: XYZ = [x, y + width * 0.36, z];
    for (const s of [-1, 1]) {
      const m: XYZ = [x + dx * s, y, z + dz * s];
      this.triangle(c, a, m, ridge, 0.28, 0.9, 1.35);
      this.triangle(c, ridge, m, b, 1.35, 0.9, 1.6);
    }
  }
  mount<M extends T.Material>(parent: T.Object3D, material: M) {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(this.vertices, 3));
    g.setAttribute('color', new T.Float32BufferAttribute(this.colors, 3));
    const sway = new Int8Array(this.length);
    for (const { start, end, rate, anchor } of this.movements) {
      for (let i = start; i < end; i++)
        sway[i] = Math.min(126, Math.max(0, (this.vertices[i * 3 + 1]! - anchor) * rate * 300));
    }
    this.movements.length = 0;
    g.setAttribute('sway', new T.BufferAttribute(sway, 1));
    const axes = new Int8Array(this.length);
    for (const { start, end, axis } of this.boards) axes.fill(axis, start, end);
    this.boards.length = 0;
    g.setAttribute('board', new T.BufferAttribute(axes, 1));
    g.computeVertexNormals();
    const mesh = new T.Mesh(g, material);
    parent.add(mesh);
    this.vertices.length = 0;
    this.colors.length = 0;
    return mesh;
  }
}
const cube = new T.BoxGeometry();
