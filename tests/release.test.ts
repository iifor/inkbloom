import { residentWorld } from './support/identified-player';
import { describe, expect, it } from 'vitest';
import { color } from '@/content/palette';
import { XP } from '@/content/progression';
import { SurfaceStateTexture } from '@/engine/render/ink-material';
import { TUNING } from '@/content/tuning';
import type { CitySkeleton } from '@/world/city/features';
import { applyPatch, type PatchContext } from '@/world/patch';
import { releaseAround } from '@/world/paint/release';
import { DRAINED, ORIGINAL, graffiti, type SurfaceInfo } from '@/world/paint/surfaces';

it('fades newly released surfaces by distance and cancels the wash when ink drains them again', () => {
  const texture = new SurfaceStateTexture(Uint8Array.of(DRAINED, DRAINED, ORIGINAL));
  const pixels = texture.texture.image.data;
  texture.set(0, ORIGINAL, 0);
  texture.set(1, ORIGINAL, 0.6);
  expect(texture.get(1)).toBe(ORIGINAL);
  expect(Array.from(pixels.slice(0, 6))).toEqual([1, 0, 1, 0, 1, 255]);
  texture.update(0.5);
  expect(pixels[1]).toBeGreaterThan(0);
  expect(pixels[1]).toBeLessThan(255);
  expect(pixels[3]).toBe(0);
  texture.update(0.5);
  expect(pixels[3]).toBeGreaterThan(0);
  expect(pixels[3]).toBeLessThan(pixels[1]!);
  texture.set(0, DRAINED);
  texture.update(3);
  expect(Array.from(pixels.slice(0, 6))).toEqual([0, 0, 1, 255, 1, 255]);
  texture.dispose();
});

it('drains the existing pigment and reverses from the visible colour without a jump', () => {
  const purple = graffiti(color('purple'));
  const texture = new SurfaceStateTexture(Uint8Array.of(purple));
  const pixels = texture.texture.image.data;
  texture.set(0, DRAINED);
  expect(texture.get(0)).toBe(DRAINED);
  expect(Array.from(pixels.slice(0, 2))).toEqual([purple, 255]);
  texture.update(1.2);
  const halfway = pixels[1]!;
  expect(halfway).toBeCloseTo(128, 0);
  texture.set(0, purple, 2);
  expect(pixels[1]).toBe(halfway);
  texture.update(0.6);
  expect(pixels[1]).toBeGreaterThan(halfway);
  texture.set(0, purple);
  texture.update(1.8);
  expect(pixels[1]).toBe(255);
  texture.dispose();
});

/** A row of walls along x, one per metre-step `gap`, all in block 0. */
function row(n: number, gap: number): SurfaceInfo[] {
  return Array.from({ length: n }, (_, i) => ({
    kind: 'wall' as const,
    chunk: 0,
    color: color('red'),
    area: 10,
    x: i * gap,
    z: 0,
  }));
}

function skeleton(surfaces: SurfaceInfo[]): CitySkeleton {
  return {
    chunks: 1,
    surfaces,
    stains: [],
    studios: [{ building: 0, chunk: 0, door: { x: 0, z: 0 } }],
    homeStudio: 0,
    monsters: [
      { type: 0, x: 0, z: 0, chunk: 0 },
      { type: 0, x: 500, z: 0, chunk: 0 },
    ],
    residents: [],
  };
}

const ctxFor = (skel: CitySkeleton): PatchContext => ({
  cityOf: (id) => (id === 'c' ? skel : null),
  sourceOf: () => null,
  wildMonsterOf: () => null,
  ruinOf: () => null,
});

describe('releaseAround', () => {
  it('picks the nearest drained surfaces within the radius, up to the cap', () => {
    const surfaces = row(10, 2);
    const states = new Uint8Array(10);
    states[1] = ORIGINAL;
    expect(releaseAround(surfaces, states, 0, 0, { radius: 7, max: 10 })).toEqual([0, 2, 3]);
    expect(releaseAround(surfaces, states, 0, 0, { radius: 100, max: 2 })).toEqual([0, 2]);
    expect(releaseAround(surfaces, states, 100, 0, { radius: 5, max: 5 })).toEqual([]);
  });
});

describe('colour freed by fighting', () => {
  const rule = TUNING.release.monster;

  it('a defeated stronghold monster gives back the colour around its post', () => {
    const skel = skeleton(row(rule.max + 6, 1));
    const ctx = ctxFor(skel);
    const s = residentWorld('w', 1);
    const xp = s.growth.xp;
    expect(applyPatch(s, { kind: 'defeat', city: 'c', monster: 0 }, ctx).ok).toBe(true);
    const states = s.cities.get('c')!.states;
    const freed = [...states].filter((v) => v === ORIGINAL).length;
    expect(freed).toBe(Math.min(rule.max, Math.floor(rule.radius) + 1));
    // nearest first: the walls next to the post, not the far end of the street
    expect(states[0]).toBe(ORIGINAL);
    expect(states[skel.surfaces.length - 1]).toBe(DRAINED);
    expect(s.growth.xp - xp).toBeGreaterThanOrEqual(XP.monster + freed * XP.surface);
  });

  it('leaves graffiti alone and frees nothing for a monster far from any wall', () => {
    const skel = skeleton(row(4, 1));
    const ctx = ctxFor(skel);
    const s = residentWorld('w', 1);
    s.inventory.generic = 50;
    expect(applyPatch(s, { kind: 'defeat', city: 'c', monster: 1 }, ctx).ok).toBe(true);
    expect([...s.cities.get('c')!.states]).toEqual([0, 0, 0, 0]);
    // block 0 still has a stronghold monster standing, so set the graffiti by hand
    s.cities.get('c')!.states[0] = graffiti(color('blue'));
    applyPatch(s, { kind: 'defeat', city: 'c', monster: 0 }, ctx);
    expect(s.cities.get('c')!.states[0]).toBe(graffiti(color('blue')));
    expect(s.cities.get('c')!.states[1]).toBe(ORIGINAL);
  });
});
