import { expect, it } from 'vitest';
import { townResidents } from '@/systems/city/residents';
import { generateCity } from '@/world/city/layout';
import { outlineDistance } from '@/world/city/outline';
import {
  residentSchedule,
  planOuting,
  residentPose,
  type Neighbourhood,
  type Occupation,
} from '@/world/city/resident-routine';
import { farmActivities, villageActivities } from '@/world/city/resident-sites';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { farmsteadInChunk } from '@/world/wilderness/farmsteads';
import { createWilderness, WATER_LEVEL } from '@/world/wilderness/generator';
import { habitatAnimals } from '@/world/wilderness/ambient-life';
import { countrysideSites } from '@/world/wilderness/countryside';

const roles = ['guard', 'woodcutter', 'mage', 'villager'] as const;
const home = { x: 0.5, z: 0.5, angle: 0, seed: 12, since: 100 };
const sites = {
  guard: [{ x: 40.5, z: 0.5 }],
  woodcutter: [{ x: 30.5, z: 0.5 }],
  mage: [{ x: 20.5, z: 0.5 }],
  villager: [{ x: 10.5, z: 0.5 }],
};
const area: Neighbourhood = { grid: { cell: 1, walkable: () => true }, ground: () => 0, sites, streets: [] };

it('places a majority of villagers beyond the village boundary during afternoon work', () => {
  const city = generateCity('test', 4242, 3);
  const area = villageActivities(city);
  const homes = townResidents(city).filter((_, i) => i % 3 === 0).slice(0, 30);
  const outside = homes.filter(h => {
    const time = residentSchedule(h.seed, 2, 15.5, 14, false);
    const route = planOuting(area, h, 'villager', time.shift, time.duration);
    const p = residentPose(h, 'villager', route, time.phase, time.duration);
    return !!p.task && outlineDistance(city, p.x, p.z) > 0;
  });
  expect(outside.length).toBeGreaterThan(homes.length / 2);
});

it('keeps meal outings by home, ranges further during the day and reserves nights for patrols', () => {
  for (const hour of [8, 12, 18]) {
    const meals = Array.from({ length: 30 }, (_, seed) => residentSchedule(seed, 2, hour, 14, false));
    expect(meals.filter(s => s.activity === 'meal')).toHaveLength(24);
    const meal = meals[1]!;
    const route = planOuting({ ...area, streets: [{ x: 8.5, z: 0.5 }, { x: 80.5, z: 1 }] },
      home, 'villager', meal.shift, meal.duration, meal.activity);
    expect(route.distance).toBe(8);
  }
  expect(residentSchedule(1, 2, 23, 12, false).activity).toBe('sleep');
  expect(residentSchedule(1, 3, 1, 12, true).activity).toBe('patrol');
  const route = planOuting({ ...area, sites: { ...sites, villager: [{ x: 200.5, z: 0.5 }] } },
    home, 'villager', 0);
  expect(route.distance).toBe(200);
});

it('starts returned residents at their new home, works at the occupational site, then walks back', () => {
  for (const role of roles) {
    const trip = planOuting(area, home, role, 0);
    expect(trip.points.at(-1)).toEqual(sites[role][0]);
    const poses = Array.from({ length: 360 }, (_, t) => residentPose(home, role, trip, t));
    expect(poses[0]).toMatchObject({ x: home.x, z: home.z, motion: 'idle' });
    expect(poses[359]).toEqual(poses[0]);
    const jobMotion = { guard: 'idle', woodcutter: 'slash', mage: 'interact', villager: 'interact' }[role];
    const working = poses.findIndex((p) => p.x === sites[role][0]!.x && p.motion === jobMotion);
    expect(working).toBeGreaterThan(4);
    expect(poses.slice(working + 1).some((p) => p.motion === 'walk' && p.angle > Math.PI)).toBe(true);
    const restored = planOuting(area, { ...home }, role, 0);
    expect(residentPose(home, role, restored, 15)).toEqual(poses[15]);
  }
});

it('takes a local walk when a workplace is unreachable and stays home when there is no open route', () => {
  const blocked = {
    ...area,
    grid: { cell: 1, walkable: (x: number, z: number) => x < 8 && x >= 0 && z === 0 },
  };
  expect(planOuting(blocked, home, 'woodcutter', 0).distance).toBe(0);
  const stroll = planOuting({ ...blocked, streets: [{ x: 5.5, z: 0.5 }] }, home, 'woodcutter', 0);
  expect(stroll).toMatchObject({ distance: 5, working: false });
  expect(residentPose(home, 'woodcutter', stroll, 8).motion).toBe('idle');
});

it('reaches planted gardens, timber and fishing banks and works only on arrival', () => {
  const river = (x: number, z: number) =>
    2 + 0.8 * Math.sin(z / 60) - 4.5 * Math.exp(-(((x - 230 - 12 * Math.sin(z / 90)) / 11) ** 2));
  const city = generateCity('work', 11, 3, 'nx', river);
  const area = villageActivities(city);
  const homes = townResidents(city);
  for (const task of ['farm','chop','fish'] as const) {
    const role = task === 'chop' ? 'woodcutter' : 'villager';
    const workplaces = area.sites[role].filter(s => s.task === task);
    expect(workplaces.length, task).toBeGreaterThan(0);
    const local = { ...area, fieldwork: [], sites: { ...area.sites, [role]: workplaces } };
    const found = homes.some(h => {
      const trip = planOuting(local, h, role, 0);
      if (trip.task !== task) return false;
      const pose = residentPose(h, role, trip, 4.5 + trip.distance / (role === 'woodcutter' ? 1.65 : 1.55));
      expect(pose.task).toBe(task);
      expect(pose.motion).toBe(task === 'fish' ? 'interact' : task === 'farm' ? 'idle' : 'slash');
      expect(residentPose(h, role, trip, 0).task).toBeUndefined();
      if (task === 'fish') {
        expect(area.ground(pose.x, pose.z)).toBeGreaterThan(WATER_LEVEL);
        expect(area.ground(pose.x + 2.8*Math.sin(pose.angle), pose.z + 2.8*Math.cos(pose.angle))).toBeLessThan(WATER_LEVEL);
      }
      return true;
    });
    expect(found, task).toBe(true);
  }
  // Freezing winter pauses outdoor farming and fishing while keeping woodcutting active.
  for (const h of homes.slice(0, 20)) {
    const winterOuting = planOuting(area, h, 'villager', 0, 360, 'day', true);
    expect(winterOuting.task).not.toBe('farm');
    expect(winterOuting.task).not.toBe('fish');
  }
  const winterChop = homes.some((h) => planOuting(area, h, 'woodcutter', 0, 360, 'day', true).task === 'chop');
  expect(winterChop).toBe(true);
});

it('routes the four professions through walkable cells in a generated village', () => {
  const layout = generateCity('test', 4242, 3);
  const area = villageActivities(layout);
  const homes = townResidents(layout);
  const limits: Record<Occupation, number> = { guard: 255, woodcutter: 245, mage: 195, villager: 220 };
  for (const role of roles) {
    let furthest = 0;
    for (const h of homes.filter((_, i) => i % 5 === 0).slice(0, 35)) {
      const outing = planOuting(area, h, role, 0);
      if (!outing.working) continue;
      furthest = Math.max(furthest, outing.distance);
      expect(outing.distance).toBeLessThanOrEqual(limits[role] * (h.seed % 5 === 0 ? 1.6 : 1.15));
      const g = area.grid;
      for (let i = 1; i < outing.points.length; i++) {
        const a = outing.points[i - 1]!,
          b = outing.points[i]!;
        const steps = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) * 2);
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const ix = Math.floor((a.x + t * (b.x - a.x) - g.ox!) / g.cell);
          const iz = Math.floor((a.z + t * (b.z - a.z) - g.oz!) / g.cell);
          if (!g.walkable(ix, iz))
            throw new Error(
              `Blocked ${role} route at ${ix},${iz} (segment ${i}, step ${s}/${steps}, ${JSON.stringify([h, a, b])})`,
            );
        }
      }
    }
    expect(furthest).toBeGreaterThan(limits[role] / 3);
  }
});

it('lets a farm household leave its fenced yard through the gate', () => {
  const w = createWilderness(4242);
  for (let cz = -3; cz <= 3; cz++)
    for (let cx = -3; cx <= 3; cx++) {
      if (!farmsteadInChunk(w, cx, cz, [])) continue;
      const chunk = generateWildChunk(w, cx, cz);
      const farm = chunk.farmstead;
      if (!farm) continue;
      const building = farm.buildings.find((b) => b.residents > 0)!;
      const h = { ...home, x: building.x + 1.8, z: building.z + farm.front * (building.hd + 1.3) };
      const area = farmActivities(w, chunk, farm);
      const gate = area.streets[0]!;
      const trip = planOuting({ ...area, sites: { ...area.sites, guard: [gate] } }, h, 'guard', 0);
      expect(trip.working).toBe(true);
      expect(trip.points.at(-1)).toEqual(gate);
      return;
    }
  throw new Error('Expected a farm');
});

it('walks from a real farmhouse to tend the feeder facing the trough and keeps paths off the crop rows', () => {
  const w = createWilderness(173);
  const chunk = generateWildChunk(w, -1, -1);
  const farm = chunk.farmstead!;
  const feeder = habitatAnimals(w, chunk).find((s) => s.feeder)!.feeder!;
  const area = farmActivities(w, chunk, farm);
  const clear = (x: number, z: number) =>
    area.grid.walkable(
      Math.floor((x - area.grid.ox!) / area.grid.cell),
      Math.floor((z - area.grid.oz!) / area.grid.cell),
    );
  expect(clear(feeder.x, feeder.z)).toBe(false);
  const crops = countrysideSites(w, chunk).filter((p) => /_[1-4]$/.test(p.model));
  expect(crops.length).toBeGreaterThan(0);
  expect(crops.every((p) => !clear(p.x, p.z))).toBe(true);
  const stand = area.sites.villager.find((p) => p.x === feeder.x && Math.abs(p.z - feeder.z) < 2)!;
  expect(stand).toBeDefined();
  const building = farm.buildings.find((b) => b.residents)!;
  const start = { ...home, x: building.x + 1.8, z: building.z + farm.front * (building.hd + 1.3) };
  const trip = planOuting({ ...area, sites: { ...area.sites, villager: [stand] } }, start, 'villager', 0);
  expect(trip.working).toBe(true);
  expect(trip.points.at(-1)).toMatchObject({ x: stand.x, z: stand.z });
  const work = residentPose(start, 'villager', trip, 4.5 + trip.distance / 1.55);
  expect(work.motion).toBe('interact');
  expect((feeder.z - work.z) * Math.cos(work.angle)).toBeGreaterThan(1.8);
});
