import { Vector3 } from 'three';
import { expect, it } from 'vitest';
import { PhysicsWorld } from '@/engine/physics/world';
import { NpcBattles, NpcFighter } from '@/systems/combat/npc-combat';
import { walkNpc } from '@/systems/figures/npc-walking';

it('keeps the same avoidance path with hundreds of distant villagers', () => {
  const run = (population: number) => {
    const physics = new PhysicsWorld(4), battles = new NpcBattles();
    const walker = new NpcFighter(battles, physics, new Vector3(-2, 0, 0));
    new NpcFighter(battles, physics, new Vector3());
    for (let i = 0; i < population; i++)
      new NpcFighter(battles, physics, new Vector3(100 + i, 0, 100));
    const path: number[][] = [];
    for (let frame = 0; frame < 180; frame++) {
      walkNpc(walker, { x: 2, z: 0 }, () => 0, [], 1 / 60);
      path.push(walker.position.toArray());
    }
    return path;
  };
  expect(run(500)).toEqual(run(0));
});

it('includes blockers along a long movement segment, not just around its endpoint', () => {
  const physics = new PhysicsWorld(4), battles = new NpcBattles();
  const walker = new NpcFighter(battles, physics, new Vector3());
  new NpcFighter(battles, physics, new Vector3(2, 0, 0));
  walkNpc(walker, { x: 4, z: 0 }, () => 0, [], 1, 4);
  expect(Math.abs(walker.position.z)).toBeGreaterThan(0.84);
});
