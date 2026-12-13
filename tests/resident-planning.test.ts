import { Group } from 'three';
import { expect, it, vi } from 'vitest';
import {
  planOuting, planOutingSteps, residentPose, residentReach, residentSchedule,
  type Neighbourhood, type Outing, type OutingRequest,
} from '@/world/city/resident-routine';
import { Residents } from '@/systems/city/residents';
import { npcBattles } from '@/systems/combat/npc-combat';
import { headless } from './support/headless';
import { findPath } from '@/world/nav/path';

function workerPopulation() {
  const h = headless();
  const spots = Array.from({ length: 13 }, (_, i) =>
    ({ x: 1.5, z: 1.5, y: 0, angle: 0, seed: i * 5, name: String(i) }));
  const sites = [{ x: 8.5, z: 1.5 }];
  const area: Neighbourhood = {
    grid: { cell: 1, walkable: () => true },
    ground: () => 0, streets: sites,
    sites: { guard: sites, woodcutter: sites, mage: sites, villager: sites },
  };
  let resolve!: (results: Outing[]) => void;
  let fail!: () => void;
  const plan = vi.fn((_city: string, _requests: OutingRequest[]) =>
    new Promise<Outing[]>((finish, reject) => { resolve = finish; fail = reject; }));
  Object.assign(h.ctx, { cities: { planOutings: plan } });
  const residents = new Residents(h.ctx, () => spots, new Group(), () => area, h.physics, { id: 'v', altar: null });
  residents['spots'] = spots;
  residents['calendar'] = { ...residents['calendar'], hour: 10 };
  residents['toPlan'] = spots.slice();
  residents['planPending'](Infinity);
  const originals = plan.mock.calls[0]![1].map(({ home, job, shift, duration, activity }) =>
    planOuting(area, home, job, shift, duration, activity));
  return { residents, spots, plan, originals, fail, finish: (results = originals) => resolve(results) };
}

it('limits batch size, ignores deleted residents and leaves an urgent local result intact', async () => {
  const { residents, spots, plan, finish, originals } = workerPopulation();
  try {
    expect(plan.mock.calls[0]![1]).toHaveLength(8);
    expect(residents.startupReady).toBe(false);
    residents['planPending'](Infinity);
    expect(plan).toHaveBeenCalledTimes(1);
    residents['urgentPlans'].add(spots[0]!);
    residents['planPending'](Infinity);
    const priority = residents['routes'].get(spots[0]!);
    expect(priority).toBeDefined();
    residents['spots'] = spots.filter((_, i) => i !== 1);
    finish();
    await Promise.resolve();
    expect(residents['routes'].get(spots[0]!)).toBe(priority);
    expect(residents['routes'].has(spots[1]!)).toBe(false);
    expect(residents['routes'].get(spots[2]!)?.outing).toEqual(originals[2]);
    expect(residents['inFlight']).toBeUndefined();
  } finally {
    residents.dispose();
  }
});

it('discards worker replies after a shift change or scene disposal', async () => {
  for (const unload of [false, true]) {
    const { residents, spots, finish } = workerPopulation();
    if (unload) residents.dispose();
    else residents['calendar'] = { ...residents['calendar'], day: residents['calendar'].day + 1 };
    finish();
    await Promise.resolve();
    expect(spots.some(spot => residents['routes'].has(spot))).toBe(false);
    if (!unload) residents.dispose();
  }
});

it.each(['missing', 'rejected'])('finishes locally after a %s worker reply', async (failure) => {
  const { residents, spots, plan, finish, fail } = workerPopulation();
  try {
    if (failure === 'missing') finish([]);
    else fail();
    await Promise.resolve();
    expect(residents['toPlan']).toEqual(spots);
    residents['planPending'](Infinity);
    expect(plan).toHaveBeenCalledTimes(1);
    expect(spots.every(spot => residents['routes'].has(spot))).toBe(true);
    expect(residents.startupReady).toBe(true);
  } finally {
    residents.dispose();
  }
});

it('shares only static grid exits and keeps corner and blocked-goal behaviour', () => {
  const from = { x: 1.5, z: 1.5 };
  const to = { x: 15.5, z: 1.5 };
  let calls = 0;
  const grid = {
    cell: 1,
    walkable(x: number, z: number) {
      calls++;
      return x >= 0 && z >= 0 && x < 16 && z < 16 && (x !== 7 || z === 13);
    },
  };
  const cached = { ...grid, staticSide: 16 };
  const expected = findPath(grid, from, to);
  expect(expected).not.toBeNull();
  calls = 0;
  expect(findPath(cached, from, to)).toEqual(expected);
  const cold = calls;
  calls = 0;
  expect(findPath(cached, from, to)).toEqual(expected);
  expect(calls).toBeLessThan(cold / 2);
  const blocked = { x: 7.5, z: 2.5 };
  expect(findPath(cached, from, blocked)).toEqual(findPath(grid, from, blocked));
  let open = true;
  const dynamic = { ...cached, passable: () => open };
  expect(findPath(dynamic, from, to)).toEqual(expected);
  open = false;
  expect(findPath(dynamic, from, to)).toBeNull();
});

it('bounds the whole outing including a displaced doorway, return trips and patrols', () => {
  const home = { x: 0.1, z: 0.1, seed: 7, angle: 0 };
  const sites = [{ x: 11, z: 3 }];
  const area: Neighbourhood = {
    grid: { cell: 2, walkable: (x, z) => x > 0 && z > 0 },
    ground: () => 0, streets: sites,
    sites: { guard: sites, woodcutter: sites, mage: sites, villager: sites },
  };
  for (const hour of [7, 10, 12, 22]) {
    const time = residentSchedule(home.seed, 1, hour, 12, true);
    const route = planOuting(area, home, 'guard', time.shift, time.duration, time.activity);
    expect(route.points[0]).toEqual({ x: 3, z: 3 });
    for (let phase = 0; phase < time.duration; phase++) {
      const pose = residentPose(home, 'guard', route, phase, time.duration);
      const max = residentReach(home.seed, 'guard', { ...time, phase });
      expect(Math.hypot(pose.x - home.x, pose.z - home.z)).toBeLessThanOrEqual(max);
    }
  }
});

it('keeps the same outing when planning is suspended between failed destination searches', () => {
  const home = { x: 1.5, z: 1.5, angle: 0, seed: 12 };
  const sites = [
    { x: 60.5, z: 1.5, task: 'farm' as const },
    { x: 3.5, z: 18.5 },
  ];
  const area: Neighbourhood = {
    grid: { cell: 1, staticSide: 80, walkable: (x, z) => x >= 0 && z >= 0 && x < 80 && z < 80 && x !== 40 },
    ground: () => 0,
    sites: { guard: sites, woodcutter: sites, mage: sites, villager: sites },
    streets: sites,
    fieldwork: sites.slice(0, 1),
  };
  const pending = planOutingSteps(area, home, 'villager', 0);
  let result = pending.next(),
    yields = 0;
  while (!result.done) {
    yields++;
    // Another person's calculation must not replace the suspended frontier or parent chain.
    if (yields === 1) planOuting(area, { ...home, seed: 7 }, 'guard', 1);
    result = pending.next();
  }
  expect(yields).toBeGreaterThan(10);
  const plain = { ...area, grid: { ...area.grid, staticSide: undefined } };
  expect(result.value).toEqual(planOuting(plain, home, 'villager', 0));
  expect(result.value.distance).toBeGreaterThan(0);
});

it('resumes area construction within the budget and lets an alarm preempt a normal trip', () => {
  const h = headless();
  const routine = { x: 1.5, z: 1.5, y: 0, angle: 0, seed: 10, name: '甲' };
  const responder = { ...routine, x: 68.5, seed: 20, name: '乙' };
  const spots = [routine, responder];
  const sites = [{ x: 60.5, z: 1.5 }];
  let builds = 0;
  function* prepare() {
    builds++;
    yield;
    return {
      grid: { cell: 1, staticSide: 80, walkable: (x: number, z: number) => x >= 0 && z >= 0 && x < 80 && z < 80 && x !== 40 },
      ground: () => 0,
      streets: sites,
      sites: { guard: sites, woodcutter: sites, mage: sites, villager: sites },
    };
  }
  const residents = new Residents(h.ctx, () => spots, new Group(), prepare, h.physics, { id: 'v', altar: null });
  residents['spots'] = spots;
  residents['daylight'] = 12;
  residents['calendar'] = { ...residents['calendar'], hour: 6 };
  expect(residents['schedule'](routine)).toMatchObject({ activity: 'day', phase: 0 });
  residents['toPlan'] = [routine];
  let time = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => time += 2);
  try {
    residents['planPending']();
    expect(residents['area']).toBeUndefined();
    expect(residents['toPlan']).toEqual([routine]);
    residents['planPending']();
    expect(builds).toBe(1);
    expect(residents['planning']?.spot).toBe(routine);
    const village = residents['alarmVillage']!;
    village.gather(responder, 5);
    expect(village.gatherPending?.()).toBe(true);
    residents['planPending']();
    expect(residents['planning']?.spot).toBe(responder);
    expect(residents['toPlan']).toEqual([routine]);
    now.mockImplementation(() => time);
    const paths = npcBattles(h.ctx).paths;
    paths.setFrameMode(true);
    paths.updateOutings();
    expect(residents['routes'].has(responder)).toBe(true);
    expect(residents['routes'].has(routine)).toBe(true);
    expect(village.gatherPending?.()).toBe(false);
  } finally {
    now.mockRestore();
    residents.dispose();
  }
});

it('searches a shared unreachable workplace only once across the outing passes', () => {
  const home = { x: 1.5, z: 1.5, angle: 0, seed: 12 };
  const sites = [{ x: 60.5, z: 1.5, task: 'farm' as const }];
  const walkable = vi.fn((x: number, z: number) => x >= 0 && z >= 0 && x < 80 && z < 80 && x !== 40);
  const grid = { cell: 1, walkable };
  findPath(grid, home, sites[0]!, 4500);
  const oneSearch = walkable.mock.calls.length;
  walkable.mockClear();
  const outing = planOuting(
    {
      grid,
      ground: () => 0,
      fieldwork: sites,
      streets: sites,
      sites: { guard: sites, woodcutter: sites, mage: sites, villager: sites },
    },
    home,
    'villager',
    0,
  );
  expect(outing.distance).toBe(0);
  expect(walkable.mock.calls.length).toBeLessThanOrEqual(oneSearch + 1);
});

it('queues offscreen alarm listeners without synchronous searches and cancels stale work', () => {
  const h = headless();
  h.place(1000, 0, 1000);
  const spots = Array.from({ length: 32 }, (_, seed) => ({
    x: 1.5,
    z: 1.5,
    y: 0,
    angle: 0,
    seed,
    name: '村民',
  }));
  const walkable = vi.fn((x: number, z: number) => x >= 0 && z >= 0 && x < 80 && z < 80 && x !== 40);
  const sites = [{ x: 60.5, z: 1.5 }];
  const area: Neighbourhood = {
    grid: { cell: 1, walkable },
    ground: () => 0,
    streets: sites,
    sites: { guard: sites, woodcutter: sites, mage: sites, villager: sites },
  };
  const residents = new Residents(
    h.ctx,
    () => spots,
    new Group(),
    () => area,
    h.physics,
    { id: 'v', altar: null },
  );
  residents['spots'] = spots;
  residents['calendar'] = { ...residents['calendar'], hour: 10 };
  const village = residents['alarmVillage']!;
  let clock = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 2));
  try {
    expect(village.gather({ x: 0, z: 0 }, 100)).toEqual([]);
    expect(village.gatherPending?.()).toBe(true);
    expect(walkable).not.toHaveBeenCalled();
    residents['planPending']();
    const first = residents['planning']!;
    expect(first).toBeDefined();
    expect(walkable.mock.calls.length).toBeLessThan(1600);
    residents['calendar'] = { ...residents['calendar'], hour: 14 };
    residents['planPending']();
    expect(residents['planning']).not.toBe(first);
    expect(residents['routes'].get(first.spot)).toBeUndefined();
    // Residents who leave the population must not receive the old route either.
    const second = residents['planning']!;
    residents['spots'] = [];
    residents['planPending']();
    expect(residents['planning']).toBeUndefined();
    expect(residents['routes'].get(second.spot)).toBeUndefined();
    expect(village.gatherPending?.()).toBe(false);
    village.gather({ x: 0, z: 0 }, 100);
    residents.dispose();
    expect(village.gatherPending?.()).toBe(false);
  } finally {
    now.mockRestore();
  }
});
