import { Vector2, Vector3 } from 'three';
import { expect, it } from 'vitest';
import type { GameContext } from '@/game/types';
import { rainPool } from '@/world/climate/puddles';
import { createWilderness } from '@/world/wilderness/generator';
import { PuddleRipples } from '@/engine/render/puddle-paint';
import { groundUnder, stepRecording, stepLayers } from '@/systems/audio/footsteps';
import { footContact } from '@/systems/player/footfall';

it('dries inward without shifting a pool at a floating origin boundary', () => {
  let count = 0;
  for (let i = -100; i <= 100; ++i) {
    const x = 1460932.1 + i * 0.05, z = 6552;
    const full = rainPool(x, z, 1);
    if (full > 0.5) count++;
    expect(rainPool(x, z, 0)).toBe(0);
    expect(rainPool(x, z, 0.41)).toBeLessThanOrEqual(full);
    expect(rainPool(x - 512 * 2854, z - 512 * 13, 1)).toBeCloseTo(full, 7);
  }
  expect(count).toBeGreaterThan(5);
  expect(count).toBeLessThan(180);
});

it('keeps only live impacts, stable when rebased, with a fixed ripple budget', () => {
  const field = new PuddleRipples();
  for (let i = 0; i < 15; ++i) field.add(1460932.123, 6552, 5, 0.7);
  const origin = new Vector2(1460736, 6656);
  expect(field.update(origin, 5.4)).toBe(6);
  const hit = field.values[0]!.clone();
  origin.x += 512;
  field.update(origin, 5.5);
  expect(field.values[0]!.x).toBeCloseTo(hit.x - 512, 8);
  expect(field.update(origin, 6.2)).toBe(0);
  field.add(0, 0, 8, 1);
  field.clear();
  expect(field.update(origin, 8.2)).toBe(0);
});

const world = createWilderness(139079317, [], 8);
function fixture() {
  const position = new Vector3();
  const weather = { wet: 0.94, freshSnow: 0 };
  const ctx = {
    player: { position, walkYaw: 0, waterMode: 'dry' },
    wilderness: world, scenes: { active: { ref: { kind: 'wild' } } },
    renderer: { atmosphere: { year: 0.34, seaTemp: 23, weather } },
  } as unknown as GameContext;
  function at(x: number, z: number, y = world.heightAt(x, z)) {
    position.set(x, y, z);
    return groundUnder(ctx);
  }
  return { ctx, at, weather, position };
}

it('distinguishes an actual rain pool from merely damp turf and restores dry steps', () => {
  const { at, weather } = fixture();
  const pool = at(1460932.1, 6552);
  expect(pool.puddle).toBeGreaterThan(0.5);
  expect(stepRecording(pool, 0)!.extra.some(n => n.delay)).toBe(true);
  expect(stepLayers(pool, 0)).not.toEqual(stepLayers(pool, 1));
  weather.wet = 0;
  expect(at(1460932.1, 6552).puddle).toBe(0);
});

it('follows the individual sole at a pool edge', () => {
  const { at, ctx, position, weather } = fixture();
  let crossed = false;
  for (let i = 0; i < 70; i++) {
    at(1460929.1 + i * 0.1, 6552);
    const l = footContact(position, 0, 0), r = footContact(position, 0, 1);
    if (Math.abs(rainPool(l.x, l.z, weather.wet) - rainPool(r.x, r.z, weather.wet)) < 0.45) continue;
    const left = groundUnder(ctx, 0).puddle ?? 0, right = groundUnder(ctx, 1).puddle ?? 0;
    if (Math.abs(left - right) > 0.2) { crossed = true; break; }
  }
  expect(crossed).toBe(true);
});

it('never splashes through a deck, in sand, while flying, over snow or when already wading', () => {
  const { at, ctx } = fixture();
  for (const g of [at(127.75, 192, 0), at(-284, -7228), at(1309464, -201), at(846, 1310720)])
    expect(g.puddle ?? 0).toBe(0);
  Object.assign(ctx.player, { flying: true });
  expect(at(1460932.1, 6552).puddle ?? 0).toBe(0);
  Object.assign(ctx.player, { flying: false, waterMode: 'wading' });
  expect(at(-156, -7204).puddle).toBeUndefined();
});
