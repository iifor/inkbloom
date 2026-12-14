import { residentWorld } from './support/identified-player';
import { RedFormat, UnsignedByteType } from 'three';
import { expect, it } from 'vitest';
import { color } from '@/content/palette';
import { XP } from '@/content/progression';
import { makeInkMaterial, SurfaceStateTexture } from '@/engine/render/ink-material';
import type { CitySkeleton } from '@/world/city/features';
import { applyPatch, type PatchContext } from '@/world/patch';
import { XUANMO_SURFACE, MINGLAN_SURFACE, type SurfaceInfo } from '@/world/city/surfaces';

it('packs one domain-blend byte per texel and samples the red channel across rows', () => {
  const width = SurfaceStateTexture.WIDTH;
  const state = new SurfaceStateTexture(width + 1, XUANMO_SURFACE);
  state.set(width, MINGLAN_SURFACE);
  state.update(2.4);
  const material = makeInkMaterial({ state });
  const { texture } = state;
  expect(texture.format).toBe(RedFormat);
  expect(texture.type).toBe(UnsignedByteType);
  expect(texture.image.height).toBe(2);
  expect(texture.image.data.byteLength).toBe(2 * width);
  expect(material.uniforms.uState!.value).toBe(texture);
  expect(material.uniforms.uStateWidth!.value).toBe(width);
  expect(material.vertexShader).toMatch(/texelFetch\(uState,[^;]+\)\.r;/);
  const pixels = texture.image.data;
  expect([...pixels.slice(width - 1, width + 2)]).toEqual([0, 255, 0]);
  const version = texture.version;
  state.set(width - 1, MINGLAN_SURFACE);
  state.set(width, XUANMO_SURFACE);
  state.update(2.4);
  expect([...pixels.slice(width - 1, width + 2)]).toEqual([255, 0, 0]);
  expect(texture.version).toBe(version + 1);
  material.dispose();
  state.dispose();
});

it.each([
  { faction: 'Minglan', start: XUANMO_SURFACE, target: MINGLAN_SURFACE, from: 0, to: 255 },
  { faction: 'Xuanmo', start: MINGLAN_SURFACE, target: XUANMO_SURFACE, from: 255, to: 0 },
])('delays the transition to $faction and reverses from the visible value', ({ start, target, from, to }) => {
  const state = new SurfaceStateTexture(2, start);
  const pixels = state.texture.image.data;
  const version = state.texture.version;
  state.set(0, target, 0.5);
  state.set(1, target, 2);
  expect(state.get(0)).toBe(target);
  state.update(0.5);
  expect(pixels[0]).toBe(from);
  expect(state.texture.version).toBe(version);
  state.update(1.2);
  const halfway = pixels[0]!;
  expect(halfway).toBe(128);
  expect(pixels[1]).toBe(from);
  state.set(0, start, 0.5);
  expect(state.get(0)).toBe(start);
  expect(pixels[0]).toBe(halfway);
  state.update(0.5);
  expect(pixels[0]).toBe(halfway);
  state.update(1.2);
  expect(pixels[0]).toBe(Math.round((halfway + from) / 2));
  state.set(0, start, 5); // Repeated target updates must not restart a fade.
  state.update(1.2);
  expect([...pixels.slice(0, 2)]).toEqual([from, to]);
  state.dispose();
});

it('cancels a pending transition without uploading unchanged pixels', () => {
  const state = new SurfaceStateTexture(1, MINGLAN_SURFACE);
  const version = state.texture.version;
  state.set(0, XUANMO_SURFACE, 1);
  state.update(0.5);
  state.set(0, MINGLAN_SURFACE);
  state.update(5);
  expect(state.texture.image.data[0]).toBe(255);
  expect(state.texture.version).toBe(version);
  state.dispose();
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
    monsters: [
      { type: 0, x: 0, z: 0, chunk: 0 },
      { type: 0, x: 500, z: 0, chunk: 0 },
    ],
    residents: [],
  };
}

const ctxFor = (skel: CitySkeleton): PatchContext => ({
  cityOf: (id) => (id === 'c' ? skel : null),
  wildMonsterOf: () => null,
  ruinOf: () => null,
});

it.each([0, 1])('pays only combat XP for guard %i regardless of nearby walls', (monster) => {
  const skel = skeleton(row(20, 1));
  const ctx = ctxFor(skel);
  const state = residentWorld('w', 1);
  expect(applyPatch(state, { kind: 'defeat', city: 'c', monster }, ctx).ok).toBe(true);
  const saved = state.cities.get('c')!;
  expect(saved.defeated[monster]).toBe(1);
  expect(saved.states.every((v) => v === XUANMO_SURFACE)).toBe(true);
  expect(saved.completed).toBe(false);
  expect(state.growth.xp).toBe(XP.monster);
  expect(state.growth.milestones).toEqual([]);
});
