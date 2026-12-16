import { Vector3 } from 'three';
import { it, expect } from 'vitest';
import { TUNING } from '@/content/tuning';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { PhysicsWorld, makeBody } from '@/engine/physics/world';
import { buildCathedral } from '@/systems/city/cathedral';
import {
  cathedralPoint,
  onCathedralPlot,
  STAIR_RISE,
  STAIR_TREAD,
  PLINTH_FRONT,
} from '@/world/city/cathedral';
import { cityApproachClearance } from '@/world/city/approach-clearance';
import { generateCity, groundAt, placeCity, rectsOverlap, townLayout } from '@/world/city/layout';
import { villageLawnKind } from '@/world/city/lawn';
import { cityFlightClearance } from '@/world/city/flight-clearance';
import { travelAltar } from '@/world/city/travel-altar';
import { createWilderness } from '@/world/wilderness/generator';

it('uses clear, square-facing sites in towns without losing the well or altar', () => {
  for (const chunks of [1, 2]) expect(generateCity('hamlet', 76, chunks).cathedral).toBeFalsy();
  for (const chunks of [3, 4, 5]) {
    const city = generateCity('town', 76, chunks);
    const h = city.cathedral!;
    expect(h).toBeTruthy();
    expect(onCathedralPlot(h, city.square, city.square.r)).toBe(false);
    expect(onCathedralPlot(h, travelAltar(city)!, 3.1)).toBe(false);
    expect(city.trees.some((p) => onCathedralPlot(h, p, 3))).toBe(false);
    const front = cathedralPoint(h, 0, 11);
    expect(Math.hypot(front.x - city.square.x, front.z - city.square.z)).toBeLessThanOrEqual(48.01);
    const plot = { ...h, hw: 7.5 * h.scale, hd: 11.3 * h.scale };
    expect(city.buildings.some((b) => rectsOverlap(plot, b))).toBe(false);
    for (const st of city.streets)
      expect(st.points.some((p) => rectsOverlap(plot, { ...p, hw: 0.25, hd: 0.25, angle: 0 }))).toBe(false);
    expect(cityFlightClearance(city)).toBeGreaterThan(h.base + 27.47 * h.scale);
  }
});

it('clears only the new plot in the cached lawn, including at fractional offsets', () => {
  const city = placeCity(generateCity('lawn-parity', 77, 3), { x: -6100.25, z: 2300.75 });
  const h = city.cathedral!,
    control = { ...city, cathedral: null };
  let removed = 0;
  for (let z = 0; z < city.size; z++)
    for (let x = 0; x < city.size; x++) {
      const px = city.ox + x + 0.5,
        pz = city.oz + z + 0.5;
      const next = villageLawnKind(city, px, pz),
        before = villageLawnKind(control, px, pz);
      if (next === before) continue;
      expect(onCathedralPlot(h, { x: px, z: pz }, 0.84)).toBe(true);
      expect(next).toBe(-1);
      removed++;
    }
  expect(removed).toBeGreaterThan(80);
});
it('keeps the doorway, aisle, steps and furniture solid consistently at both detail levels', () => {
  const city = generateCity('bench', 123, 3),
    site = city.cathedral!;
  const triangles = [false, true].map((detail) => {
    const g = new GeometryBuilder(),
      physics = new PhysicsWorld();
    buildCathedral(g, site, city.seed, detail, physics);
    const body = makeBody(new Vector3(), TUNING.player.halfWidth, TUNING.player.height);
    const collides = (u: number, v: number) => {
      const p = cathedralPoint(site, u, v);
      body.pos.set(p.x, site.base + 0.01, p.z);
      return physics.overlapsBody(body);
    };
    for (let z = -5; z <= 11; z += 0.2) expect(collides(0, z)).toBe(false);
    for (const [x, z] of [
      [2.42, -3.99],
      [3.89, 2.47],
      [6.29, 0],
      [3, 10.52],
    ] as const)
      expect(collides(x, z)).toBe(true);
    const mesh = g.build(site);
    expect(mesh.getAttribute('position').array.every(Number.isFinite)).toBe(true);
    expect(mesh.getAttribute('normal').array.every(Number.isFinite)).toBe(true);
    const count = mesh.index!.count / 3;
    mesh.dispose();
    return count;
  });
  expect(triangles[1]!).toBeGreaterThan(triangles[0]! * 2);
  expect(triangles[1]!).toBeLessThan(55000);
});

it('keeps the stairs and pews at human scale below the enlarged towers', () => {
  const city = generateCity('tower', 76, 4);
  for (const scale of [1.06, 1.44, 1.68]) {
    const site = { ...city.cathedral!, scale, steps: 5 };
    const physics = new PhysicsWorld();
    const geometry = new GeometryBuilder();
    buildCathedral(geometry, site, city.seed, true, physics);
    const floorAt = (u: number, z: number) => {
      const p = cathedralPoint(site, u, z);
      return physics.groundBelow(p.x, site.base + 2, p.z, 5)! - site.base;
    };
    for (let i = 0; i < site.steps; i++) {
      expect(floorAt(0, PLINTH_FRONT + ((i + 0.5) * STAIR_TREAD) / scale)).toBeCloseTo(-i * STAIR_RISE, 4);
    }
    expect(floorAt(2.42, -3.99)).toBeCloseTo(1.1, 4);
    const tower = cathedralPoint(site, 4.96, 8.91);
    const bound = cityApproachClearance(city, (x, z) => groundAt(city, x, z), tower.x, tower.z);
    const mesh = geometry.build({ x: site.x, z: site.z });
    mesh.computeBoundingBox();
    expect(mesh.boundingBox!.max.y).toBeCloseTo(site.base + 27.47 * scale, 3);
    expect(bound).toBeGreaterThanOrEqual(mesh.boundingBox!.max.y + 4);
    mesh.dispose();
  }
});

it('walks into the nave and back over rotated steps on real terrain without jumping', () => {
  const w = createWilderness(139079317);
  const towns = w
    .entrancesNear(1460686, 6154, 10)
    .filter((e) => e.chunks >= 3)
    .sort((a, b) => Math.hypot(a.x - 1460686, a.z - 6154) - Math.hypot(b.x - 1460686, b.z - 6154))
    .slice(0, 10);
  expect(towns.length).toBe(10);
  for (const town of towns) {
    const city = townLayout(town, w),
      h = city.cathedral!;
    expect(h).toBeTruthy();
    expect(h.scale).toBeGreaterThanOrEqual(1.24);
    if (town.cityId === 'c11410_49') expect(h.scale).toBe(1.44);
    const physics = new PhysicsWorld();
    physics.ground = (x, z) => groundAt(city, x, z);
    buildCathedral(new GeometryBuilder(), h, city.seed, false, physics);
    const start = cathedralPoint(h, 0, 16.55);
    const body = makeBody(
      new Vector3(start.x, physics.ground(start.x, start.z) + 0.02, start.z),
      TUNING.player.halfWidth,
      TUNING.player.height,
    );
    const walk = (sign: number, n: number) => {
      for (let i = 0; i < n; i++) {
        body.vel.set(sign * 3 * Math.sin(h.angle), body.vel.y - 0.45, sign * 3 * Math.cos(h.angle));
        physics.moveBody(body, 1 / 60);
      }
    };
    walk(0, 12);
    const steps = Math.round(16.55 * h.scale * 20);
    walk(-1, steps);
    expect(Math.hypot(body.pos.x - h.x, body.pos.z - h.z), town.cityId).toBeLessThan(0.2);
    expect(body.pos.y).toBeCloseTo(h.base, 2);
    walk(1, steps);
    expect(Math.hypot(body.pos.x - start.x, body.pos.z - start.z), town.cityId).toBeLessThan(0.2);
  }
}, 20000);
