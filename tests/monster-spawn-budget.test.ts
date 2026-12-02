import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { MonsterGroup } from '@/systems/combat/monsters';
import { enemyIndex } from '@/content/enemies';
import { headless } from './support/headless';

afterEach(() => vi.restoreAllMocks());

function fixture() {
  const h = headless();
  h.physics.ground = () => 0;
  h.place(1000, 0, 1000);
  const group = new MonsterGroup(h.ctx, h.physics, new THREE.Group(), new THREE.MeshBasicMaterial());
  const move = vi.spyOn(h.physics, 'moveBody');
  return { h, group, move };
}

it('does not run hundreds of offscreen guards through physics on their first update', () => {
  const { h, group, move } = fixture();
  for (let i = 0; i < 565; i++)
    group.spawn(enemyIndex('blot'), new THREE.Vector3((i % 25) * 4, 0.05, Math.floor(i / 25) * 4), {
      tag: 'stronghold',
    });
  h.run(1, (dt) => group.update(dt));
  expect(group.living()).toHaveLength(565);
  expect(move).not.toHaveBeenCalled();
  expect(group.living().every((p) => p.y === 0.05)).toBe(true);
  group.dispose();
});

it('grounds and wakes a guard when the player approaches', () => {
  const { h, group, move } = fixture();
  group.spawn(enemyIndex('blot'), new THREE.Vector3(0, 0.05, 0), { tag: 'stronghold' });
  group.update(1 / 60);
  expect(move).not.toHaveBeenCalled();
  h.place(40, 0, 0);
  h.run(0.5, (dt) => group.update(dt));
  expect(move).toHaveBeenCalled();
  expect(group.living()[0]!.y).toBe(0);
  group.dispose();
});

it.each([false, true])('wakes a fresh distant guard on damage (by NPC: %s)', (byNpc) => {
  const { group, move } = fixture();
  group.spawn(enemyIndex('blot'), new THREE.Vector3(0, 0.05, 0), { tag: 'stronghold' });
  group.update(1 / 60);
  expect(move).not.toHaveBeenCalled();
  group
    .inSphere(new THREE.Vector3(0, 1, 0), 1)[0]!
    .damage(1, new THREE.Vector3(1, 0, 0), { byNpc, knock: 3 });
  group.update(1 / 60);
  expect(move).toHaveBeenCalled();
  group.dispose();
});

it('continues an already active fall when the player moves far away', () => {
  const { h, group, move } = fixture();
  h.place(40, 0, 0);
  group.spawn(enemyIndex('blot'), new THREE.Vector3(0, 6, 0), { tag: 'stronghold' });
  group.update(1 / 60);
  expect(group.living()[0]!.y).toBeLessThan(6);
  h.place(1000, 0, 1000);
  move.mockClear();
  h.run(1, (dt) => group.update(dt));
  expect(move).toHaveBeenCalled();
  expect(group.living()[0]!.y).toBe(0);
  group.dispose();
});

it('keeps distant raiders moving toward their destination immediately', () => {
  const { h, group, move } = fixture();
  group.spawn(enemyIndex('blot'), new THREE.Vector3(40, 0, 0), {
    tag: 'raid',
    destination: { x: 0, z: 0 },
  });
  h.run(1, (dt) => group.update(dt));
  expect(move).toHaveBeenCalled();
  expect(group.living()[0]!.x).toBeLessThan(39);
  group.dispose();
});
