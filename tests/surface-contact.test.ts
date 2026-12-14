import { Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import { EventBus, type GameEvents } from '@/game/events';
import type { GameContext } from '@/game/types';
import { AudioSystem } from '@/systems/audio/audio-system';
import { groundUnder, stepLayers, stepRecording } from '@/systems/audio/footsteps';
import { springSurfaceAt } from '@/systems/player/surface-contact';
import { createWilderness, WATER_LEVEL } from '@/world/wilderness/generator';
import { springLevel, springsNear } from '@/world/wilderness/landmarks';

const world = createWilderness(139079317, [], 8);
function fixture() {
  const position = new Vector3();
  const ctx = {
    events: new EventBus<GameEvents>(),
    wilderness: world,
    player: { position, waterMode: 'dry' },
    scenes: { active: { ref: { kind: 'wild' } } },
    renderer: { atmosphere: { year: 0.38, seaTemp: 23, weather: { wet: 0, freshSnow: 0 } } },
  } as unknown as GameContext;
  function at(x: number, z: number, y = world.heightAt(x, z)) {
    position.set(x, y, z);
    return groundUnder(ctx);
  }
  return { ctx, at };
}

it('recognises the arid hillside and marine sand even when the base biome is mountain or grass', () => {
  const { at } = fixture();
  for (let x = 838; x <= 854; x += 4) {
    for (let z = 1310712; z <= 1310728; z += 4) {
      expect(at(x, z)).toMatchObject({ footing: 'sand', sandKind: 'dune', dampSand: 0, leaves: 0 });
    }
  }
  const shore = at(-284, -7228);
  expect(shore).toMatchObject({ footing: 'sand', sandKind: 'beach', dampSand: 0 });
  expect(stepRecording(shore, 1)?.key).toBe('stepSoft');
});

it('packs sand near the waterline, retaining separate wet and dry sound layers', () => {
  const { at } = fixture();
  const dry = at(-284, -7228);
  let x = -156;
  while (x > -284 && world.terrainHeightAt(x, -7204) < WATER_LEVEL + 0.01) x--;
  const damp = at(x, -7204);
  expect(damp.footing).toBe('sand');
  expect(damp.dampSand).toBeGreaterThan(0.5);
  expect(stepRecording(damp, 0)!.extra[0]!.freq).toBeLessThan(stepRecording(dry, 0)!.extra[0]!.freq!);
  expect(stepLayers(damp, 0)).not.toEqual(stepLayers(dry, 0));
});

it('keeps the deck, stone, snow, wading, and grassy meadow distinct', () => {
  const { at, ctx } = fixture();
  expect(at(127.75, 192, 0).footing).toBe('wood');
  expect(at(64, 64).footing).toBe('stone');
  expect(at(1460970.1, 6577.5).footing).toBe('grass');
  expect(stepRecording(at(1309464, -201), 0)?.key).toBe('stepSnow');
  Object.assign(ctx.player, { waterMode: 'wading' });
  const shallows = at(-156, -7204);
  expect(shallows.footing).toBe('shallows');
  expect(stepLayers(shallows, 0)).not.toEqual(stepLayers(shallows, 1));
});

it('matches the raised pool, excludes the dry rim, a floating player and other scenes', () => {
  const { ctx, at } = fixture();
  const spring = springsNear(world, 1310192, -128, 110)[0]!;
  const { x, y, z, r } = spring;
  const level = springLevel(spring, world);
  expect(springSurfaceAt(ctx, x, y, z)).toBe(level);
  const pool = at(x, z);
  expect(pool).toMatchObject({ footing: 'shallows', spring: true, snow: 0 });
  expect(stepLayers(pool, 0)[1]?.delay).toBeGreaterThan(0);
  expect(springSurfaceAt(ctx, x, level + 0.02, z)).toBeUndefined();
  expect(springSurfaceAt(ctx, x, y - 2, z)).toBeUndefined();
  const a = Math.PI / 20;
  const rx = x + 0.995 * r * Math.cos(a), rz = z + 0.995 * r * Math.sin(a);
  expect(springSurfaceAt(ctx, rx, world.heightAt(rx, rz), rz)).toBeUndefined();
  ctx.player.flying = true;
  expect(springSurfaceAt(ctx, x, y, z)).toBeUndefined();
  ctx.player.flying = false;
  Object.assign(ctx.scenes.active, { ref: { kind: 'city' } });
  expect(springSurfaceAt(ctx, x, y, z)).toBeUndefined();
});

it('lands softly on a dune and switches to a splash for water entry', () => {
  const { ctx, at } = fixture();
  at(846, 1310720);
  const audio = new AudioSystem(ctx);
  audio.synth.ctx = {} as AudioContext;
  const sample = vi.spyOn(audio.synth, 'sample').mockReturnValue(true);
  vi.spyOn(audio.synth, 'noise').mockImplementation(() => {});
  ctx.events.emit('player:land', { impact: 0.35, water: false });
  ctx.events.emit('player:land', { impact: 0.35, water: true });
  ctx.events.emit('player:land', { impact: 0.35, water: true, surfaceY: 36 });
  expect(sample.mock.calls.map(([key]) => key)).toEqual(['stepSoft', 'waterEntry', 'waterEntry']);
  expect(sample.mock.calls[2]![1]!.gain).toBeLessThan(sample.mock.calls[1]![1]!.gain!);
  ctx.events.clear();
});
