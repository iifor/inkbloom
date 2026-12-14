import * as THREE from 'three';
import { INK_ART, INK_LIFE, INK_WINDUP, garden, isSpirit,
  type InkField, type InkPattern, type InkSignal } from '@/content/ink-pattern';
import { color } from '@/content/palette';
import { GeometryBuilder, ALWAYS_COLOR } from '@/engine/render/geometry-builder';
import { makeInkMaterial, NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import type { Point3 } from '@/game/events';
import type { Vec3 } from '@/world/net/protocol';

const tau = Math.PI * 2;
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const jade = color('teal'), sea = color('water'), foam = color('cream');
const gold = color('yellow'), rose = color('pink'), wine = color('red');
const axis = new THREE.Vector3(0, 0, 1);
const AFTER = 0.72;
type Cast = { field: InkField; age: number; remote?: number };
type Terrain = ((x: number, z: number) => number) | null;

/** Two batches for every mark, warning and petal in the scene. No alpha sorting or shadow pass. */
export class InkPatternFx {
  private readonly lines: THREE.InstancedMesh;
  private readonly leaves: THREE.InstancedMesh;
  private readonly material = makeInkMaterial();
  private readonly transform = new THREE.Object3D();
  private readonly dir = new THREE.Vector3();
  private readonly tint = new THREE.Color();
  private readonly active: Cast[] = [];
  private readonly heights = new Map<number, number>();
  private terrain?: Terrain;
  private time = 0;

  constructor(scene: THREE.Scene) {
    this.material.defines.ATTACK_STROKE = '';
    const batch = (name: string, geo: THREE.BufferGeometry, capacity: number) => {
      const builder = new GeometryBuilder();
      builder.mesh(geo, new THREE.Matrix4().makeRotationX(Math.PI / 2), 0, ALWAYS_COLOR);
      geo.dispose();
      const m = new THREE.InstancedMesh(builder.build(), this.material, capacity);
      m.name = name;
      // Allocate both per-instance buffers before the renderer warms this material.
      m.setColorAt(0, this.tint.setRGB(foam, 0, 0));
      m.instanceColor!.setUsage(THREE.DynamicDrawUsage);
      m.count = 0;
      m.layers.set(NO_SHADOW_LAYER);
      m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      scene.add(m);
      return m;
    };
    this.lines = batch('ink-pattern-lines', new THREE.CylinderGeometry(1, 1, 1, 5), 3072);
    const petal = new THREE.LatheGeometry([
      new THREE.Vector2(0, -0.5), new THREE.Vector2(0.56, -0.2), new THREE.Vector2(1, 0.18),
      new THREE.Vector2(0.72, 0.38), new THREE.Vector2(0, 0.5),
    ], 7);
    this.leaves = batch('ink-pattern-petals', petal, 896);
  }

  add(event: InkSignal): void {
    if (event.stage === 'cast') {
      if (this.active.length === 8) this.active.splice(this.active.findIndex(c => c.remote !== undefined), 1);
      const cast = { field: event.field, age: 0, remote: event.remote };
      if (cast.remote !== undefined) this.active.push(cast);
      else this.active.unshift(cast);
    } else if (event.stage === 'cancel') {
      const i = this.active.findIndex(c => c.remote === event.remote);
      if (i >= 0) this.active.splice(i, 1);
    } else if (event.stage === 'pulse') {
      const cast = this.active.find(c => c.field === event.field);
      if (cast) cast.age = INK_WINDUP;
    }
  }

  private sample(ix: number, iz: number): number {
    const key = ix * 10000000 + iz;
    let height = this.heights.get(key);
    if (height === undefined) {
      height = this.terrain!(ix * 0.5, iz * 0.5);
      this.heights.set(key, height);
    }
    return height;
  }

  /** Keep the moving outline continuous as it crosses cached terrain samples. */
  private height(x: number, y: number, z: number): number {
    if (!this.terrain) return y;
    const i = Math.floor(x * 2), j = Math.floor(z * 2);
    const u = x * 2 - i, v = z * 2 - j;
    const a = this.sample(i, j) * (1-u) + this.sample(i + 1, j) * u;
    const b = this.sample(i, j + 1) * (1-u) + this.sample(i + 1, j + 1) * u;
    const ground = a * (1-v) + b * v;
    return Math.abs(ground - y) < 1.75 ? ground : y;
  }

  private stroke(x: number, y: number, z: number, X: number, Y: number, Z: number,
    w: number, tint: number, petal = false): void {
    const m = petal ? this.leaves : this.lines;
    if (m.count >= m.instanceMatrix.count || w < 0.002) return;
    const v = this.dir.set(X - x, Y - y, Z - z);
    const len = v.length();
    if (len < 0.001) return;
    const obj = this.transform;
    obj.position.set((x + X) / 2, (y + Y) / 2, (z + Z) / 2);
    obj.quaternion.setFromUnitVectors(axis, v.divideScalar(len));
    obj.scale.set(w, petal ? w * 0.64 : w, len * (petal ? 1 : 1.04));
    obj.updateMatrix();
    m.setMatrixAt(m.count, obj.matrix);
    m.setColorAt(m.count++, this.tint.setRGB(tint, 0, 0));
  }

  private ring(p: Vec3, radius: number, width: number, tint: number, spin: number,
    yOffset: number, dashed = false, portion = 1): void {
    const n = radius < 0.95 ? 24 : 44;
    let x = p[0] + radius * Math.cos(spin), z = p[2] + radius * Math.sin(spin);
    let y = this.height(x, p[1], z) + yOffset;
    for (let i = 1; i <= n; i++) {
      const a = spin + tau * (i / n) * portion;
      const X = p[0] + radius * Math.cos(a), Z = p[2] + radius * Math.sin(a);
      const Y = this.height(X, p[1], Z) + yOffset;
      if (!dashed || i % 2) this.stroke(x, y, z, X, Y, Z, width, tint);
      x = X; y = Y; z = Z;
    }
  }

  /** A bud unfurls from the centre. Its calyx and drifting petals follow different arcs. */
  private flower(x: number, y: number, z: number, size: number, phase: number, lift: number): void {
    for (let j = 0; j < 5; j++) {
      const a = j * tau / 5 + phase, dx = Math.cos(a) * size, dz = Math.sin(a) * size;
      this.stroke(x, y, z, x + dx, y + size * lift, z + dz, size * 0.31, rose, true);
      this.stroke(x, y, z, x + dx * 0.72, y + size * (lift * 0.7 + 0.19), z + dz * 0.72, size * 0.17, wine, true);
    }
    this.stroke(x, y, z, x, y + size * 0.51, z, size * 0.18, gold, true);
  }

  private seed(p: Vec3, tide: boolean, phase: number, scale: number, bloom: number): void {
    const [x, y, z] = p;
    const t = this.time + phase * 1.6;
    const h = y + 0.18 + 0.06 * Math.sin(3 * t);
    if (tide) {
      for (let i = 0; i < 3; i++) {
        const a = t * 1.8 + i * tau / 3;
        const s = (0.4 + bloom * 0.42) * scale;
        this.stroke(x + Math.cos(a) * s, h, z + Math.sin(a) * s,
          x + Math.cos(a + 1) * s * 0.26, h + s * 1.35, z + Math.sin(a + 1) * s * 0.26,
          s * 0.17, i === 0 ? sea : jade, true);
      }
      this.stroke(x, h + 0.42 * scale, z, x, h + (0.74 + bloom) * scale, z, 0.086 * scale, foam, true);
    } else this.flower(x, h, z, (0.39 + bloom * 0.86) * scale, t * 0.42, 0.63 - bloom * 0.38);
    this.ring(p, 0.51 * scale, 0.029 * scale, tide ? sea : rose, t, 0.14, false, 0.82);
    this.ring(p, 0.63 * scale, 0.018 * scale, gold, -t, 0.16, false, 0.34);
  }

  private edge(a: Vec3, b: Vec3, side: number, w: number, tint: number, wave = 0): void {
    const dx = b[0] - a[0], dz = b[2] - a[2], length = Math.hypot(dx, dz);
    if (length < 0.05) return;
    const n = Math.min(48, Math.max(6, Math.ceil(length * (wave ? 4.5 : 1.6))));
    let x = 0, y = 0, z = 0;
    for (let i = 0; i <= n; i++) {
      const t = i / n, phase = t * length * 2.1 - this.time * 11 + side;
      const width = side + 0.2 * Math.sin(phase) * wave;
      const X = a[0] + dx * t - width * dz / length, Z = a[2] + dz * t + width * dx / length;
      const Y = this.height(X, a[1] + t * (b[1] - a[1]), Z) + 0.135 + wave * (0.51 + 0.39 * Math.cos(phase));
      if (i) this.stroke(x, y, z, X, Y, Z, w * (1 + wave * 0.38 * Math.cos(phase)), tint);
      x = X; y = Y; z = Z;
    }
  }

  private drawCast({ field, age }: Cast): void {
    const { marks, model, origin } = field, tide = model === 'yongchao';
    const radius = INK_ART[model].radius;
    const wind = clamp(age / INK_WINDUP);
    const p = clamp((age - INK_WINDUP) / AFTER);
    const bloom = Math.sin(Math.PI * Math.pow(p, 0.63));
    const width = (0.024 + 0.022 * wind) * (1 - p);
    const tint = tide ? sea : rose;
    const full = !tide && garden(marks);
    for (let i = 0; i < marks.length; i++) {
      const point = marks[i]!, next = marks[i + 1] ?? (tide ? origin : marks[0]!);
      this.ring(point, radius, width, tint, 0, 0.14);
      if (wind < 1) this.ring(point, radius * (0.26 + 0.72 * wind), 0.022, gold, this.time, 0.17, true);
      this.seed(point, tide, i, (1 + 0.25 * wind) * (1 - p * p), bloom);
      if (tide) {
        for (const side of [-1, 1]) this.edge(point, next, side * radius, width, jade);
        if (p > 0) for (let j = -2; j <= 2; j++)
          this.edge(point, next, j * 0.53, (j === 0 ? 0.091 : 0.055) * bloom,
            j === 0 ? foam : Math.abs(j) === 1 ? sea : jade, bloom);
      } else if (full) {
        this.edge(point, next, 0, width, gold);
        if (p > 0) {
          const end = marks[(i + 2) % 3]!;
          for (let j = 1; j <= 4; j++) {
            const u = j / 6, v = (5 - j) / 13;
            const x = point[0] * (1-u-v) + next[0] * u + end[0] * v;
            const z = point[2] * (1-u-v) + next[2] * u + end[2] * v;
            const y = this.height(x, point[1] * (1-u-v) + next[1] * u + end[1] * v, z);
            this.flower(x, y + 0.16, z, bloom * (0.24 + j * 0.072), i + j + p, 0.46);
          }
        }
      }
      if (p > 0) for (let j = 0; j < 17; j++) {
        const a = j * 2.4 + i + p * 1.45, s = radius * (0.4 + j % 3 * 0.22) * Math.sqrt(p);
        const x = point[0] + Math.cos(a) * s, z = point[2] + Math.sin(a) * s;
        const y = point[1] + 0.22 + (1.1 + (j % 5) * 0.42) * (2 * p - p * p) - p * p * 0.81;
        this.stroke(x, y, z, x + Math.cos(a) * 0.24, y + 0.28 * (1 - p), z + Math.sin(a) * 0.24,
          bloom * 0.071, j % 4 ? tint : gold, true);
      }
    }
    if (tide) this.ring(origin, radius, width, foam, 0, 0.15);
  }

  update(dt: number, pattern?: InkPattern, model?: string, now = 0, feet?: Point3, ground?: Terrain): void {
    this.time += dt;
    this.lines.count = this.leaves.count = 0;
    if (!this.active.length && !pattern?.marks.length) return;
    if (this.terrain !== ground || this.heights.size > 4096) this.heights.clear();
    this.terrain = ground;
    for (let i = 0; i < this.active.length;) {
      const cast = this.active[i]!;
      cast.age += dt;
      if (cast.age >= INK_WINDUP + AFTER) this.active.splice(i, 1);
      else { this.drawCast(cast); i++; }
    }
    if (pattern?.marks.length && feet && isSpirit(model)) {
      const tide = model === 'yongchao';
      const marks = pattern.marks.map(m => m.at);
      const full = !tide && garden(marks);
      for (let i = 0; i < marks.length; i++) {
        const pt = marks[i]!, life = pattern.marks[i]!.until - now;
        const fade = clamp(life * 2) * (1 + 0.45 * clamp(1 - (INK_LIFE - life) * 3));
        if (!fade) continue;
        this.seed(pt, tide, i, fade, 0);
        if (tide || full)
          this.edge(pt, marks[i + 1] ?? (tide ? [feet.x, feet.y, feet.z] : marks[0]!), 0, 0.018 * fade, tide ? sea : gold);
        if (!tide) this.ring(pt, INK_ART[model].radius, 0.012 * fade, rose, 0, 0.13, true);
      }
    }
    for (const mesh of [this.lines, this.leaves]) {
      if (!mesh.count) continue;
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16);
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) {
        mesh.instanceColor.clearUpdateRanges();
        mesh.instanceColor.addUpdateRange(0, mesh.count * 3);
        mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  clear(): void {
    this.active.length = this.lines.count = this.leaves.count = 0;
    this.heights.clear();
  }

  dispose(): void {
    this.clear();
    for (const mesh of [this.lines, this.leaves]) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.dispose();
    }
    this.material.dispose();
  }
}
