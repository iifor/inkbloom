import * as THREE from 'three';
import { color } from '@/content/palette';
import { TUNING } from '@/content/tuning';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { makeInkMaterial, NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import { seasonBlend } from '@/world/climate/calendar';
import { hashInts, unit } from '@/world/math/hash';
import { smoothstep } from '@/world/math/noise';
import { chunkKey, type Tree, type WildChunk } from '@/world/wilderness/chunk';
import { WATER_LEVEL, type Wilderness } from '@/world/wilderness/generator';
import { sheet } from './plant-geometry';
import { treePalette } from './tree-geometry';

const TREES = 8, LEAVES = 92, PETALS = 48;
const DYES = ['orange', 'orange', 'yellow', 'clayTile', 'brown', 'red'] as const;

interface Piece {
  x: number; y: number; z: number;
  tint: number; yaw: number; size: number; rank: number;
  flight?: {
    x: number; y: number; z: number; start: number; duration: number;
    height: number; spin: number;
  };
}

function blade() {
  const g = new GeometryBuilder();
  const shape = sheet(6, 2, (t, side) => {
    const width = Math.sin(t * Math.PI) ** 0.82 * (0.061 + 0.03 * t);
    return new THREE.Vector3(-side * width, 0.024 * t * t + 0.014 * (1 - Math.abs(side)), (t - 0.5) * 0.26);
  });
  g.mesh(shape, new THREE.Matrix4(), color('yellow'));
  shape.dispose();
  return g.build();
}

/** One small camera-local batch, with stable positions on the ground. Lift the
 * existing leaf, then keep it where it lands until the tree streams out. */
export class LeafLitter {
  private readonly chunks = new Map<string, Tree[]>();
  private readonly beds = new Map<Tree, Piece[]>();
  private readonly petals: Piece[] = [];
  private readonly pose = new THREE.Object3D();
  private readonly dye = new THREE.Color();
  private readonly material = makeInkMaterial({ side: THREE.DoubleSide });
  readonly mesh = new THREE.InstancedMesh(blade(), this.material, TREES * LEAVES + PETALS);
  private cx = Infinity;
  private cz = Infinity;
  private serial = 0;

  constructor(private readonly world: Pick<Wilderness, 'seed' | 'heightAt'>, root: THREE.Group) {
    this.mesh.name = 'meadow-litter';
    this.mesh.layers.set(NO_SHADOW_LAYER);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array((TREES * LEAVES + PETALS) * 3), 3);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    root.add(this.mesh);
  }

  add(chunk: Pick<WildChunk, 'trees' | 'cx' | 'cz'>): () => void {
    const key = chunkKey(chunk.cx, chunk.cz);
    const trees = chunk.trees.filter(t => t.kind !== 'bamboo' && t.kind !== 'palm' && treePalette(t) !== color('cedar'));
    this.chunks.set(key, trees);
    this.cx = Infinity;
    return () => {
      this.chunks.delete(key);
      for (const t of trees) this.beds.delete(t);
      this.cx = Infinity;
    };
  }

  coverAt(x: number, z: number): number {
    let cover = 0;
    for (const t of this.beds.keys()) {
      const d = Math.hypot(t.x - x, t.z - z) / t.crown;
      cover = Math.max(cover, 1 - smoothstep(0.66, 1.62, d));
    }
    return cover;
  }

  private scatter(t: Tree): Piece[] {
    const pieces: Piece[] = [];
    const seed = hashInts(this.world.seed, Math.round(t.x * 10), Math.round(t.z * 10));
    for (let i = 0; i < LEAVES; ++i) {
      const a = 6.283 * unit(hashInts(seed, i, 1));
      const distance = t.crown * (0.27 + 1.26 * unit(hashInts(seed, i, 2)));
      const x = t.x + Math.sin(a) * distance, z = t.z + Math.cos(a) * distance;
      const y = this.world.heightAt(x, z);
      if (y < WATER_LEVEL + 0.08 || Math.abs(y - t.y) > 0.65 * distance + 0.4) continue;
      const tint = color(DYES[Math.floor(DYES.length * unit(hashInts(seed, i, 3)))]!);
      pieces.push({ x, y: y + 0.038, z, tint, size: 0.56 + 0.49 * unit(hashInts(seed, i, 4)),
        yaw: unit(hashInts(seed, i, 5)) * 6.283, rank: unit(hashInts(seed, i, 6)) });
    }
    return pieces;
  }

  private refresh(x: number, z: number): void {
    if ((x - this.cx) ** 2 + (z - this.cz) ** 2 < 2.25) return;
    this.cx = x; this.cz = z;
    const span = TUNING.world.chunkSize;
    const distance = (t: Tree) => (t.x - x) ** 2 + (t.z - z) ** 2;
    const local: Tree[] = [];
    for (let i = Math.floor((x - 19) / span); i <= Math.floor((x + 19) / span); ++i) {
      for (let k = Math.floor((z - 19) / span); k <= Math.floor((z + 19) / span); ++k) {
        const trees = this.chunks.get(chunkKey(i, k));
        if (trees) for (const t of trees) if (distance(t) < (12 + t.crown) ** 2) local.push(t);
      }
    }
    const nearest = local.sort((a, b) => distance(a) - distance(b)).slice(0, TREES);
    for (const t of this.beds.keys()) if (!nearest.includes(t)) this.beds.delete(t);
    for (const t of nearest) {
      if (this.beds.has(t)) continue;
      this.beds.set(t, this.scatter(t));
      // At most one terrain survey per frame, even arriving in a dense forest.
      if (this.beds.size < nearest.length) this.cx = Infinity;
      break;
    }
  }

  private amount = 0;

  disturb(x: number, z: number, yaw: number, force: number, time: number,
    wind: { windX: number; windZ: number; wet: number },
    flower?: { x: number; y: number; z: number; tint: number },
  ): void {
    const power = force * (1 - 0.57 * wind.wet);
    const lift = (p: Piece, petal: boolean) => {
      const seed = hashInts(this.world.seed, this.serial++);
      const angle = Math.atan2(p.x - x, p.z - z) + (unit(seed) - 0.5) * 1.7;
      const speed = (0.29 + 0.81 * power) * (0.65 + unit(hashInts(seed, 1)) * 0.7);
      const drift = (petal ? 0.19 : 0.085) * (0.45 + power);
      const tx = p.x + speed * Math.sin(angle) + 0.21 * Math.sin(yaw) + wind.windX * drift;
      const tz = p.z + speed * Math.cos(angle) + 0.21 * Math.cos(yaw) + wind.windZ * drift;
      const ty = this.world.heightAt(tx, tz) + 0.035;
      if (ty < WATER_LEVEL + 0.035 || Math.abs(ty - p.y) > 1.6) return;
      p.flight = { x: p.x, y: p.y, z: p.z, start: time,
        duration: (petal ? 0.96 : 0.44) + 0.54 * power + 0.24 * unit(hashInts(seed, 2)),
        height: (0.18 + 0.57 * power) * (0.54 + 0.65 * unit(hashInts(seed, 3))),
        spin: (unit(hashInts(seed, 4)) - 0.5) * 10 };
      p.x = tx; p.y = ty; p.z = tz;
    };
    let remaining = 5 + Math.floor(9 * power);
    for (const leaves of this.beds.values()) {
      for (const p of leaves) {
        if (remaining === 0) break;
        if (p.flight || p.rank >= this.amount || (p.x - x) ** 2 + (p.z - z) ** 2 > (0.58 + power * 0.43) ** 2) continue;
        lift(p, false);
        remaining--;
      }
    }
    if (flower) {
      const count = 2 + Math.floor(4 * power);
      for (let i = 0; i < count && this.petals.length < PETALS; i++) {
        const p: Piece = { ...flower, size: 0.33 + 0.11 * (i % 3), yaw: i * 2.4, rank: 0 };
        lift(p, true);
        if (p.flight) this.petals.push(p);
      }
    }
  }

  private draw(p: Piece, time: number, scale: number): void {
    const pose = this.pose;
    const f = p.flight;
    if (f) {
      const t = Math.min(1, Math.max(0, (time - f.start) / f.duration));
      const arch = 4 * t * (1 - t);
      const drift = t * (1.65 - 0.65 * t);
      const flutter = Math.sin(f.spin + 11 * t);
      pose.position.set(
        f.x + (p.x - f.x) * drift + 0.14 * arch * flutter,
        f.y + (p.y - f.y) * t + arch * (f.height + 0.04 * flutter),
        f.z + (p.z - f.z) * drift - 0.12 * arch * Math.cos(f.spin + 9 * t),
      );
      pose.rotation.set(arch * flutter, p.yaw + f.spin * drift, 1.35 * arch * Math.cos(t * 9.2), 'YXZ');
    } else {
      pose.position.set(p.x, p.y, p.z);
      pose.rotation.set(0, p.yaw, 0);
    }
    pose.position.sub(this.mesh.position);
    pose.scale.setScalar(p.size * scale);
    pose.updateMatrix();
    this.mesh.setMatrixAt(this.mesh.count, pose.matrix);
    this.mesh.setColorAt(this.mesh.count++, this.dye.setRGB(p.tint, 0, 0));
  }

  update(p: THREE.Vector3, year: number, snow: number, time: number): void {
    const s = seasonBlend(year);
    const autumn = (s.from === 2 ? 1 - s.t : 0) + (s.to === 2 ? s.t : 0);
    this.amount = smoothstep(0.22, 0.89, autumn) * (1 - smoothstep(0.03, 0.32, snow));
    this.mesh.count = 0;
    this.mesh.position.copy(p);
    if (this.amount > 0) {
      this.refresh(p.x, p.z);
      for (const leaves of this.beds.values()) {
        for (const leaf of leaves) {
          if (leaf.flight && time >= leaf.flight.start + leaf.flight.duration) {
            leaf.yaw += leaf.flight.spin;
            leaf.flight = undefined;
          }
          if (leaf.rank >= this.amount) continue;
          const d2 = (leaf.x - p.x) ** 2 + (leaf.z - p.z) ** 2;
          if (d2 > 121 || Math.abs(leaf.y - p.y) > 6) continue;
          this.draw(leaf, time, (1 - smoothstep(49, 121, d2)) * smoothstep(0, 0.08, this.amount - leaf.rank));
        }
      }
    } else if (this.beds.size) {
      this.beds.clear();
      this.cx = Infinity;
    }
    for (let i = this.petals.length - 1; i >= 0; --i) {
      const petal = this.petals[i]!, f = petal.flight!;
      const age = time - f.start - f.duration;
      if (age > 0.78 || (petal.x - p.x) ** 2 + (petal.z - p.z) ** 2 > 324) this.petals.splice(i, 1);
      else this.draw(petal, time, 1 - smoothstep(0, 0.78, age));
    }
    this.mesh.visible = this.mesh.count > 0;
    if (this.mesh.visible) {
      this.mesh.instanceMatrix.needsUpdate = this.mesh.instanceColor!.needsUpdate = true;
    }
  }

  clear(): void {
    this.mesh.visible = false;
    this.beds.clear();
    this.petals.length = 0;
    this.cx = Infinity;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.chunks.clear();
  }
}
