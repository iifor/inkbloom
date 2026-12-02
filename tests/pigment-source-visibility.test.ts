import { afterEach, expect, it, vi } from 'vitest';
import { BufferGeometry, Group, Mesh, MeshBasicMaterial, Texture, type ShaderMaterial } from 'three';
import { WildSources } from '@/systems/wilderness/pigment-sources';
import { buildSource } from '@/systems/wilderness/build-source';
import { TUNING } from '@/content/tuning';
import { PIGMENT_SOURCES } from '@/content/pigment-sources';
import type { PigmentSource } from '@/world/wilderness/sources';
import { headless } from './support/headless';

vi.mock('@/systems/wilderness/build-source', () => ({ buildSource: vi.fn(() => new BufferGeometry()) }));
afterEach(() => vi.clearAllMocks());

function setup() {
  const h = headless(), root = new Group(), material = new MeshBasicMaterial(), wind = new Texture();
  const prompts = new Set<unknown>();
  const releases: ReturnType<typeof vi.fn>[] = [];
  Object.assign(h.ctx, {
    wilderness: { heightAt: () => 0 },
    interactions: { add: (prompt: unknown) => {
      prompts.add(prompt);
      const off = vi.fn(() => { prompts.delete(prompt); });
      releases.push(off);
      return off;
    } },
  });
  const sources = new WildSources(h.ctx, material, root, wind);
  const source = (x: number, id = String(x), kind = 0): PigmentSource => ({
    id, x, y: 0, z: 0, kind, color: 1, amount: 3, ink: 2,
  });
  const dispose = () => { sources.dispose(); material.dispose(); wind.dispose(); };
  return { ...h, root, sources, prompts, releases, source, wind, dispose };
}

it('does no mesh work for distant or harvested sources while retaining their prompts', () => {
  const s = setup();
  s.ctx.state.harvested.set('harvested', s.ctx.state.clock);
  s.sources.add([s.source(500), s.source(1, 'harvested')]);
  expect(s.prompts.size).toBe(2);
  expect(buildSource).not.toHaveBeenCalled();
  s.sources.update(1 / 60);
  expect(buildSource).not.toHaveBeenCalled();
  expect(s.root.children).toHaveLength(0);
  s.dispose();
});

it('builds the nearest eligible source first, at most one per update', () => {
  const s = setup();
  s.sources.add([s.source(130), s.source(30), s.source(3)]);
  expect(buildSource).not.toHaveBeenCalled();
  for (let i = 0; i < 3; i++) {
    s.sources.update(1 / 60);
    expect(buildSource).toHaveBeenCalledTimes(i + 1);
  }
  expect(vi.mocked(buildSource).mock.calls.map(([source]) => source.x)).toEqual([3, 30, 130]);
  s.sources.update(1);
  expect(buildSource).toHaveBeenCalledTimes(3);
  s.dispose();
});

it('responds to fast movement and keeps completed meshes for return visits', () => {
  const s = setup();
  s.sources.add([s.source(1), s.source(500)]);
  s.sources.update(1 / 60);
  const first = s.root.children[0]!;
  s.place(500, 0, 0);
  s.sources.update(1 / 60);
  expect(first.visible).toBe(false);
  expect(buildSource).toHaveBeenCalledTimes(2);
  s.place(0, 0, 0);
  s.sources.update(1 / 60);
  expect(first.visible).toBe(true);
  expect(buildSource).toHaveBeenCalledTimes(2);
  s.dispose();
});

it('hides harvested sources and shows the same mesh after regrowth', () => {
  const s = setup();
  s.sources.add([s.source(1)]);
  s.sources.update(1 / 60);
  const mesh = s.root.children[0]!;
  s.ctx.state.harvested.set('1', s.ctx.state.clock);
  s.sources.update(1);
  expect(mesh.visible).toBe(false);
  s.ctx.state.clock += TUNING.economy.regrowSeconds;
  s.sources.update(1);
  expect(mesh.visible).toBe(true);
  expect(buildSource).toHaveBeenCalledTimes(1);
  s.dispose();
});

it('cancels unloaded work and releases each mesh and interaction exactly once', () => {
  const s = setup();
  const release = s.sources.add([s.source(1), s.source(2)]);
  s.sources.update(1 / 60);
  const mesh = s.root.children[0] as Mesh, disposeGeometry = vi.spyOn(mesh.geometry, 'dispose');
  release();
  s.sources.update(1 / 60);
  s.sources.dispose();
  release();
  expect(buildSource).toHaveBeenCalledTimes(1);
  expect(disposeGeometry).toHaveBeenCalledTimes(1);
  expect(s.root.children).toHaveLength(0);
  expect(s.prompts.size).toBe(0);
  for (const off of s.releases) expect(off).toHaveBeenCalledTimes(1);
  s.dispose();
});

it('does not let an old chunk release remove a replacement source with the same id', () => {
  const s = setup();
  const old = s.sources.add([s.source(1, 'shared')]);
  s.sources.add([s.source(2, 'shared')]);
  old();
  s.sources.update(1 / 60);
  expect(vi.mocked(buildSource).mock.calls[0]![0].x).toBe(2);
  expect(s.prompts.size).toBe(1);
  s.dispose();
});

it('keeps reeds in their wind material and excludes their shadow layer', async () => {
  const { NO_SHADOW_LAYER } = await import('@/engine/render/ink-material');
  const s = setup();
  const kind = PIGMENT_SOURCES.findIndex(k => k.key === 'reeds');
  s.sources.add([s.source(1, 'reed', kind)]);
  s.sources.update(1 / 60);
  const mesh = s.root.children[0] as Mesh;
  expect(mesh.layers.mask).toBe(1 << NO_SHADOW_LAYER);
  const material = mesh.material as ShaderMaterial;
  expect(material.defines).toHaveProperty('REEDS');
  expect(material.uniforms.uWindMap!.value).toBe(s.wind);
  s.dispose();
});
