import { Vector3 } from 'three';
import { expect, it } from 'vitest';
import { npcBattles, NpcFighter, type NpcEnemy } from '@/systems/combat/npc-combat';
import { strongholdThreats } from '@/systems/combat/stronghold-threats';
import { PhysicsWorld } from '@/engine/physics/world';
import { defenceLabel } from '@/world/stronghold-status';
import { headless } from './support/headless';

it('counts only living local PvE opponents and clears the warning after death or unload', () => {
  const h = headless(), battles = npcBattles(h.ctx);
  const enemy = (x: number, extra: Partial<NpcEnemy> = {}): NpcEnemy => ({ position: new Vector3(x, 0, 0),
    physics: h.physics, radius: 1, alive: () => true, damage: () => {}, ...extra });
  const live = enemy(4);
  for (const e of [live, enemy(45), enemy(1, { alive: () => false }), enemy(2, { localPlayer: true }),
    enemy(2, { thrown: true }), enemy(2, { physics: new PhysicsWorld(8) })]) battles.enemies.add(e);
  const at = { x: 0, z: 0 };
  expect(strongholdThreats(h.ctx, h.physics, at, false)).toEqual({ count: 1, nearest: { x: 4, z: 0 } });
  battles.enemies.delete(live);
  expect(defenceLabel('祭坛', strongholdThreats(h.ctx, h.physics, at, false))).toContain('祭坛安稳');
  const person = new NpcFighter(battles, h.physics, new Vector3(3, 0, 0));
  expect(defenceLabel('墨泉', strongholdThreats(h.ctx, h.physics, at, true))).toContain('有人靠近墨泉');
  expect(strongholdThreats(h.ctx, h.physics, at, false).count).toBe(0);
  person.hp = 0;
  expect(strongholdThreats(h.ctx, h.physics, at, true).count).toBe(0);
  person.dispose();
});
