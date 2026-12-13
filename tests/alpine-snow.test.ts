import { Vector2 } from 'three';
import { expect, it } from 'vitest';
import { ALPINE_LINE, alpinePack, surfaceSnow } from '@/world/climate/temperature';
import { createWilderness } from '@/world/wilderness/generator';
import { treelineAt } from '@/world/wilderness/ecology-rules';
import { MAX_SNOW_PRINTS, SnowTrail } from '@/engine/render/snow-trail';
import { Footfalls, snowAtFeet } from '@/systems/player/footfall';
import { stepRecording } from '@/systems/audio/footsteps';
import type { GameContext } from '@/game/types';

it('matches the mountain naming boundary without turning summer plains or desert mesas white', () => {
  const w = createWilderness(139079317, [], 8);
  expect(ALPINE_LINE).toBe(treelineAt(w, 1310192, -128) - 6);
  const y = w.terrainHeightAt(1310192, -128);
  expect(y).toBeGreaterThan(ALPINE_LINE);
  expect(surfaceSnow(y, 25, 0, 0)).toBe(1);
  expect(surfaceSnow(10, 25, 0, 0)).toBe(0);
  expect(surfaceSnow(52, 25, 1, 0)).toBe(0);
  expect(surfaceSnow(110, 12, 1, 0)).toBeCloseTo(0.4);
  expect(surfaceSnow(8, 25, 0, 0.3)).toBeCloseTo(0.3);
  expect(alpinePack(ALPINE_LINE - 3)).toBeCloseTo(0.5);
});

it('shares snow depth with recorded steps and melts locally at a hot spring', () => {
  const ctx = {
    player: { position: { x: 87, y: 34, z: -64 }, waterMode: 'dry' },
    renderer: { atmosphere: { seaTemp: 25, weather: { freshSnow: 0 } }, warmSpot: { x: 30, y: -64, z: 3 } },
    wilderness: {},
  } as unknown as GameContext;
  const snow = snowAtFeet(ctx);
  expect(snow).toBe(1);
  expect(stepRecording({ snow, leaves: 0, wet: 0, footing: 'rock' }, 1)?.key).toBe('stepSnow');
  ctx.player.position.x = 30;
  expect(snowAtFeet(ctx)).toBe(0);
  ctx.player.position.x = 39;
  expect(snowAtFeet(ctx)).toBeLessThan(0.5);
});

it('alternates by actual travel and ignores a blocked character or a teleport', () => {
  const feet = new Footfalls();
  const contacts: number[] = [];
  for (let i = 0; i < 300; i++) {
    const side = feet.advance(1.6 / 60, 1 / 60, 1.1566, false);
    if (side !== null) contacts.push(side);
  }
  expect(contacts).toEqual(Array.from({ length: 14 }, (_, i) => (i + 1) % 2));
  expect(feet.advance(0, 1, 1, false)).toBeNull();
  expect(feet.advance(350, 1 / 60, 1, false)).toBeNull();
  feet.reset();
  expect(feet.advance(0.22, 0.13, 1, false)).toBe(1);
  feet.land();
  expect(feet.advance(0.24, 0.15, 1, false)).toBeNull();
  expect(feet.advance(0.30, 0.19, 1, false)).toBe(0);
});

it('keeps snow impressions fixed across render origin shifts and lets them fill in', () => {
  const trail = new SnowTrail(), eye = { x: 1309464.007, y: 97, z: -201.032 };
  trail.press(eye.x, 96, eye.z, 0.45, 1, 100);
  for (const offset of [1309184, 1309696]) {
    trail.update(eye, new Vector2(offset, -512), 101);
    expect(trail.count).toBe(1);
    expect(trail.soles[0]!.x + offset).toBeCloseTo(eye.x, 7);
    expect(trail.soles[0]!.y - 512).toBeCloseTo(eye.z, 7);
  }
  trail.update(eye, new Vector2(), 118);
  expect(Math.abs(trail.soles[0]!.w)).toBeLessThan(0.5);
  trail.update(eye, new Vector2(), 129);
  expect(trail.count).toBe(0);
  for (let i = 0; i < 150; i++) trail.press(eye.x, 96, eye.z, 1, 1, 130);
  trail.update(eye, new Vector2(), 131);
  expect(trail.count).toBe(MAX_SNOW_PRINTS);
  trail.update({ ...eye, z: 2 }, new Vector2(), 132);
  expect(trail.count).toBe(0);
  trail.clear();
  trail.update(eye, new Vector2(), 133);
  expect(trail.count).toBe(0);
});
