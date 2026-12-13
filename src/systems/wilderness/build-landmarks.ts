// Hot springs and summit lookouts as chunk geometry (see world/wilderness/landmarks.ts for
// where they stand). A spring is a still pool in a low stone basin, ringed with rocks; its
// steam and warmth come from the atmosphere system. A lookout is a
// cairn of stacked stones with a pole and a cloth flag, visible from the next hill over.
import * as THREE from 'three';
import { color } from '@/content/palette';
import type { GeometryBuilder } from '@/engine/render/geometry-builder';
import type { Vec3Like } from '@/engine/physics/world';
import type { WildChunk } from '@/world/wilderness/chunk';
import type { Wilderness } from '@/world/wilderness/generator';
import { type Lookout, type Spring, springLevel } from '@/world/wilderness/landmarks';
import { BOULDER } from './stone-shape';
import type { FlagSpec } from '@/engine/render/wind-flags';

const ROCK = BOULDER;
const plank = new THREE.BoxGeometry();

// Local axes keep the joints together even far from the world origin.
function joinery(g: GeometryBuilder, x: number, y: number, z: number, yaw: number) {
  const frame = new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z);
  const m = new THREE.Matrix4();
  return (u: number, v: number, w: number, width: number, height: number, depth: number,
    pigment: number, tilt = 0) => {
    m.makeRotationZ(tilt).scale(new THREE.Vector3(width, height, depth)).setPosition(u, v, w);
    g.meshSmooth(plank, m.premultiply(frame), pigment);
  };
}
/** Segments round a pool's rim. */
const RIM = 20;

/** 0..1 from a seed and a salt: each rock its own size and turn. */
const roll = (seed: number, k: number): number => {
  const h = Math.sin(seed * 0.001 + k * 12.9898) * 43758.5453;
  return h - Math.floor(h);
};

function appendSpring(s: Spring, w: Wilderness, g: GeometryBuilder): void {
  const level = springLevel(s, w);
  const water = color('water');
  const stone = color('rock');
  const up = { x: 0, y: 1, z: 0 };
  const rim = (k: number): { x: number; z: number } => ({
    x: s.x + Math.cos((k / RIM) * Math.PI * 2) * s.r,
    z: s.z + Math.sin((k / RIM) * Math.PI * 2) * s.r,
  });
  for (let k = 0; k < RIM; k++) {
    const a = rim(k);
    const b = rim(k + 1);
    // the water: a fan from the middle (a degenerate quad per wedge), counter-clockwise from above
    g.quad(
      { x: s.x, y: level, z: s.z },
      { x: b.x, y: level, z: b.z },
      { x: a.x, y: level, z: a.z },
      { x: s.x, y: level, z: s.z },
      up,
      water,
    );
    // the basin wall, down from the water's edge to the ground, facing out
    const out = {
      x: Math.cos(((k + 0.5) / RIM) * Math.PI * 2),
      y: 0,
      z: Math.sin(((k + 0.5) / RIM) * Math.PI * 2),
    };
    g.quad(
      { x: a.x, y: level + 0.12, z: a.z },
      { x: b.x, y: level + 0.12, z: b.z },
      { x: b.x, y: w.heightAt(b.x, b.z) - 0.2, z: b.z },
      { x: a.x, y: w.heightAt(a.x, a.z) - 0.2, z: a.z },
      out,
      stone,
    );
  }
  // a ring of rocks, big and small, round the rim
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const count = 12 + Math.floor(roll(s.seed, 0) * 6);
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + roll(s.seed, i + 1) * 0.3;
    const size = 0.35 + roll(s.seed, i + 40) * 0.6;
    const x = s.x + Math.cos(a) * (s.r + size * 0.4);
    const z = s.z + Math.sin(a) * (s.r + size * 0.4);
    q.setFromEuler(new THREE.Euler(roll(s.seed, i + 80), roll(s.seed, i + 90) * 6, 0));
    m.compose(
      new THREE.Vector3(x, Math.min(w.heightAt(x, z), level) + size * 0.25, z),
      q,
      new THREE.Vector3(size * 1.3, size * 0.75, size),
    );
    g.meshSmooth(ROCK, m, stone);
  }
  // A split timber flume over the rim. Sink the feet into the terrain
  // instead of guessing the shore height from the water surface.
  const a = Math.PI + (roll(s.seed, 99) - 0.5) * 2.6;
  const dx = Math.cos(a), dz = Math.sin(a);
  const x = s.x + dx * s.r, z = s.z + dz * s.r;
  const beam = joinery(g, x, level, z, Math.PI - a);
  const oak = color('bark'), cut = color('brown');
  for (const side of [-1, 1]) {
    const h = 1.24 + Math.max(0, level - w.heightAt(x + 0.27 * side * dz, z - 0.27 * side * dx));
    beam(0, 1.12 - h / 2, 0.27 * side, 0.15, h, 0.13, oak);
    beam(0.1, 1.02, 0.17 * side, 2.1, 0.19, 0.07, cut, -0.12);
    beam(0, 0.83, 0.27 * side, 0.17, 0.072, 0.16, color('sand'));
  }
  beam(0, 0.87, 0, 0.2, 0.12, 0.84, oak);
  beam(0.1, 0.95, 0, 2.1, 0.09, 0.34, oak, -0.12);
  // The pool shader expects a single upward-facing sheet. Bend the
  // spill into a narrowing blue ribbon where it leaves the trough.
  const lip = (u: number, v: number, side: number) =>
    ({ x: x - u * dx + side * dz, y: level + v, z: z - u * dz - side * dx });
  g.quad(lip(-0.93, 1.15, -0.13), lip(-0.93, 1.15, 0.13),
    lip(1.15, 0.9, 0.13), lip(1.15, 0.9, -0.13), up, water);
  for (const side of [-1, 1]) {
    const normal = { x: -dx * side, y: 0, z: -dz * side };
    g.quad(lip(1.15, 0.9, -0.13 * side), lip(1.15, 0.9, 0.13 * side),
      lip(1.29, 0.72, 0.09 * side), lip(1.29, 0.72, -0.09 * side), normal, color('sky'));
    g.quad(lip(1.29, 0.72, -0.09 * side), lip(1.29, 0.72, 0.09 * side),
      lip(1.34, -0.02, 0.05 * side), lip(1.34, -0.02, -0.05 * side), normal, color('sky'));
  }
}

function appendLookout(l: Lookout, w: Wilderness, g: GeometryBuilder): void {
  const stone = color('rock');
  const wood = color('bark');
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  // a cairn: flat stones stacked, smaller toward the top
  let y = w.heightAt(l.x, l.z) - 0.1;
  // stacked by hand: each stone its own size and set, the pile leaning as it climbs
  let lean = 0;
  for (let i = 0; i < 6; i++) {
    const size = (0.85 - i * 0.1) * (0.8 + 0.4 * roll(l.seed, i + 30));
    const h = size * (0.32 + 0.2 * roll(l.seed, i + 40));
    q.setFromEuler(
      new THREE.Euler(
        (roll(l.seed, i + 50) - 0.5) * 0.3,
        roll(l.seed, i) * 6,
        (roll(l.seed, i + 10) - 0.5) * 0.3,
      ),
    );
    lean += (roll(l.seed, i + 20) - 0.5) * 0.14;
    const side = (roll(l.seed, i + 60) - 0.5) * 0.14;
    m.compose(
      new THREE.Vector3(l.x + lean, y + h, l.z + side),
      q,
      new THREE.Vector3(size, h, size * (0.75 + 0.3 * roll(l.seed, i + 70))),
    );
    g.meshSmooth(ROCK, m, stone);
    y += h * 1.55;
  }
  // a pole out of the top of the pile, with a cloth flag
  const top = y + 1.6;
  const px = l.x + lean;
  g.box(
    { x: px - 0.05, y: y - 0.3, z: l.z - 0.05 },
    { x: px + 0.05, y: top, z: l.z + 0.05 },
    { px: wood, nx: wood, pz: wood, nz: wood, py: wood },
  );
  // Walkers tie scraps under the summit flag. Keep the crossbar below
  // the animated cloth, and use its local colour for the newest knot.
  const tie = joinery(g, px, top - 0.76, l.z, (roll(l.seed, 101) - 0.5) * 1.4);
  tie(-0.19, 0, 0, 1.87, 0.085, 0.1, wood, -0.07);
  tie(0, 0, 0, 0.14, 0.19, 0.14, color('sand'));
  const scraps = [[-0.97, color('cream')], [-0.73, l.flag], [-0.41, color('orange')],
    [0.31, color('cream')], [0.59, l.flag]] as const;
  for (const [i, [u, pigment]] of scraps.entries()) {
    const v = -0.07 * u;
    const len = 0.28 + 0.39 * roll(l.seed, 120 + i);
    const angle = 0.08 + 0.28 * roll(l.seed, 130 + i);
    tie(u, v, 0, 0.09, 0.12, 0.13, pigment);
    tie(u + 0.5 * len * Math.sin(angle), v - 0.5 * len * Math.cos(angle), 0.042,
      0.076, len, 0.024, pigment, angle);
  }
  // A descending arc of smaller offerings echoes the summit silhouette.
  // Keep them ankle-high and leave the opposite side open for the ascent.
  const start = roll(l.seed, 150) * Math.PI * 2;
  for (let i = 0; i < 4; i++) {
    const a = start + i * 0.57, r = 1.14 + 0.43 * i;
    const x = l.x + r * Math.cos(a), z = l.z + r * Math.sin(a);
    let base = w.heightAt(x, z) - 0.045;
    for (let j = 0; j < (i < 2 ? 3 : 2); j++) {
      const width = (0.36 - i * 0.05) * (1 - j * 0.24);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), a + j);
      m.compose(new THREE.Vector3(x + 0.017 * j, base + width * 0.24, z), q,
        new THREE.Vector3(width, width * 0.3, width * 0.82));
      g.meshSmooth(ROCK, m, j === 2 ? color('stone') : stone);
      base += width * 0.41;
    }
  }
}

/** Same seeded stone stack as appendLookout; the cloth is separate from the static pole. */
export function lookoutFlag(l: Lookout, w: Wilderness): FlagSpec {
  let y = w.heightAt(l.x, l.z) - 0.1,
    lean = 0;
  for (let i = 0; i < 6; i++) {
    const size = (0.85 - i * 0.1) * (0.8 + 0.4 * roll(l.seed, i + 30));
    y += size * (0.32 + 0.2 * roll(l.seed, i + 40)) * 1.55;
    lean += (roll(l.seed, i + 20) - 0.5) * 0.14;
  }
  return {
    x: l.x + lean,
    y: y + 1.55,
    z: l.z,
    width: 0.9,
    height: 0.5,
    color: l.flag,
    phase: roll(l.seed, 110) * Math.PI * 2,
  };
}

/** The chunk's hot springs and lookouts, laid onto `g`. */
export function appendLandmarks(chunk: WildChunk, w: Wilderness, g: GeometryBuilder): void {
  for (const s of chunk.springs) appendSpring(s, w, g);
  for (const l of chunk.lookouts) appendLookout(l, w, g);
}

/** Colliders: a lookout's cairn is solid; a spring's pool can be waded into. */
export function addLandmarkColliders(
  chunk: WildChunk,
  physics: { addBox(group: string, min: Vec3Like, max: Vec3Like): unknown },
  group: string,
): void {
  for (const l of chunk.lookouts)
    physics.addBox(
      group,
      { x: l.x - 0.75, y: l.y - 0.2, z: l.z - 0.75 },
      { x: l.x + 0.75, y: l.y + 2, z: l.z + 0.75 },
    );
}
