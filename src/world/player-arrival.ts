import { Vector3 } from 'three';
import type { PhysicsWorld } from '@/engine/physics/world';
import { TUNING } from '@/content/tuning';
import { WATER_LEVEL } from '@/world/wilderness/generator';

/** Saves contain feet coordinates, but no flight state. Resume on loaded support, not in free fall. */
export function groundedArrival(physics: PhysicsWorld, position: Vector3): Vector3 {
  const result = position.clone();
  const r = TUNING.player.halfWidth;
  let floor = physics.ground?.(result.x, result.z) ?? 0;
  for (const [dx, dz] of [[-r, -r], [-r, r], [r, -r], [r, r]])
    floor = Math.max(floor, physics.ground?.(result.x + dx!, result.z + dz!) ?? floor);
  const top = Math.max(position.y + TUNING.player.stepHeight, floor + 1);
  const support = physics.groundBelow(result.x, top, result.z, top - floor + 1);
  result.y = Math.max(floor, support ?? floor, WATER_LEVEL) + 0.02;
  return result;
}
