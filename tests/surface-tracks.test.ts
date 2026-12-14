import { describe, expect, it, vi } from 'vitest';
import { Vector2, Vector3 } from 'three';
import { FootprintTrail } from '@/engine/render/snow-trail';
import type { GameContext } from '@/game/types';
import { Footfalls, footContact } from '@/systems/player/footfall';
import { RiverSpray } from '@/systems/wilderness/river-spray';
import { createWilderness, WATER_LEVEL } from '@/world/wilderness/generator';
import { springLevel, springsNear } from '@/world/wilderness/landmarks';

const wilderness = createWilderness(139079317, [], 8);
function fixture() {
  const player = { walkYaw: 0, waterMode: 'wading', speed: 1.6, position: new Vector3(-156, WATER_LEVEL - 0.16, -7204) };
  const renderer = { ripple: vi.fn(), waterSplash: vi.fn(), swimmerWake: vi.fn() };
  const ctx = { player, renderer, wilderness, combat: { alive: true }, scenes: { active: { ref: { kind: 'wild' } } } };
  return { player, renderer, spray: new RiverSpray(ctx as unknown as GameContext) };
}

describe('one water contact per footfall', () => {
  it('moves the ring and droplets from foot to foot without an extra centre ring', () => {
    const { player, renderer, spray } = fixture();
    const gait = new Footfalls();
    const dt = 1 / 60;
    for (let frame = 0; frame < 600; frame++) {
      const side = gait.advance(player.speed * dt, dt, 1.16, true);
      if (side !== null) spray.footstep(side);
      spray.playerWake(dt, 0, -player.speed * dt);
    }
    expect(renderer.ripple).toHaveBeenCalledTimes(16);
    expect(renderer.waterSplash).toHaveBeenCalledTimes(16);
    for (const [i, ring] of renderer.ripple.mock.calls.entries()) {
      expect(ring[0]).toBeCloseTo(-156 + (i % 2 === 0 ? 0.099 : -0.099), 5);
      expect(renderer.waterSplash.mock.calls[i]!.slice(0, 2)).toEqual(ring.slice(0, 2));
    }
    player.speed = 0;
    spray.playerWake(1.2, 0, 0);
    expect(renderer.ripple).toHaveBeenCalledTimes(17);
    expect(renderer.waterSplash).toHaveBeenCalledTimes(16);
  });

  it('uses the same raised water level for a quiet step and a stronger two-foot landing', () => {
    const { player, renderer, spray } = fixture();
    const pool = springsNear(wilderness, 1310192, -128, 110)[0]!;
    const y = springLevel(pool, wilderness);
    player.waterMode = 'dry';
    player.position.set(pool.x, wilderness.heightAt(pool.x, pool.z), pool.z);
    spray.footstep(1);
    spray.land(pool.x, pool.z, 0.87, y);
    expect(renderer.waterSplash.mock.calls.map(args => args[6])).toEqual([y, y]);
    expect(renderer.ripple.mock.calls.map(args => args[4])).toEqual([y, y]);
    expect(renderer.waterSplash.mock.calls[1]![2]).toBeGreaterThan(renderer.waterSplash.mock.calls[0]![2]);
    player.position.y = y + 1;
    spray.footstep(0);
    expect(renderer.ripple).toHaveBeenCalledTimes(2);
  });
});

it('pairs sand impressions across a turn and makes wind erosion irreversible', () => {
  const trail = new FootprintTrail();
  const eye = new Vector3(1309464.12, 1, 0);
  const origin = new Vector2(1309696, 0);
  const left = footContact(eye, Math.PI / 2, 0, true);
  const right = footContact(eye, Math.PI / 2, 1, true);
  expect(left.z - right.z).toBeCloseTo(0.198);
  trail.press(left.x, 1, left.z, left.yaw, 1, 100, 0);
  trail.press(right.x, 1, right.z, right.yaw, 1, 100, 1);
  trail.press(eye.x, 1, eye.z, 0, 1, 100);
  trail.update(eye, origin, 100, 7);
  expect(trail.count).toBe(3);
  expect(trail.surfaces.slice(0, 3).map(v => v.x)).toEqual([0, 1, -1]);
  expect(trail.soles[0]!.x + origin.x).toBeCloseTo(left.x, 6);
  trail.update(eye, origin, 104, 7);
  expect(trail.count).toBe(2);
  trail.update(eye, origin, 105, 0);
  expect(trail.count).toBe(2);
  expect(trail.surfaces[0]!.toArray()).toEqual([1, 5]);
  trail.update(eye, origin, 127, 0);
  expect(trail.count).toBe(0);
});
