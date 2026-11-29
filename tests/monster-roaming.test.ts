import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { enemyIndex } from '@/content/enemies';
import { MonsterGroup } from '@/systems/combat/monsters';
import { WATER_LEVEL } from '@/world/wilderness/water-level';
import { headless } from './support/headless';

afterEach(() => vi.restoreAllMocks());
function setup(seed = 42) {
  let state = seed;
  vi.spyOn(Math, 'random').mockImplementation(
    () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296,
  );
  const h = headless();
  h.place(100, 0, 100);
  h.physics.ground = () => 0;
  const group = new MonsterGroup(h.ctx, h.physics, new THREE.Group(), new THREE.MeshBasicMaterial());
  return { h, group };
}

it('walks, pauses and chooses fresh destinations near home without an enemy', () => {
  const { h, group } = setup();
  group.spawn(enemyIndex('blot'), new THREE.Vector3(), { tag: 'test' });
  const at = group.living()[0]!;
  let distance = 0,
    farthest = 0,
    paused = 0,
    walked = 0;
  h.run(40, (dt) => {
    const before = at.clone();
    group.update(dt);
    const step = at.distanceTo(before);
    distance += step;
    farthest = Math.max(farthest, at.length());
    if (step < 0.001) paused += dt;
    else walked += dt;
  });
  expect(distance).toBeGreaterThan(15);
  expect(farthest).toBeGreaterThan(2);
  expect(farthest).toBeLessThan(7);
  expect(paused).toBeGreaterThan(5);
  expect(walked).toBeGreaterThan(10);
  expect(h.count('monster:bite')).toBe(0);
  group.dispose();
});

it('gives neighbours independent routes and pauses without body overlap', () => {
  const { h, group } = setup(901);
  group.spawn(enemyIndex('blot'), new THREE.Vector3(-1, 0, 0), { tag: 'a' });
  group.spawn(enemyIndex('blot'), new THREE.Vector3(1, 0, 0), { tag: 'b' });
  let different = 0;
  h.run(30, (dt) => {
    const [a, b] = group.living();
    const ax = a!.x,
      az = a!.z,
      bx = b!.x,
      bz = b!.z;
    group.update(dt);
    expect(a!.distanceTo(b!)).toBeGreaterThanOrEqual(0.9 - 1e-4);
    if (Math.hypot(a!.x - ax - (b!.x - bx), a!.z - az - (b!.z - bz)) > 0.01) different += dt;
  });
  expect(different).toBeGreaterThan(5);
  group.dispose();
});

it('interrupts a stroll to chase, then returns home and resumes strolling after losing the target', () => {
  const { h, group } = setup();
  group.spawn(enemyIndex('blot'), new THREE.Vector3(), { tag: 'test' });
  h.run(4, (dt) => group.update(dt));
  h.place(15, 0, 0);
  const start = group.living()[0]!.distanceTo(h.ctx.player.position);
  h.run(2, (dt) => group.update(dt));
  expect(group.living()[0]!.distanceTo(h.ctx.player.position)).toBeLessThan(start - 4);
  h.place(100, 0, 100);
  h.run(15, (dt) => group.update(dt));
  expect(group.living()[0]!.length()).toBeLessThan(7);
  let distance = 0;
  h.run(15, (dt) => {
    const before = group.living()[0]!.clone();
    group.update(dt);
    distance += before.distanceTo(group.living()[0]!);
  });
  expect(distance).toBeGreaterThan(5);
  group.dispose();
});

it.each(['water', 'cliff'] as const)('stays on dry supported land beside a %s', (kind) => {
  const { h, group } = setup(7);
  const level = WATER_LEVEL + 2;
  h.physics.ground = (x) => (x < 0 ? level : kind === 'water' ? WATER_LEVEL - 3 : level - 8);
  group.spawn(enemyIndex('weasel'), new THREE.Vector3(-1, level, 0), { tag: 'test' });
  let distance = 0;
  h.run(35, (dt) => {
    const at = group.living()[0]!;
    const before = at.clone();
    group.update(dt);
    expect(group.living()).toHaveLength(1);
    expect(at.x).toBeLessThan(0);
    expect(at.y).toBeCloseTo(level);
    expect(Number.isFinite(at.z)).toBe(true);
    distance += at.distanceTo(before);
  });
  expect(distance).toBeGreaterThan(5);
  group.dispose();
});

it('changes its destination after a blocked walk without climbing or crossing a wall', () => {
  const { h, group } = setup(100);
  h.physics.addBox('wall', { x: 1, y: 0, z: -12 }, { x: 1.3, y: 3, z: 12 });
  group.spawn(enemyIndex('blot'), new THREE.Vector3(), { tag: 'test' });
  let distance = 0;
  h.run(40, (dt) => {
    const at = group.living()[0]!,
      before = at.clone();
    group.update(dt);
    expect(at.x).toBeLessThanOrEqual(0.55 + 1e-4);
    expect(at.y).toBeCloseTo(0);
    distance += at.distanceTo(before);
  });
  expect(distance).toBeGreaterThan(10);
  group.dispose();
});

it('sleeps distant guards and resumes independent wandering when the player is nearby', () => {
  const { h, group } = setup();
  h.place(200, 0, 200);
  group.spawn(enemyIndex('blot'), new THREE.Vector3(), { tag: 'stronghold' });
  h.run(10, (dt) => group.update(dt));
  expect(group.living()[0]!.length()).toBe(0);
  h.place(40, 0, 0);
  h.run(10, (dt) => group.update(dt));
  expect(group.living()[0]!.length()).toBeGreaterThan(0.5);
  group.dispose();
});
