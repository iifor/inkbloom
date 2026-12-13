import type { GameContext } from '@/game/types';
import type { PhysicsWorld } from '@/engine/physics/world';
import type { Point } from '@/world/objectives';
import type { StrongholdThreat } from '@/world/stronghold-status';
import { npcBattles } from './npc-combat';

/** Loaded, living PvE opponents in the site's perimeter. Players and projectiles are excluded. */
export function strongholdThreats(ctx: GameContext, physics: PhysicsWorld, at: Point, ink: boolean,
  radius = 40): StrongholdThreat {
  const battles = npcBattles(ctx);
  let count = 0, nearest: Point | null = null, best = Infinity;
  const consider = (p: Point) => {
    if (Math.hypot(p.x - at.x, p.z - at.z) > radius) return;
    count++;
    const d = Math.hypot(p.x - ctx.player.position.x, p.z - ctx.player.position.z);
    if (d < best) { best = d; nearest = { x: p.x, z: p.z }; }
  };
  if (ink) {
    for (const person of battles.people)
      if (person.physics === physics && person.alive && !person.sheltered) consider(person.position);
  } else {
    for (const enemy of battles.enemies)
      if (enemy.physics === physics && !enemy.localPlayer && !enemy.thrown && enemy.alive()) consider(enemy.position);
  }
  return { count, nearest };
}
