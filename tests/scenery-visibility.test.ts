import { afterEach, expect, it, vi } from 'vitest';
import { BufferGeometry, Group, Mesh, MeshBasicMaterial, Texture, type ShaderMaterial } from 'three';
import { WildScenery } from '@/systems/wilderness/wild-scenery';
import { buildScenery } from '@/systems/wilderness/build-scenery';
import { deserializeWorld, serializeWorld } from '@/world/state';
import { SCENERY_TYPES } from '@/content/scenery';
import type { ScenerySite } from '@/world/wilderness/sources';
import { headless } from './support/headless';

vi.mock('@/systems/wilderness/build-scenery', () => ({ buildScenery: vi.fn(() => new BufferGeometry()) }));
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
  const scenery = new WildScenery(h.ctx, material, root, wind);
  const site = (x: number, id = String(x), kind = 0): ScenerySite => ({
    id, x, y: 0, z: 0, kind, color: 1,
  });
  const dispose = () => { scenery.dispose(); material.dispose(); wind.dispose(); };
  return { ...h, root, scenery, prompts, releases, site, wind, dispose };
}

it('skips distant plants and offers no gathering prompts', () => {
  const s = setup();
  s.scenery.add([s.site(500)]);
  expect(s.prompts.size).toBe(0);
  expect(buildScenery).not.toHaveBeenCalled();
  s.scenery.update(1 / 60);
  expect(buildScenery).not.toHaveBeenCalled();
  expect(s.root.children).toHaveLength(0);
  s.dispose();
});

it('builds the nearest eligible site first, at most one per update', () => {
  const s = setup();
  s.scenery.add([s.site(130), s.site(30), s.site(3)]);
  expect(buildScenery).not.toHaveBeenCalled();
  for (let i = 0; i < 3; i++) {
    s.scenery.update(1 / 60);
    expect(buildScenery).toHaveBeenCalledTimes(i + 1);
  }
  expect(vi.mocked(buildScenery).mock.calls.map(([site]) => site.x)).toEqual([3, 30, 130]);
  s.scenery.update(1);
  expect(buildScenery).toHaveBeenCalledTimes(3);
  s.dispose();
});

it('responds to fast movement and keeps completed meshes for return visits', () => {
  const s = setup();
  s.scenery.add([s.site(1), s.site(500)]);
  s.scenery.update(1 / 60);
  const first = s.root.children[0]!;
  s.place(500, 0, 0);
  s.scenery.update(1 / 60);
  expect(first.visible).toBe(false);
  expect(buildScenery).toHaveBeenCalledTimes(2);
  s.place(0, 0, 0);
  s.scenery.update(1 / 60);
  expect(first.visible).toBe(true);
  expect(buildScenery).toHaveBeenCalledTimes(2);
  s.dispose();
});

it('shows a nearby plant immediately even with a recent pickup in a legacy save', () => {
  const s = setup();
  const id = '0,0:0';
  const save = JSON.parse(serializeWorld(s.ctx.state));
  save.version = 20;
  save.harvested = { [id]: save.clock };
  Object.assign(s.ctx.state, deserializeWorld(JSON.stringify(save)));
  s.scenery.add([s.site(1, id)]);
  s.scenery.update(1 / 60);
  const mesh = s.root.children[0]!;
  expect(mesh.visible).toBe(true);
  expect(s.prompts.size).toBe(0);
  s.ctx.state.clock += 3600;
  s.scenery.update(1);
  expect(s.root.children[0]).toBe(mesh);
  expect(mesh.visible).toBe(true);
  expect(s.prompts.size).toBe(0);
  expect(buildScenery).toHaveBeenCalledTimes(1);
  s.dispose();
});

it('cancels unloaded work and releases each decorative mesh exactly once', () => {
  const s = setup();
  const release = s.scenery.add([s.site(1), s.site(2)]);
  s.scenery.update(1 / 60);
  const mesh = s.root.children[0] as Mesh, disposeGeometry = vi.spyOn(mesh.geometry, 'dispose');
  release();
  s.scenery.update(1 / 60);
  s.scenery.dispose();
  release();
  expect(buildScenery).toHaveBeenCalledTimes(1);
  expect(disposeGeometry).toHaveBeenCalledTimes(1);
  expect(s.root.children).toHaveLength(0);
  expect(s.prompts.size).toBe(0);
  expect(s.releases).toHaveLength(0);
  s.dispose();
});

it('does not let an old chunk release remove a replacement site with the same id', () => {
  const s = setup();
  const old = s.scenery.add([s.site(1, 'shared')]);
  s.scenery.add([s.site(2, 'shared')]);
  old();
  s.scenery.update(1 / 60);
  expect(vi.mocked(buildScenery).mock.calls[0]![0].x).toBe(2);
  expect(s.prompts.size).toBe(0);
  s.dispose();
});

it('keeps reeds in their wind material and excludes their shadow layer', async () => {
  const { NO_SHADOW_LAYER } = await import('@/engine/render/ink-material');
  const s = setup();
  const kind = SCENERY_TYPES.findIndex(k => k.key === 'reeds');
  s.scenery.add([s.site(1, 'reed', kind)]);
  s.scenery.update(1 / 60);
  const mesh = s.root.children[0] as Mesh;
  expect(mesh.layers.mask).toBe(1 << NO_SHADOW_LAYER);
  const material = mesh.material as ShaderMaterial;
  expect(material.defines).toHaveProperty('REEDS');
  expect(material.uniforms.uWindMap!.value).toBe(s.wind);
  s.dispose();
});
