import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { ENEMIES, enemyIndex } from '@/content/enemies';
import { MonsterGroup } from '@/systems/combat/monsters';
import { headless } from './support/headless';

const make = () => {
  const h = headless();
  h.physics.ground = () => 0;
  const group = () => new MonsterGroup(h.ctx, h.physics, new THREE.Group(), new THREE.MeshBasicMaterial());
  return { h, group };
};

it('separates coincident monsters across independently spawned groups using their actual sizes', () => {
  const { h, group } = make();
  h.place(100, 0, 100);
  const a = group(),
    b = group();
  a.spawn(enemyIndex('giant'), new THREE.Vector3(), { tag: 'city' });
  b.spawn(enemyIndex('blot'), new THREE.Vector3(), { tag: 'infection' });
  h.run(1, (dt) => {
    a.update(dt);
    b.update(dt);
  });
  const spacing = ENEMIES[enemyIndex('giant')]!.halfWidth + ENEMIES[enemyIndex('blot')]!.halfWidth;
  expect(a.living()[0]!.distanceTo(b.living()[0]!)).toBeGreaterThanOrEqual(spacing - 1e-5);
  a.dispose();
  b.dispose();
});

it.each([1, 7, 42, 100, 901, 2026, 4703, 8001])(
  'keeps a chasing crowd separated, including a lunging monster (seed %i)',
  (seed) => {
    let state = seed;
    const random = vi
      .spyOn(Math, 'random')
      .mockImplementation(() => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
    try {
      const { h, group } = make();
      const a = group(),
        b = group();
      h.place(0, 0, 0);
      const keys = ['blot', 'blot', 'giant', 'weasel'] as const;
      keys.forEach((key, i) =>
        (i % 2 ? b : a).spawn(enemyIndex(key), new THREE.Vector3(-3 + i * 2, 0, -10), { tag: 'test', key }),
      );
      let min = Infinity;
      // Same insertion order as the two groups' living arrays.
      const radii = [0, 2, 1, 3].map((i) => ENEMIES[enemyIndex(keys[i]!)]!.halfWidth);
      h.run(5, (dt) => {
        a.update(dt);
        b.update(dt);
        const at = [...a.living(), ...b.living()];
        for (let i = 0; i < at.length; i++)
          for (let j = i + 1; j < at.length; j++) {
            if (Math.abs(at[i]!.y - at[j]!.y) > 0.7) continue;
            min = Math.min(min, Math.hypot(at[i]!.x - at[j]!.x, at[i]!.z - at[j]!.z) - radii[i]! - radii[j]!);
          }
      });
      expect(min).toBeGreaterThanOrEqual(-0.01);
      a.dispose();
      b.dispose();
    } finally {
      random.mockRestore();
    }
  },
);

it('does not push overlapping monsters on separate floors and releases removed bodies', () => {
  const { h, group } = make();
  h.place(100, 0, 100);
  h.physics.addBox('deck', { x: -2, y: 2, z: -2 }, { x: 2, y: 2.2, z: 2 });
  const a = group(),
    b = group();
  a.spawn(enemyIndex('blot'), new THREE.Vector3(), { tag: 'lower' });
  b.spawn(enemyIndex('blot'), new THREE.Vector3(0, 2.2, 0), { tag: 'upper' });
  h.run(0.5, (dt) => {
    a.update(dt);
    b.update(dt);
  });
  expect(a.living()[0]!.x).toBe(0);
  expect(b.living()[0]!.x).toBe(0);
  b.dispose();
  const c = group();
  c.spawn(enemyIndex('blot'), new THREE.Vector3(0, 2.2, 0), { tag: 'replacement' });
  h.run(0.5, (dt) => c.update(dt));
  expect(c.living()[0]!.x).toBe(0);
  a.clear('lower');
  c.dispose();
  a.dispose();
});

it('does not separate a monster through the wall beside it', () => {
  const { h, group } = make();
  h.place(100, 0, 100);
  h.physics.addBox('wall', { x: -1, y: 0, z: -3 }, { x: -0.5, y: 4, z: 3 });
  const g = group();
  g.spawn(enemyIndex('blot'), new THREE.Vector3(0, 0, 0), { tag: 'test' });
  g.spawn(enemyIndex('blot'), new THREE.Vector3(0.1, 0, 0), { tag: 'test' });
  h.run(1, (dt) => g.update(dt));
  expect(g.living()[0]!.x).toBeGreaterThanOrEqual(-0.05 - 1e-4);
  expect(g.living()[0]!.distanceTo(g.living()[1]!)).toBeGreaterThanOrEqual(0.9 - 1e-4);
  g.dispose();
});
