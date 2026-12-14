import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { enemyIndex } from '@/content/enemies';
import { roleArea } from '@/content/role-area';
import { MonsterGroup } from '@/systems/combat/monsters';
import { headless } from './support/headless';

const eye = new THREE.Vector3(0, 0.6, 0);
const forward = new THREE.Vector3(0, 0, -1);
const field = { radius: 4, factors: [0.75, 0.5] } as const;

function setup() {
  const h = headless();
  const addGroup = () => {
    const group = new MonsterGroup(h.ctx, h.physics, new THREE.Group(), new THREE.MeshBasicMaterial());
    return (x: number, z = -5) => group.spawn(enemyIndex('blot'), new THREE.Vector3(x, 0, z), { tag: 'field' });
  };
  const hits: number[][] = [];
  h.ctx.events.on('monster:hit', ({ at, amount }) => hits.push([at.x, amount]));
  return { ...h, addGroup, spawn: addGroup(), hits };
}

describe('朱棠 · ranged impact field', () => {
  it('hits the primary once and shares the nearest-first budget across monster groups', () => {
    const h = setup();
    h.spawn(0);
    h.spawn(2);
    h.spawn(3);
    h.addGroup()(-1);
    const onContact = vi.fn();
    const shot = h.combat.shoot(eye, forward, 10, 40, { field, onContact });
    expect(shot).toMatchObject({ hitTarget: true, hitWorld: false, killed: false });
    expect(h.hits).toEqual([[0, 40], [-1, 30], [2, 20]]);
    expect(onContact).toHaveBeenCalledTimes(3);
    expect(h.count('shot:hit')).toBe(1);
  });

  it('locks the follow-up field at impact before a lethal hit can spawn more monsters', () => {
    const h = setup();
    h.spawn(0);
    h.spawn(1.5);
    h.spawn(2.5);
    h.ctx.events.on('monster:died', () => h.spawn(-1));
    const shot = h.combat.shoot(eye, forward, 10, 80, { field: roleArea('inkbloom/Zhutang', 'follow') });
    expect(shot.killed).toBe(true);
    expect(h.hits).toEqual([[1.5, 44]]);
    expect(h.count('shot:hit')).toBe(1);
  });

  it('uses the visible side of a wall and skips covered targets without consuming a multiplier', () => {
    const h = setup();
    h.physics.addBox('wall', { x: -4, y: 0, z: -5.2 }, { x: 4, y: 3, z: -5 });
    h.spawn(0, -6);
    h.spawn(2, -4);
    h.spawn(-5, -4);
    const shot = h.combat.shoot(eye, forward, 10, 40, { field });
    expect(shot).toMatchObject({ hitTarget: false, hitWorld: true, killed: false });
    expect(shot.point.z).toBeCloseTo(-5);
    expect(h.hits).toEqual([[2, 30]]);
    expect(h.count('shot:hit')).toBe(1);
  });

  it('checks cover between a direct contact and nearby monsters', () => {
    const h = setup();
    h.spawn(0);
    h.spawn(1.5);
    h.spawn(-2);
    h.physics.addBox('wall', { x: 0.7, y: 0, z: -7 }, { x: 0.8, y: 3, z: -3 });
    h.combat.shoot(eye, forward, 10, 40, { field });
    expect(h.hits).toEqual([[0, 40], [-2, 30]]);
  });

  it('resolves a ground impact and reports a kill once without skipping the next target', () => {
    const h = setup();
    h.physics.ground = () => 0;
    h.spawn(1);
    h.spawn(-2);
    const shot = h.combat.shoot(new THREE.Vector3(0, 2, -5), new THREE.Vector3(0, -1, 0), 10, 100, { field });
    expect(shot).toMatchObject({ hitTarget: false, hitWorld: true, killed: true });
    expect(h.count('monster:died')).toBe(1);
    expect(h.hits).toEqual([[-2, 50]]);
    expect(h.log.filter(e => e.type === 'shot:hit')).toEqual([
      { type: 'shot:hit', payload: { killed: true, heavy: true } },
    ]);
  });

  it('ignores the end of an empty ray, ordinary shots and observers', () => {
    const h = setup();
    h.spawn(1);
    h.combat.shoot(eye, forward, 5, 40, { field });
    expect(h.count('shot:hit')).toBe(0);
    h.spawn(0);
    h.combat.shoot(eye, forward, 10, 40);
    h.ctx.state.observing = true;
    h.combat.shoot(eye, forward, 10, 40, { field });
    expect(h.hits).toEqual([[0, 40]]);
    expect(h.count('shot:hit')).toBe(1);
  });
});
