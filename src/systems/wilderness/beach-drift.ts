import * as THREE from 'three';
import { color } from '@/content/palette';
import type { GeometryBuilder } from '@/engine/render/geometry-builder';
import { hashAt } from '@/world/math/hash';
import { Rng } from '@/world/math/rng';
import { WATER_LEVEL } from '@/world/wilderness/water-level';
import { sheet } from './plant-geometry';
import { PEBBLE } from './stone-shape';

// A curved fan with radial folds, a narrow hinge and a scalloped lip.
// Both templates are indexed once and batched into the terrain draw.
const shell = sheet(4, 16, (t, side) => {
  const angle = side * 1.10;
  const rib = Math.cos(8 * Math.PI * side);
  const radius = 0.105 + t * (1 + 0.049 * rib * t);
  const height = (0.32 * Math.sin(Math.PI * t) + 0.055 * (1 + rib) * t) * (1 - side * side * 0.86);
  return new THREE.Vector3(Math.sin(angle) * radius, height, 0.57 - Math.cos(angle) * radius);
});

const wrack = sheet(8, 2, (t, side) => {
  const width = 0.035 + 0.12 * Math.sin(t * 3.14);
  return new THREE.Vector3(Math.sin(t * 7.4) * 0.12 + width * side,
    0.035 + 0.09 * Math.sin(6.1 * t) ** 2 + 0.041 * (1 - Math.abs(side)), -t);
});

/** Low tide leaves groups of shells, shingle, and occasional strands of
 * kelp. The objects rest on the actual triangle, without new colliders. */
export function appendBeachDrift(
  g: GeometryBuilder, seed: number, x0: number, z0: number, x: number, z: number,
  step: number, yAt: (x: number, z: number) => number, yaw: number, distance: number,
): void {
  const rng = new Rng(hashAt(seed, 'beach-drift', (x0 + x) / step - 0.5, (z0 + z) / step - 0.5));
  const strand = distance > -1.8 && distance < 8;
  if (!rng.chance(strand ? 0.66 : 0.23)) return;
  const px = x + rng.range(-0.24, 0.24) * step;
  const pz = z + rng.range(-0.24, 0.24) * step;
  const matrix = new THREE.Matrix4();
  const place = (dx: number, dz: number, lift: number, turn: number, w: number, h: number, l: number) => {
    const u = px + Math.cos(yaw) * dx + Math.sin(yaw) * dz;
    const v = pz - Math.sin(yaw) * dx + Math.cos(yaw) * dz;
    matrix.makeRotationY(turn).scale(new THREE.Vector3(w, h, l));
    matrix.setPosition(x0 + u, yAt(u, v) + lift, z0 + v);
  };
  const count = rng.int(3, 10);
  for (let j = 0; j < count; j++) {
    const r = rng.range(0.038, 0.14);
    place(rng.range(-1.38, 1.38), rng.range(-0.48, 0.48), r * 0.085,
      rng.range(0, 6.28), r, r * rng.range(0.24, 0.54), r * rng.range(0.6, 0.94));
    g.meshSmooth(PEBBLE, matrix, rng.chance(0.48) ? color('stone') : rng.chance(0.65) ? color('rock') : color('brown'));
  }
  const shells = strand ? rng.int(1, 3) : Number(rng.chance(0.44));
  for (let j = 0; j < shells; j++) {
    const r = rng.range(0.079, 0.155);
    place(rng.range(-1.28, 1.28), rng.range(-0.78, 0.78), r * 0.042,
      rng.range(0, 6.28), r, r, r * rng.range(0.91, 1.23));
    g.meshSmooth(shell, matrix, rng.chance(0.78) ? color('cream') : color('skinWarm'));
  }
  if (Math.abs(yAt(px, pz) - WATER_LEVEL) < 0.22 && rng.chance(0.23)) {
    const turn = yaw + Math.PI / 2;
    for (let j = 0; j < 3; j++) {
      const r = rng.range(0.31, 0.72);
      place(0.42, 0.0, 0, turn + rng.range(-0.68, 0.68), r * 0.6, r * 0.62, r);
      g.meshSmooth(wrack, matrix, j ? color('forest') : color('teal'));
    }
  }
}
