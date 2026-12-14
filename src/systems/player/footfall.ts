import type { GameContext } from '@/game/types';
import { coastalWarmth, surfaceSnow } from '@/world/climate/temperature';
import { smoothstep } from '@/world/math/noise';

/** The same spring melt and permanent cover as the visible ground. */
export function snowAtFeet(ctx: GameContext): number {
  const { player, renderer, wilderness } = ctx;
  if (player.waterMode !== 'dry') return 0;
  const { x, y, z } = player.position;
  const a = renderer.atmosphere;
  const warmth = coastalWarmth(wilderness.planet, x, z);
  const cover = surfaceSnow(y, a.seaTemp, wilderness.planet?.dryClimate(x, z) ?? 0, a.weather.freshSnow, warmth);
  const spring = renderer.warmSpot;
  return spring?.z > 0
    ? cover * smoothstep(spring.z + 0.5, spring.z + 14, Math.hypot(x - spring.x, z - spring.y))
    : cover;
}

/** Plant each foot just ahead of the body. Keep the pair centred on landing. */
export function footContact(p: { x: number; z: number }, yaw: number, side: number, landing = false) {
  const sign = side ? 1 : -1;
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  const reach = landing ? 0.015 : 0.11;
  return {
    x: p.x + sign * 0.099 * cos - sin * reach,
    z: p.z - sign * 0.099 * sin - cos * reach,
    yaw: yaw - sign * 0.10,
  };
}

/** Advance only by distance actually covered on the ground. An audio
 * context is optional, so the player supplies the contacts to both listeners. */
export class Footfalls {
  private phase = 0.72;
  private side = 0;

  reset(): void {
    this.phase = 0.72;
    this.side = 0;
  }

  /** Both feet just planted. Allow a full stride before another sound. */
  land(): void {
    this.phase = 0;
  }

  advance(distance: number, dt: number, cycle: number, wading: boolean): number | null {
    if (dt <= 0 || distance < 0.12 * dt || distance >= 2) return null;
    const speed = distance / dt;
    const step = 0.5 * cycle + 0.21 * Math.max(0, speed - 1.6);
    this.phase += wading ? dt / 0.63 : distance / step;
    if (this.phase < 1) return null;
    this.phase %= 1;
    this.side ^= 1;
    return this.side;
  }
}
