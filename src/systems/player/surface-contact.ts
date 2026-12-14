import type { GameContext } from '@/game/types';
import { springLevel, springsNear, type Spring } from '@/world/wilderness/landmarks';
import { WATER_LEVEL } from '@/world/wilderness/water-level';

// Match the water fan in build-landmarks.ts. The largest pool radius is 4.2 m.
const HALF_SECTOR = Math.PI / 20;
const APOTHEM = Math.cos(HALF_SECTOR);
const levels = new WeakMap<Spring, number>();

/** World-space water height at grounded feet, including high mountain pools. */
export function springSurfaceAt(ctx: GameContext, x: number, y: number, z: number): number | undefined {
  const { player, scenes, wilderness } = ctx;
  if (scenes.active.ref.kind !== 'wild' || player.flying || player.pilotBoat || y < WATER_LEVEL + 1) return;

  const pool = springsNear(wilderness, x, z, 4.2)[0];
  if (!pool) return;
  const dx = x - pool.x, dz = z - pool.z;
  const radius = Math.hypot(dx, dz);
  if (radius >= pool.r) return;
  // In the narrow outer band, use the closest straight edge instead of a circle.
  if (radius > pool.r * APOTHEM) {
    const angle = Math.abs(Math.atan2(dz, dx)) % (2 * HALF_SECTOR) - HALF_SECTOR;
    if (radius * Math.cos(angle) >= pool.r * APOTHEM) return;
  }

  // Pool sites are immutable and scoped to a generated world. Reuse the same
  // 17 terrain samples as the rendered surface across both feet and listeners.
  let level = levels.get(pool);
  if (level === undefined) {
    level = springLevel(pool, wilderness);
    levels.set(pool, level);
  }
  if (y >= level || Math.abs(y - wilderness.heightAt(x, z)) > 0.28) return;
  return level;
}
