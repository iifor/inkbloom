// What wild animals run from: a player on foot or flying low, ink monsters, and people fighting.
// Gathered once a frame, then each herd or animal checks the nearest.
import type { GameContext } from '@/game/types';
import { npcBattles } from '@/systems/combat/npc-combat';

/** Above this height over the ground, a flying or gliding player is no threat, metres. */
export const OVERHEAD = 8;

export interface Danger {
  readonly x: number;
  readonly z: number;
  /** A running player or a monster: animals bolt from further off. */
  readonly fierce: boolean;
}

export function wildlifeDangers(ctx: GameContext): Danger[] {
  const out: Danger[] = [];
  const { player, wilderness } = ctx;
  const p = player.position;
  if (p.y - wilderness.heightAt(p.x, p.z) < OVERHEAD) out.push({ x: p.x, z: p.z, fierce: player.speed > 5 });
  const physics = ctx.scenes?.active.physics;
  const battles = npcBattles(ctx);
  for (const enemy of battles.enemies)
    if (!enemy.localPlayer && !enemy.thrown && enemy.physics === physics && enemy.alive())
      out.push({ x: enemy.position.x, z: enemy.position.z, fierce: true });
  for (const person of battles.people)
    if (person.alive && person.target && person.physics === physics)
      out.push({ x: person.position.x, z: person.position.z, fierce: false });
  return out;
}

/** The danger nearest (x, z), with its distance, if any is within `reach`. */
export function nearestDanger(dangers: readonly Danger[], x: number, z: number, reach: number) {
  let found: Danger | undefined;
  let best = reach;
  for (const d of dangers) {
    const distance = Math.hypot(d.x - x, d.z - z);
    if (distance < best) { best = distance; found = d; }
  }
  return found && { danger: found, distance: best };
}
