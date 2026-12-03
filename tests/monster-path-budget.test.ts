import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { enemyIndex } from '@/content/enemies';
import { MonsterGroup } from '@/systems/combat/monsters';
import type { NavGrid, Waypoint } from '@/world/nav/path';
import { headless } from './support/headless';

afterEach(() => vi.restoreAllMocks());

function setup() {
  const h = headless();
  h.place(1000, 0, 1000);
  h.physics.ground = () => 0;
  const group = new MonsterGroup(h.ctx, h.physics, new THREE.Group(), new THREE.MeshBasicMaterial());
  let time = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => time);
  const walkable = vi.fn((x: number) => {
    time += 0.002;
    return x !== 10;
  });
  group.nav = { cell: 1, walkable };
  group.spawn(enemyIndex('blot'), new THREE.Vector3(0.5, 0, 0.5), {
    tag: 'raid',
    key: 'route-test',
    destination: { x: 20.5, z: 0.5 },
  });
  const internal = group as unknown as {
    monsters: {
      path: Waypoint[] | null;
      roamGoal: Waypoint | null;
      returning: boolean;
      repathT: number;
      home: THREE.Vector3;
    }[];
    pathPlans: Map<unknown, { goal: Waypoint; nav: NavGrid }>;
  };
  return { h, group, internal, walkable, time: () => time };
}

it('spreads an unreachable search over updates instead of exhausting it in one frame', () => {
  const { group, internal, time } = setup();
  group.update(0);
  expect(internal.pathPlans.size).toBe(1);
  expect(time()).toBeLessThan(4);
  let frames = 1;
  while (internal.pathPlans.size && frames < 100) {
    const before = time();
    group.update(0);
    expect(time() - before).toBeLessThan(4);
    frames++;
  }
  expect(frames).toBeGreaterThan(5);
  expect(frames).toBeLessThan(100);
  expect(internal.monsters[0]!.path).toBeNull();
  expect(internal.monsters[0]!.repathT).toBeGreaterThan(0);
  group.dispose();
});

it('drops a defeated monster search without doing more navigation work', () => {
  const { group, internal, walkable } = setup();
  group.update(0);
  expect(internal.pathPlans.size).toBe(1);
  const calls = walkable.mock.calls.length;
  group.dismiss('route-test');
  group.update(0);
  expect(internal.pathPlans.size).toBe(0);
  expect(walkable).toHaveBeenCalledTimes(calls);
  group.dispose();
});

it('replaces a pending route when the navigation grid changes', () => {
  const { group, internal, walkable } = setup();
  group.update(0);
  const calls = walkable.mock.calls.length;
  group.nav = { cell: 1, walkable: () => true };
  group.update(0);
  expect(walkable).toHaveBeenCalledTimes(calls);
  expect(internal.pathPlans.size).toBe(0);
  expect(internal.monsters[0]!.path?.at(-1)).toEqual({ x: 20.5, z: 0.5 });
  group.dispose();
});

it('abandons a pending home route when a nearby enemy becomes visible', () => {
  const { h, group, internal } = setup();
  group.update(0);
  expect(internal.pathPlans.size).toBe(1);
  h.place(0.5, 0, -2);
  h.run(0.3, (dt) => group.update(dt));
  expect(internal.pathPlans.size).toBe(0);
  expect(internal.monsters[0]!.returning).toBe(false);
  group.dispose();
});

it('uses the new destination instead of publishing an obsolete pending route', () => {
  const { group, internal } = setup();
  group.update(0);
  expect(internal.pathPlans.size).toBe(1);
  internal.monsters[0]!.home.set(-20.5, 0, 0.5);
  group.update(0);
  expect(internal.pathPlans.size).toBe(0);
  expect(internal.monsters[0]!.path?.at(-1)).toEqual({ x: -20.5, z: 0.5 });
  group.dispose();
});

it('releases unfinished searches when a group leaves the scene', () => {
  const { group, internal } = setup();
  group.update(0);
  expect(internal.pathPlans.size).toBe(1);
  group.dispose();
  expect(internal.pathPlans.size).toBe(0);
});

it('advances more than one pending monster fairly within the same budget', () => {
  const { group, internal } = setup();
  group.spawn(enemyIndex('blot'), new THREE.Vector3(0.5, 0, 8.5), {
    tag: 'raid',
    destination: { x: 20.5, z: 8.5 },
  });
  group.update(0);
  expect(internal.pathPlans.size).toBe(2);
  for (let i = 0; i < 100 && internal.pathPlans.size; i++) group.update(0);
  expect(internal.pathPlans.size).toBe(0);
  expect(internal.monsters.every((m) => m.repathT > 0)).toBe(true);
  group.dispose();
});

it.each(['defeat', 'unload', 'grid', 'destination', 'enemy', 'dispose'])(
  'closes delegated terrain preparation when a route ends by %s',
  (reason) => {
    const { h, group, internal } = setup();
    const closed = vi.fn();
    group.nav!.prepare = function* () {
      try { for (let i = 0; i < 1000; i++) yield; } finally { closed(); }
    };
    group.update(0);
    expect(internal.pathPlans.size).toBe(1);
    expect(closed).not.toHaveBeenCalled();
    if (reason === 'defeat') group.dismiss('route-test');
    else if (reason === 'unload') group.clear('raid');
    else if (reason === 'grid') { group.nav = null; group.update(0); }
    else if (reason === 'destination') { internal.monsters[0]!.home.set(-20, 0, 0); group.update(0); }
    else if (reason === 'enemy') { h.place(0.5, 0, -2); h.run(0.3, dt => group.update(dt)); }
    else group.dispose();
    expect(closed).toHaveBeenCalledOnce();
    if (reason !== 'dispose') group.dispose();
  },
);

it('advances cheap terrain preparation without waiting hundreds of frames', () => {
  const { group, internal } = setup();
  let prepared = false;
  group.nav = { cell: 1, walkable: () => true, prepare: () => prepared ? undefined : (function* () {
    for (let i = 0; i < 1000; i++) yield;
    prepared = true;
  })() };
  let frames = 0;
  do { group.update(0); frames++; } while (internal.pathPlans.size && frames < 20);
  expect(prepared).toBe(true);
  expect(frames).toBeGreaterThan(1);
  expect(frames).toBeLessThan(12);
  expect(internal.monsters[0]!.path?.at(-1)).toEqual({ x: 20.5, z: 0.5 });
  group.dispose();
});
