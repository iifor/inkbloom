import { Group } from 'three';
import { expect, it, vi } from 'vitest';
import { planOuting, planOutingSteps, type Neighbourhood } from '@/world/city/resident-routine';
import { Residents } from '@/systems/city/residents';
import { headless } from './support/headless';
import { findPath } from '@/world/nav/path';

it('keeps the same outing when planning is suspended between failed destination searches', () => {
  const home = { x: 1.5, z: 1.5, angle: 0, seed: 12 };
  const sites = [
    { x: 60.5, z: 1.5, task: 'farm' as const },
    { x: 3.5, z: 18.5 },
  ];
  const area: Neighbourhood = {
    grid: { cell: 1, walkable: (x, z) => x >= 0 && z >= 0 && x < 80 && z < 80 && x !== 40 },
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
  expect(result.value).toEqual(planOuting(area, home, 'villager', 0));
  expect(result.value.distance).toBeGreaterThan(0);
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
