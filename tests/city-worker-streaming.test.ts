import { expect, it, vi } from 'vitest';
import type { BuiltCity } from '@/game/types';
import { CityScene } from '@/systems/city/city-scene';
import { cityGroup } from '@/systems/city/build-city';
import { cityColliders, packCityColliders } from '@/systems/city/city-colliders';
import { Homecomings } from '@/world/city/homecoming';
import { townLayout } from '@/world/city/layout';
import { createWilderness } from '@/world/wilderness/generator';
import { headless } from './support/headless';

function fixture() {
  const h = headless(),
    land = createWilderness(4242);
  const entrance = land.entrancesNear(388, 188, 0).find((e) => e.cityId === 'c2_1')!;
  const layout = townLayout(entrance, land);
  const worker = { pending: true, built: undefined as BuiltCity | undefined };
  const takeBuilt = vi.fn(() => worker.built);
  Object.assign(h.ctx, { wilderness: land, cities: { takeBuilt, isPending: () => worker.pending } });
  const scene = new CityScene(h.ctx, entrance, layout, h.physics, new Homecomings(land, h.ctx.state));
  return { h, scene, worker, takeBuilt };
}

it('waits without generating local colliders, then consumes the worker result once', () => {
  const { h, scene, worker, takeBuilt } = fixture();
  try {
    for (let frame = 0; frame < 120; frame++) expect(scene.build(2)).toBe(false);
    expect(takeBuilt).not.toHaveBeenCalled();
    expect(h.physics.boxCount).toBe(0);
    worker.pending = false;
    worker.built = {
      tiles: [],
      boxes: [
        {
          group: cityGroup(scene.layout.id),
          min: { x: 1, y: 0, z: 1 },
          max: { x: 2, y: 2, z: 2 },
          data: {},
          yaw: 0,
        },
      ],
    };
    let clock = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock++);
    try {
      scene.build(2);
    } finally {
      now.mockRestore();
    }
    expect(takeBuilt).toHaveBeenCalledTimes(1);
    expect(h.physics.boxCount).toBe(1);
  } finally {
    scene.dispose();
    expect(h.physics.boxCount).toBe(0);
  }
});

it('falls back to incremental local geometry when the worker is no longer pending', () => {
  const { h, scene, worker, takeBuilt } = fixture();
  try {
    scene.build(2);
    worker.pending = false;
    for (let i = 0; i < 1000 && h.physics.boxCount === 0; i++) scene.build(0.001);
    expect(takeBuilt).toHaveBeenCalledTimes(1);
    expect(h.physics.boxCount).toBeGreaterThan(0);
    expect(scene.ready).toBe(false);
  } finally {
    scene.dispose();
  }
});

it('lets immediate entry finish all remaining steps even while the worker is pending', () => {
  const { scene } = fixture();
  let completed = 0;
  // Exercise the entry scheduler without constructing unrelated gameplay/render systems.
  (scene as unknown as { building: Generator<void, void> }).building = (function* () {
    for (let i = 0; i < 4; i++) {
      completed++;
      yield;
    }
  })();
  try {
    expect(scene.build(2)).toBe(false);
    expect(completed).toBe(0);
    scene.finish();
    expect(completed).toBe(4);
    expect(scene.ready).toBe(true);
    expect(scene.build(2)).toBe(true);
  } finally {
    scene.dispose();
  }
});

it('can dispose a waiting town without consuming or completing its worker job', () => {
  const { h, scene, takeBuilt } = fixture();
  scene.build(2);
  scene.dispose();
  expect(takeBuilt).not.toHaveBeenCalled();
  expect(h.physics.boxCount).toBe(0);
});

it('decodes packed colliders only in budgeted batches and drops the remainder on unload', () => {
  const { h, scene, worker } = fixture();
  const packed = packCityColliders(
    Array.from({ length: 257 }, (_, i) => ({
      group: cityGroup(scene.layout.id),
      min: { x: i, y: 0, z: 0 },
      max: { x: i + 1, y: 1, z: 1 },
      yaw: 0,
      data: {},
    })),
  );
  let reads = 0;
  const data = new Proxy(packed.data, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  worker.pending = false;
  worker.built = { tiles: [], boxes: cityColliders({ ...packed, data }) };
  let clock = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => clock++);
  try {
    scene.build(2);
    expect(reads).toBe(128);
    expect(h.physics.boxCount).toBe(128);
  } finally {
    now.mockRestore();
    scene.dispose();
  }
  expect(reads).toBe(128);
  expect(h.physics.boxCount).toBe(0);
});
