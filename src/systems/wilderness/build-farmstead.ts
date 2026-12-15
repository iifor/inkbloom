import * as THREE from 'three';
import { color } from '@/content/palette';
import { BOULDER } from './stone-shape';
import { BUILDINGS } from '@/content/templates';
import type { ColliderData, Vec3Like } from '@/engine/physics/world';
import type { GeometryBuilder } from '@/engine/render/geometry-builder';
import { hashInts } from '@/world/math/hash';
import type { Farmstead } from '@/world/wilderness/farmsteads';
import type { Wilderness } from '@/world/wilderness/generator';
import { buildCountryHouse } from '@/systems/city/country-house';
import { appendClosedFarmDoor, type FarmDoor } from './farm-door';

type BoxSink = (min: Vec3Like, max: Vec3Like, data?: ColliderData) => void;
/** The worker bakes the fixed structures. Replay the game-side effects in their
 * original order, including the gap in the wall for each moving door. */
export type FarmPlacement =
  | { kind: 'box'; min: Vec3Like; max: Vec3Like; data?: ColliderData }
  | { kind: 'door'; door: FarmDoor }
  | { kind: 'clearing'; x: number; z: number; hw: number; hd: number };

export function bakeFarmstead(g: GeometryBuilder, w: Pick<Wilderness, 'heightAt'>, farm: Farmstead): FarmPlacement[] {
  const placements: FarmPlacement[] = [];
  buildFarmstead(g, w, farm,
    (min, max, data) => placements.push({ kind: 'box', min, max, data }),
    door => placements.push({ kind: 'door', door }),
    (x, z, hw, hd) => placements.push({ kind: 'clearing', x, z, hw, hd }),
  );
  return placements;
}

export function placeFarmstead(
  placements: readonly FarmPlacement[],
  collide: BoxSink,
  addDoor: (door: FarmDoor) => void,
  clear: (x: number, z: number, hw: number, hd: number) => void,
): void {
  for (const p of placements) {
    if (p.kind === 'box') collide(p.min, p.max, p.data);
    else if (p.kind === 'door') addDoor(p.door);
    else clear(p.x, p.z, p.hw, p.hd);
  }
}

const rock = color('rock');
const wood = color('bark');
const rail = color('brown');
const v = (x: number, y: number, z: number) => ({ x, y, z });
const faces = (c: number) => ({ px: c, nx: c, py: c, ny: c, pz: c, nz: c });
const pillow = new THREE.SphereGeometry(1, 10, 6);
const earthenBowl = new THREE.LatheGeometry([
  new THREE.Vector2(0, 0), new THREE.Vector2(0.075, 0), new THREE.Vector2(0.145, 0.09),
  new THREE.Vector2(0.132, 0.09), new THREE.Vector2(0.065, 0.018), new THREE.Vector2(0, 0.018),
], 12);

export function buildCot(g: GeometryBuilder, collide: BoxSink, x: number, y: number, z: number, front: number, quilt: number) {
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, tint: number) => {
    const a = z + front * z0, b = z + front * z1;
    g.box(v(x + x0, y + y0, Math.min(a, b)), v(x + x1, y + y1, Math.max(a, b)), faces(tint));
  };
  for (const side of [-0.41, 0.41])
    for (const end of [-0.88, 0.88])
      box(side - 0.05, 0.025, end - 0.05, side + 0.05, 0.31, end + 0.05, wood);
  box(-0.49, 0.28, -1.075, 0.49, 0.38, 1.075, rail);
  box(-0.46, 0.38, -1.065, 0.46, 0.52, 1.065, color('cream'));
  box(-0.475, 0.4, -0.21, 0.475, 0.54, 1.065, quilt);
  box(-0.48, 0.49, -0.24, 0.48, 0.56, -0.12, quilt);
  g.meshSmooth(pillow, new THREE.Matrix4().makeScale(0.36, 0.09, 0.39).setPosition(x, y + 0.54, z - front * 0.68), color('cream'));
  collide(v(x - 0.49, y + 0.025, z - 1.075), v(x + 0.49, y + 0.54, z + 1.075),
    { bedYaw: front > 0 ? Math.PI : 0 });
}

export function feedSurfaceY(w: Pick<Wilderness, 'heightAt'>, x: number, z: number) {
  return Math.max(w.heightAt(x, z - 0.85), w.heightAt(x, z + 0.85)) + 0.45;
}

export function buildFeedTrough(
  g: GeometryBuilder,
  w: Pick<Wilderness, 'heightAt'>,
  x: number,
  z: number,
  collide: BoxSink,
) {
  const base = feedSurfaceY(w, x, z) - 0.26;
  for (const end of [-0.75, 0.75]) {
    g.box(
      v(x - 0.27, w.heightAt(x, z + end) - 0.12, z + end - 0.07),
      v(x + 0.27, base + 0.02, z + end + 0.07),
      faces(wood),
    );
  }
  g.box(v(x - 0.34, base, z - 0.94), v(x + 0.34, base + 0.12, z + 0.94), faces(wood));
  for (const side of [-0.31, 0.31]) {
    // A lowered feeding opening in each long board lets the muzzle reach the grain.
    const x0 = x + side - 0.04, x1 = x + side + 0.04;
    g.box(v(x0, base, z - 0.94), v(x1, base + 0.25, z + 0.94), faces(rail));
    for (const end of [-0.94, 0.48])
      g.box(v(x0, base + 0.25, z + end), v(x1, base + 0.34, z + end + 0.46), faces(rail));
  }
  for (const end of [-0.9, 0.9])
    g.box(v(x - 0.27, base, z + end - 0.04), v(x + 0.27, base + 0.34, z + end + 0.04), faces(rail));
  g.box(v(x - 0.27, base + 0.12, z - 0.85), v(x + 0.27, base + 0.26, z + 0.85), faces(color('sand')));
  collide(v(x - 0.35, base - 0.2, z - 0.94), v(x + 0.35, base + 0.34, z + 0.94));
}

export function buildFarmstead(
  g: GeometryBuilder,
  w: Pick<Wilderness, 'heightAt'>,
  yard: Farmstead,
  collide: BoxSink,
  addDoor: (door: FarmDoor) => void = (door) => appendClosedFarmDoor(g, door),
  bareGround?: (x: number, z: number, hw: number, hd: number) => void,
): void {
  const solid = (min: Vec3Like, max: Vec3Like, tint: number, data?: ColliderData): void => {
    g.box(min, max, faces(tint));
    collide(min, max, data);
  };
  const landings: { x: number; z: number }[] = [];
  for (const [i, b] of yard.buildings.entries()) {
    const template = b.barn ? BUILDINGS[2] : BUILDINGS[0];
    const pick = (values: readonly number[], salt: number) =>
      values[hashInts(yard.seed, i, salt) % values.length]!;
    const x0 = b.x - b.hw,
      x1 = b.x + b.hw;
    const z0 = b.z - b.hd,
      z1 = b.z + b.hd;
    const doorColor = pick(template.doors, 3);
    solid(v(x0 - 0.2, b.foot, z0 - 0.2), v(x1 + 0.2, b.base, z1 + 0.2), rock);
    buildCountryHouse(
      g,
      {
        x0,
        x1,
        z0,
        z1,
        base: b.base,
        foot: b.foot,
        enterable: true,
        height: b.height,
        front: yard.front === 1 ? 'pz' : 'nz',
        doorAt: b.x,
        style: template.key,
        plaster: b.barn ? rail : pick(template.walls, 1),
        tile: pick(template.roofs, 2),
        doorColor,
      },
      collide,
    );
    const frontZ = b.z + yard.front * b.hd;
    addDoor({ x: b.x, y: b.base, z: frontZ, front: yard.front, tint: doorColor });
    solid(v(x0 + 0.19, b.base - 0.025, z0 + 0.19), v(x1 - 0.19, b.base + 0.025, z1 - 0.19), rail,
      { tag: 'walk-surface' });
    for (let k = 1; k < Math.floor((x1 - x0 - 0.38) / 0.34); k++) {
      const seam = x0 + 0.19 + k * 0.34;
      g.box(v(seam, b.base + 0.024, z0 + 0.19), v(seam + 0.01, b.base + 0.027, z1 - 0.19), faces(wood));
    }
    // A bench or a pair of crates beside the back wall leaves the entrance clear.
    const back = b.z - yard.front * (b.hd - 0.65);
    if (b.barn) {
      for (const offset of [-0.85, 0.85])
        solid(
          v(b.x + offset - 0.46, b.base, back - 0.39),
          v(b.x + offset + 0.46, b.base + (offset < 0 ? 0.78 : 0.59), back + 0.39),
          rail,
        );
    } else {
      for (let slot = 0; slot < b.residents; slot++) {
        const side = slot % 2 === 0 ? -1 : 1;
        const x = b.x + side * (b.hw - 0.86);
        const z = b.z - yard.front * (b.hd - 1.32 - Math.floor(slot / 2) * 2.17);
        buildCot(g, collide, x, b.base, z, yard.front, pick(template.doors, 12 + slot));
      }
      solid(v(b.x - 1.04, b.base + 0.31, back - 0.28), v(b.x + 1.04, b.base + 0.42, back + 0.28), rail,
        { benchYaw: yard.front === 1 ? Math.PI : 0 });
      for (const x of [b.x - 0.88, b.x + 0.73])
        g.box(v(x, b.base, back - 0.23), v(x + 0.15, b.base + 0.31, back + 0.23), faces(wood));
      // Keep the food preparation surface in the unused front corner, across from the beds.
      const tx = x1 - 0.74, tz = frontZ - yard.front * 0.95;
      solid(v(tx - 0.36, b.base + 0.74, tz - 0.52), v(tx + 0.36, b.base + 0.81, tz + 0.52), rail);
      for (const dx of [-0.27, 0.27]) for (const dz of [-0.43, 0.43]) {
        const x = tx + dx, z = tz + dz;
        solid(v(x - 0.04, b.base + 0.025, z - 0.04), v(x + 0.04, b.base + 0.74, z + 0.04), wood);
      }
      g.meshSmooth(earthenBowl, new THREE.Matrix4().makeTranslation(tx, b.base + 0.81, tz),
        color('clayTile'));
    }
    const soil = (d: number) =>
      Math.min(...[-1, 0, 1].map((offset) => w.heightAt(b.x + offset, frontZ + yard.front * d)));
    let near = 0.2;
    let far = 0.88;
    let top = b.base - 0.02;
    for (let k = 0; k < 6; k++) {
      const floor = Math.min(b.foot, soil(near), soil(far)) - 0.12;
      const a = frontZ + yard.front * near;
      const edge = frontZ + yard.front * far;
      solid(v(b.x - 1.1, floor, Math.min(a, edge)), v(b.x + 1.1, top, Math.max(a, edge)), rock, {
        tag: 'walk-surface',
      });
      if (top - soil(far + 0.38) <= 0.28) break;
      if (k === 5) break;
      near = far;
      far += 0.38;
      top -= 0.22;
    }
    landings.push({ x: b.x, z: frontZ + yard.front * (far + 0.35) });
    bareGround?.(b.x, frontZ + yard.front * far / 2, 1.25, far / 2 + 0.25);
  }

  const { x, z, hw, hd, front } = yard;
  const entry = z + front * hd;
  const back = z - front * hd;
  // A shared path through the gate, with branches ending at the lowest doorsteps.
  const stone = new THREE.Object3D();
  const up = new THREE.Vector3(0, 1, 0);
  const normal = new THREE.Vector3();
  let laid = 0;
  function pave(ax: number, az: number, bx: number, bz: number, includeStart: boolean) {
    const length = Math.hypot(bx - ax, bz - az);
    if (length < 0.2) return;
    // Each run follows one yard axis. Reserve its full width when meadow grass streams in.
    bareGround?.((ax + bx) / 2, (az + bz) / 2, Math.abs(bx - ax) / 2 + 0.7, Math.abs(bz - az) / 2 + 0.7);
    const count = Math.ceil(length / 0.78);
    for (let i = includeStart ? 0 : 1; i <= count; i++) {
      const t = i / count;
      const variation = (hashInts(yard.seed, laid++, 79) % 1000) / 1000;
      const offset = (variation - 0.5) * 0.18;
      const px = ax + (bx - ax) * t - (bz - az) * offset / length;
      const pz = az + (bz - az) * t + (bx - ax) * offset / length;
      normal.set(w.heightAt(px - 0.5, pz) - w.heightAt(px + 0.5, pz), 1,
        w.heightAt(px, pz - 0.5) - w.heightAt(px, pz + 0.5)).normalize();
      stone.position.set(px, w.heightAt(px, pz), pz);
      stone.quaternion.setFromUnitVectors(up, normal);
      stone.rotateY(Math.atan2(bx - ax, bz - az) + offset * 2);
      stone.scale.set(0.43 + variation * 0.09, 0.045, 0.31);
      stone.updateMatrix();
      g.meshSmooth(BOULDER, stone.matrix, variation < 0.3 ? color('stone') : rock);
    }
  }
  if (landings.length) {
    const deepest = landings.reduce((a, b) => a.z * front < b.z * front ? a : b);
    pave(x, entry + front * 0.45, x, deepest.z, true);
    for (const end of landings) pave(x, end.z, end.x, end.z, false);
    if (yard.approachZ !== undefined) pave(x, entry + front * 0.45, x, yard.approachZ, false);
  }
  // Timber at the gateway, low fieldstone on the other sides of some yards.
  const run = (ax: number, az: number, bx: number, bz: number, wall: boolean): void => {
    const bays = Math.ceil(Math.hypot(bx - ax, bz - az) / 2.25);
    const height = wall ? 0.86 : 1.08;
    const thickness = wall ? 0.24 : 0.08;
    const padX = ax === bx ? thickness : 0;
    const padZ = az === bz ? thickness : 0;
    let px = ax,
      pz = az,
      py = w.heightAt(ax, az);
    for (let i = 1; i <= bays; i++) {
      const t = i / bays;
      const nx = ax + (bx - ax) * t;
      const nz = az + (bz - az) * t;
      const ny = w.heightAt(nx, nz);
      const lo = Math.min(py, ny) - 0.24;
      const mid = (py + ny) / 2;
      const x0 = Math.min(px, nx) - padX,
        x1 = Math.max(px, nx) + padX;
      const z0 = Math.min(pz, nz) - padZ,
        z1 = Math.max(pz, nz) + padZ;
      if (wall) {
        solid(v(x0, lo, z0), v(x1, mid + height, z1), i % 4 === 1 ? color('stone') : rock);
      } else {
        for (const y of [mid + 0.4, mid + 0.78]) g.box(v(x0, y, z0), v(x1, y + 0.11, z1), faces(rail));
        collide(v(x0, lo, z0), v(x1, mid + height, z1));
        if (i === 1)
          g.box(v(px - 0.12, py - 0.16, pz - 0.12), v(px + 0.12, py + height, pz + 0.12), faces(wood));
        g.box(v(nx - 0.12, ny - 0.16, nz - 0.12), v(nx + 0.12, ny + height, nz + 0.12), faces(wood));
      }
      [px, pz, py] = [nx, nz, ny];
    }
  };
  run(x - hw, entry, x - 1.55, entry, false);
  run(x + 1.55, entry, x + hw, entry, false);
  run(x - hw, entry, x - hw, back, yard.stoneWall);
  run(x + hw, entry, x + hw, back, yard.stoneWall);
  run(x - hw, back, x + hw, back, yard.stoneWall);
}
