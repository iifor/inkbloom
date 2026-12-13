import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { cityApproachClearance } from '@/world/city/approach-clearance';
import { generateCity, groundAt, placeCity } from '@/world/city/layout';
import { createWilderness, type Entrance } from '@/world/wilderness/generator';
import { buildCity } from '@/systems/city/build-city';
import { SceneManager } from '@/systems/scenes/scene-manager';
import type { CityScene } from '@/systems/city/city-scene';
import type { WildScene } from '@/systems/wilderness/wild-scene';
import { headless } from './support/headless';

it('bounds every generated vertex and rotated collider above uneven village ground', () => {
  for (const [seed, chunks] of [
    [42, 1],
    [1337, 3],
  ]) {
    const layout = placeCity(
      generateCity('approach-town', seed!, chunks!, 'pz', (x, z) => 12 + Math.sin(x / 20) * 6 + z / 15),
      { x: -6000.25, z: 2300.75 },
    );
    const cached = new Map<string, number>();
    let points = 0,
      margin = Infinity;
    const check = (x: number, y: number, z: number) => {
      const key = `${Math.floor((x - layout.ox) / 4)},${Math.floor((z - layout.oz) / 4)}`;
      let bound = cached.get(key);
      if (bound === undefined) {
        bound = cityApproachClearance(layout, (a, b) => groundAt(layout, a, b), x, z);
        cached.set(key, bound);
      }
      points++;
      margin = Math.min(margin, bound - y);
    };
    const tiles = buildCity(layout, {
      addBox: (_group, min, max, _data, yaw = 0) => {
        const cx = (min.x + max.x) / 2,
          cz = (min.z + max.z) / 2;
        for (const x of [min.x, max.x])
          for (const z of [min.z, max.z])
            check(
              cx + (x - cx) * Math.cos(yaw) + (z - cz) * Math.sin(yaw),
              max.y,
              cz - (x - cx) * Math.sin(yaw) + (z - cz) * Math.cos(yaw),
            );
      },
    });
    for (const tile of tiles)
      for (const builder of [tile.full, tile.far]) {
        const geometry = builder.build(),
          position = geometry.getAttribute('position');
        for (let i = 0; i < position.count; i++) check(position.getX(i), position.getY(i), position.getZ(i));
        geometry.dispose();
      }
    expect(points).toBeGreaterThan(10000);
    expect(margin).toBeGreaterThanOrEqual(4);
  }
});

it('uses a fixed-size survey, accounts for nearby hills, and allows the reported high flight', () => {
  for (const size of [128, 640]) {
    const height = vi.fn((x: number) => (x >= 60 ? 60 : 0));
    expect(cityApproachClearance({ ox: 0, oz: 0, size }, height, 50, 50)).toBe(92);
    expect(height).toHaveBeenCalledTimes(324);
  }
  const land = createWilderness(4242, [], 6),
    town = land.townAt(-6000, -6000)!;
  expect(cityApproachClearance(town, land.heightAt, -6000, -6000)).toBeLessThan(
    land.terrainHeightAt(-6000, -6000) + 55,
  );
});

function fixture() {
  const h = headless();
  h.place(50, 100, 50);
  Object.assign(h.ctx.player, { flying: true });
  const entrance: Entrance = {
    cityId: 'cold-town',
    ox: 0,
    oz: 0,
    size: 128,
    seed: 42,
    chunks: 1,
    gate: 'pz',
    x: 64,
    z: 64,
    y: 0,
  };
  const layout = { id: entrance.cityId, name: 'Cold town' };
  const worker = { pending: true, early: false };
  // 85 m AGL at the start, below the 90 m cutoff that skips town streaming entirely.
  const heightAt = vi.fn((x: number) => (x >= 60 ? 60 : 15));
  const cities = {
    prefetch: vi.fn(),
    ready: () => false,
    isPending: () => worker.pending,
    byId: () => (worker.early ? layout : undefined),
    layout: vi.fn(() => layout),
  };
  let ready = false;
  const town = {
    entrance,
    layout,
    root: new THREE.Group(),
    clearFlightAbove: 92,
    ref: { kind: 'city', id: entrance.cityId },
    get ready() {
      return ready;
    },
    finish: vi.fn(() => {
      ready = true;
    }),
    build: vi.fn(),
    updateDetail: vi.fn(),
    updateResidents: vi.fn(),
    update: vi.fn(),
    updateOutside: vi.fn(),
    dispose: vi.fn(),
    activate: vi.fn(),
    spawn: () => ({ pos: new THREE.Vector3(50, 0, 50), yaw: 0 }),
  };
  const wild = {
    root: new THREE.Group(),
    ref: { kind: 'wild' },
    physics: h.physics,
    update: vi.fn(),
    activate: vi.fn(),
    ensureAt: vi.fn(),
    dispose: vi.fn(),
  };
  Object.assign(h.ctx, {
    cities,
    wilderness: { ...createWilderness(7), heightAt, entrancesNear: () => [entrance], townAt: () => entrance },
    renderer: { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() },
  });
  const makeCity = vi.fn(() => town as unknown as CityScene);
  const scenes = new SceneManager(h.ctx, wild as unknown as WildScene, makeCity);
  return { h, scenes, cities, makeCity, heightAt, worker, town, entrance, wild };
}

it('waits at safe altitude, reuses the survey within a cell, then uses the early worker layout', () => {
  const { h, scenes, cities, makeCity, heightAt, worker, town, wild } = fixture();
  for (let i = 0; i < 5; i++) scenes.update(1 / 60);
  expect(makeCity).not.toHaveBeenCalled();
  expect(cities.layout).not.toHaveBeenCalled();
  // Count grid samples separately from the player's off-grid height checks.
  const surveySamples = () => heightAt.mock.calls.filter(([x]) => x % 4 === 0).length;
  expect(surveySamples()).toBe(324);
  expect(scenes.active).toBe(wild);
  h.place(55, 100, 50);
  scenes.update(1 / 60);
  expect(surveySamples()).toBe(648);
  worker.early = true;
  scenes.update(1 / 60);
  expect(makeCity).toHaveBeenCalledOnce();
  expect(town.build).toHaveBeenCalledOnce();
  expect(town.finish).not.toHaveBeenCalled();
  scenes.dispose();
});

it.each(['low-flight', 'walk', 'worker-failed'] as const)('keeps immediate solid scenery for %s', (mode) => {
  const { h, scenes, town, worker, makeCity } = fixture();
  if (mode === 'low-flight') h.place(50, 60, 50);
  if (mode === 'walk') h.ctx.player.flying = false;
  if (mode === 'worker-failed') {
    worker.pending = false;
    h.place(50, 60, 50);
  }
  scenes.update(1 / 60);
  expect(makeCity).toHaveBeenCalledOnce();
  expect(town.finish).toHaveBeenCalledOnce();
  expect(scenes.currentCity).toBe(town);
  scenes.dispose();
});

it('stops waiting before descent reaches the nearby scenery', () => {
  const { h, scenes, town, makeCity } = fixture();
  scenes.update(1 / 60);
  expect(makeCity).not.toHaveBeenCalled();
  h.place(50, 92, 50);
  scenes.update(1 / 60);
  expect(town.finish).toHaveBeenCalledOnce();
  scenes.dispose();
});

it('does not delay explicit entry even when a worker is still pending', () => {
  const { scenes, town, entrance } = fixture();
  scenes.enterCity(entrance);
  expect(town.finish).toHaveBeenCalled();
  expect(scenes.currentCity).toBe(town);
  scenes.dispose();
});
