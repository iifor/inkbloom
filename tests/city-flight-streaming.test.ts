import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { cityFlightClearance } from '@/world/city/flight-clearance';
import { generateCity, townLayout } from '@/world/city/layout';
import { createWilderness } from '@/world/wilderness/generator';
import { buildCity } from '@/systems/city/build-city';
import { SceneManager } from '@/systems/scenes/scene-manager';
import type { WildScene } from '@/systems/wilderness/wild-scene';
import type { CityScene } from '@/systems/city/city-scene';
import { headless } from './support/headless';

it.each([42, 1337, 8128])(
  'keeps the high-flight bound above generated geometry and colliders (seed %s)',
  (seed) => {
    const layout = generateCity('flight-town', seed, 1, 'pz', (x, z) => Math.sin(x / 20) * 6 + z / 15);
    const clearance = cityFlightClearance(layout);
    const tiles = buildCity(layout, {
      addBox: (_group, _min, max) => expect(max.y + 4).toBeLessThanOrEqual(clearance),
    });
    for (const tile of tiles)
      for (const builder of [tile.full, tile.far]) {
        const geometry = builder.build();
        geometry.computeBoundingBox();
        expect(geometry.boundingBox!.max.y + 4).toBeLessThanOrEqual(clearance);
        geometry.dispose();
      }
  },
);

it('allows the reported cold-town flight altitude without guessing a flat ground height', () => {
  // This town occupied the reported coordinates in the player's v6 world.
  const land = createWilderness(4242, [], 6);
  const entrance = land.townAt(-6000, -6000)!;
  const layout = townLayout(entrance, land);
  expect(cityFlightClearance(layout)).toBeLessThan(land.terrainHeightAt(-6000, -6000) + 55);
});

function fixture(y = 60, flying = true) {
  const h = headless();
  h.place(50, y, 50);
  Object.assign(h.ctx.player, { flying });
  const entrance = { cityId: 'flight-town', ox: 0, oz: 0, size: 100 };
  let ready = false,
    builds = 0;
  const town = {
    root: new THREE.Group(),
    entrance,
    layout: { id: entrance.cityId, name: 'Test town' },
    clearFlightAbove: 25,
    ref: { kind: 'city', id: entrance.cityId },
    get ready() {
      return ready;
    },
    finish: vi.fn(() => {
      ready = true;
    }),
    build: vi.fn(() => {
      if (++builds >= 3) ready = true;
    }),
    updateDetail: vi.fn(),
    updateResidents: vi.fn(),
    update: vi.fn(),
    updateOutside: vi.fn(),
    dispose: vi.fn(),
    activate: vi.fn(),
  };
  const wild = {
    root: new THREE.Group(),
    ref: { kind: 'wild' },
    physics: h.physics,
    update: vi.fn(),
    activate: vi.fn(),
  };
  Object.assign(h.ctx, {
    wilderness: { ...createWilderness(7), heightAt: () => 2, entrancesNear: () => [] },
    renderer: { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() },
  });
  const scenes = new SceneManager(h.ctx, wild as unknown as WildScene, () => {
    throw Error('Unexpected new town');
  });
  (scenes as unknown as { towns: Map<string, CityScene> }).towns.set(
    entrance.cityId,
    town as unknown as CityScene,
  );
  return { h, scenes, town, wild };
}

it('keeps high flight responsive while a cold town builds over multiple updates', () => {
  const { scenes, town, wild, h } = fixture();
  for (let i = 0; i < 3; i++) scenes.update(1 / 60);
  expect(town.finish).not.toHaveBeenCalled();
  expect(town.build).toHaveBeenCalledTimes(3);
  expect(scenes.active).toBe(wild);
  scenes.update(1 / 60);
  expect(scenes.currentCity).toBe(town);
  expect(h.count('scene:entered')).toBe(1);
  expect(town.activate).toHaveBeenCalledTimes(1);
});

it.each([
  [25, true],
  [5, true],
  [60, false],
])('preserves immediate solid scenery near ground or on foot (y=%s, flying=%s)', (y, flying) => {
  const { scenes, town } = fixture(y as number, flying as boolean);
  scenes.update(1 / 60);
  expect(town.finish).toHaveBeenCalledTimes(1);
  expect(town.ready).toBe(true);
  expect(scenes.currentCity).toBe(town);
});

it('finishes before a flying player descends into the scenery', () => {
  const { h, scenes, town } = fixture();
  scenes.update(1 / 60);
  expect(town.finish).not.toHaveBeenCalled();
  h.place(50, 24, 50);
  scenes.update(1 / 60);
  expect(town.finish).toHaveBeenCalledTimes(1);
  expect(scenes.currentCity).toBe(town);
});

it('discards a town left behind in flight without forcing its unfinished construction', () => {
  const { h, scenes, town, wild } = fixture();
  scenes.update(1 / 60);
  h.place(1000, 60, 50);
  scenes.update(1 / 60);
  expect(town.finish).not.toHaveBeenCalled();
  expect(town.dispose).toHaveBeenCalledTimes(1);
  expect(scenes.active).toBe(wild);
});
