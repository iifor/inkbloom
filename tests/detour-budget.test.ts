import { Group, MeshBasicMaterial, Vector3 } from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { enemyIndex } from '@/content/enemies';
import { MonsterGroup } from '@/systems/combat/monsters';
import { NpcBattles, NpcFighter } from '@/systems/combat/npc-combat';
import { walkNpc } from '@/systems/figures/npc-walking';
import { localDetourSteps } from '@/world/nav/local-detour';
import { PathQueue } from '@/world/nav/path-queue';
import type { AlarmVillage, Movement } from '@/systems/combat/village-alarm';
import type { Waypoint } from '@/world/nav/path';
import { headless } from './support/headless';

afterEach(() => vi.restoreAllMocks());

it('suspends fine-grid searches and preserves the exact goal without crossing a wall', () => {
  let probes = 0;
  const search = localDetourSteps({ x: -4, z: 0 }, { x: 4, z: 0 }, (x, z) => {
    probes++;
    return Math.abs(x) <= 1 && Math.abs(z) <= 3 ? null : 0;
  }, 0.55);
  let result = search.next();
  expect(result.done).toBe(false);
  expect(probes).toBeLessThan(100);
  let yields = 1;
  while (!result.done) { result = search.next(); yields++; }
  expect(yields).toBeGreaterThan(2);
  expect(result.value.at(-1)).toEqual({ x: 4, z: 0 });
  let from = { x: -4, z: 0 };
  for (const to of result.value) {
    for (let t = 0; t <= 1; t += 0.01)
      expect(Math.abs(from.x + (to.x - from.x) * t) > 1 || Math.abs(from.z + (to.z - from.z) * t) > 3).toBe(true);
    from = to;
  }
});

it('shares one time budget fairly across a crowd and releases removed owners', () => {
  let time = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => time);
  const queue = new PathQueue();
  const counts = Array<number>(40).fill(0);
  const owners = counts.map(() => ({}));
  const jobs = owners.map((owner, i) => queue.add(owner, (function* () {
    for (let n = 0; n < 20; n++) { time += 0.2; counts[i] = counts[i]! + 1; yield; }
    return [{ x: i, z: 0 }];
  })()));
  for (let frame = 0; frame < 6; frame++) {
    const before = time;
    queue.update();
    expect(time - before).toBeLessThanOrEqual(1.71);
  }
  expect(Math.min(...counts)).toBeGreaterThan(0);
  const removed = counts[0];
  queue.remove(owners[0]!);
  for (let frame = 0; frame < 200 && jobs.some(j => !j.done && !j.cancelled); frame++) queue.update();
  expect(counts[0]).toBe(removed);
  expect(jobs[0]!.cancelled).toBe(true);
  expect(jobs.slice(1).every(j => j.done && j.result?.length === 1)).toBe(true);
});

function monsterAtWall() {
  const h = headless();
  h.place(1000, 0, 1000);
  h.physics.ground = () => 0;
  h.physics.addBox('wall', { x: -1, y: 0, z: -40 }, { x: 1, y: 10, z: 40 });
  const group = new MonsterGroup(h.ctx, h.physics, new Group(), new MeshBasicMaterial());
  group.spawn(enemyIndex('blot'), new Vector3(-2, 0, 0), {
    tag: 'raid', key: 'wall-test', roamRadius: 1, destination: { x: 4, z: 0 },
  });
  let time = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => time);
  const ground = h.physics.groundBelow.bind(h.physics);
  vi.spyOn(h.physics, 'groundBelow').mockImplementation((...args) => { time += 0.03; return ground(...args); });
  const internal = group as unknown as {
    monsters: { home: Vector3; detour: { path: Waypoint[] } | null }[];
    detourPlans: Map<object, { origin: Vector3; goal: Waypoint }>;
  };
  return { h, group, internal, time: () => time };
}

it('keeps an unreachable physical detour under the frame budget', () => {
  const { h, group, internal, time } = monsterAtWall();
  let pendingFrames = 0, completed = false;
  h.run(4, dt => {
    const before = time();
    group.update(dt);
    expect(time() - before).toBeLessThan(4);
    if (internal.detourPlans.size) pendingFrames++;
    if (internal.monsters[0]!.detour) completed = true;
  });
  expect(pendingFrames).toBeGreaterThan(5);
  expect(completed).toBe(true);
  group.dispose();
  expect(internal.detourPlans.size).toBe(0);
});

it.each(['defeat', 'goal', 'teleport'] as const)('discards obsolete physical detours after %s', reason => {
  const { h, group, internal } = monsterAtWall();
  for (let frame = 0; frame < 120 && !internal.detourPlans.size; frame++) h.run(1 / 60, dt => group.update(dt));
  const pending = internal.detourPlans.values().next().value;
  expect(pending).toBeDefined();
  if (reason === 'defeat') group.dismiss('wall-test');
  else if (reason === 'goal') internal.monsters[0]!.home.set(-10, 0, 0);
  else group.living()[0]!.set(-10, 0, 0);
  group.update(1 / 60);
  expect([...internal.detourPlans.values()]).not.toContain(pending);
  expect(internal.monsters[0]!.detour).toBeNull();
  group.dispose();
});

it('budgets villagers once per game frame and cancels their old destination on death', () => {
  const h = headless(), battles = new NpcBattles(h.ctx);
  h.physics.addBox('wall', { x: -1, y: 0, z: -40 }, { x: 1, y: 10, z: 40 });
  const people = Array.from({ length: 30 }, (_, i) => new NpcFighter(battles, h.physics, new Vector3(-1.7, 0, i * 0.1)));
  let work = 0;
  const update = battles.paths.update.bind(battles.paths);
  const advance = vi.spyOn(battles.paths, 'update').mockImplementation(() => { work++; update(); });
  for (const person of people) walkNpc(person, { x: 4, z: 0 }, () => 0, [], 1 / 60);
  expect(advance).toHaveBeenCalledTimes(1);
  h.ctx.state.clock += 1 / 60;
  for (const person of people) walkNpc(person, { x: 4, z: 0 }, () => 0, [], 1 / 60);
  expect(work).toBe(2);
  const job = battles.paths.add(people[0]!, (function* () { throw Error('dead NPC should not search'); yield; return []; })());
  people[0]!.damage(10000);
  expect(job.cancelled).toBe(true);
  for (const person of people) person.dispose();
  battles.paths.update();
});

it('suspends alarm routing and never publishes a replaced goal', () => {
  const h = headless(), battles = new NpcBattles(h.ctx);
  const person = new NpcFighter(battles, h.physics, new Vector3(0.5, 0, 0.5));
  let time = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => time);
  const village: AlarmVillage = {
    id: 'v', physics: h.physics, altar: null, gather: () => [], contains: () => true,
    area: () => ({ ground: () => 0, streets: [], sites: { guard: [], woodcutter: [], mage: [], villager: [] },
      grid: { cell: 1, walkable: x => { time += 0.002; return x !== 10; } } }),
  };
  const order: Movement = { repath: 0, blocked: 0 };
  const move = (goal: Waypoint) => {
    h.ctx.state.clock += 1 / 60;
    const before = time;
    battles.alarms.followPath(person, goal, 1 / 60, () => 0, [], 2.8, order, village);
    expect(time - before).toBeLessThan(3);
  };
  for (let i = 0; i < 4; i++) move({ x: 20.5, z: 0.5 });
  expect(order.path).toEqual([]);
  for (let i = 0; i < 10; i++) move({ x: -4.5, z: 0.5 });
  expect(order.path?.at(-1)).toEqual({ x: -4.5, z: 0.5 });
});

it('keeps a repaired alarm detour long enough to finish walking around the obstacle', () => {
  const h = headless(), battles = new NpcBattles(h.ctx);
  h.physics.addBox('house', { x: -1, y: 0, z: -3 }, { x: 1, y: 4, z: 3 });
  const person = new NpcFighter(battles, h.physics, new Vector3(-1.7, 0, 0));
  const goal = { x: 3, z: 0 };
  const village: AlarmVillage = {
    id: 'v', physics: h.physics, altar: null, gather: () => [], contains: () => true,
    area: () => ({ ground: () => 0, streets: [], sites: { guard: [], woodcutter: [], mage: [], villager: [] },
      grid: { cell: 4, walkable: () => true } }),
  };
  const order: Movement = { path: [goal], repath: 1, blocked: 2 };
  let held = false;
  h.run(1, dt => {
    battles.alarms.followPath(person, goal, dt, () => 0, [], 2.8, order, village);
    if (order.repath > 7) held = true;
  });
  expect(held).toBe(true);
  expect(Math.abs(person.position.z)).toBeGreaterThan(1);
});
