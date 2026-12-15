import { afterEach, expect, it, vi } from 'vitest';
import { BoxGeometry, Mesh, Scene } from 'three';
import { geometryData } from '@/engine/render/geometry-builder';
import { CityRegistry } from '@/systems/city/city-registry';
import type { CityResult } from '@/systems/city/city-worker';
import { packCityColliders } from '@/systems/city/city-colliders';
import type { BuiltCity, GameContext } from '@/game/types';
import type { CityLayout } from '@/world/city/layout';
import type { Entrance } from '@/world/wilderness/generator';

afterEach(() => vi.unstubAllGlobals());

function setup() {
  let worker: TestWorker;
  class TestWorker extends EventTarget {
    postMessage = vi.fn();
    terminate = vi.fn();
    constructor() {
      super();
      worker = this;
    }
    result(data: CityResult) {
      this.dispatchEvent(new MessageEvent('message', { data }));
    }
  }
  vi.stubGlobal('Worker', TestWorker);
  const heightAt = vi.fn(() => {
    throw Error('Main-thread layout generation must not run');
  });
  const ctx = {
    wilderness: { seed: 42, terrainVersion: 6, legacyTowns: [], heightAt },
  } as unknown as GameContext;
  const registry = new CityRegistry(ctx);
  const town = { cityId: 'cold-town', ox: 0, oz: 0, size: 128, seed: 42, chunks: 1, gate: 'pz' } as Entrance;
  registry.prefetch(town);
  return { registry, worker: worker!, town, heightAt, ctx };
}

it('streams one flight mesh at a time, drops stale replies and releases roofs on descent', () => {
  const { registry, worker, town, heightAt, ctx } = setup();
  const scene = new Scene();
  const position = { x: 0, z: 0 };
  const entrancesNear = vi.fn(() => [town]);
  Object.assign(ctx, { player: { position }, renderer: { scene } });
  Object.assign(ctx.wilderness, { entrancesNear });
  registry.updateAerial(true);
  expect(worker.postMessage).toHaveBeenCalledOnce(); // The playable town takes priority.
  worker.result({ cityId: town.cityId, built: { tiles: [], boxes: packCityColliders([]) } });
  for (let frame = 0; frame < 30; frame++) registry.updateAerial(true);
  expect(entrancesNear).toHaveBeenCalledOnce();
  expect(worker.postMessage).toHaveBeenCalledTimes(2);
  expect(worker.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ aerial: true, town }));
  const response = { cityId: town.cityId, aerial: geometryData(new BoxGeometry()).data };
  position.x = 3000;
  registry.updateAerial(true);
  worker.result(response);
  expect(scene.children).toHaveLength(0);
  position.x = 0;
  registry.updateAerial(true);
  worker.result(response);
  expect(scene.children).toHaveLength(1);
  const release = vi.spyOn((scene.children[0] as Mesh).geometry, 'dispose');
  registry.updateAerial(false);
  expect(release).toHaveBeenCalledOnce();
  expect(scene.children).toHaveLength(0);
  expect(registry.ready(town.cityId)).toBe(true);
  expect(heightAt).not.toHaveBeenCalled();
  registry.dispose();
});

it('bounds route jobs and releases them on lost replies, worker errors and disposal', async () => {
  vi.useFakeTimers();
  const { worker, registry, town } = setup();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const id = town.cityId;
    const submit = () => registry.planOutings(id, []);
    expect(submit()).toBeUndefined(); // Meshes take priority.
    worker.result({ cityId: id, built: { tiles: [], boxes: packCityColliders([]) } });
    const lost = submit();
    expect(submit()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(lost).resolves.toEqual([]);
    const current = submit();
    worker.result({ cityId: id, batch: 1, outings: [] });
    expect(submit()).toBeUndefined(); // Late data cannot release the current job.
    worker.dispatchEvent(new Event('error'));
    await expect(current).resolves.toEqual([]);
    expect(submit()).toBeUndefined();
    const other = setup();
    other.worker.result({ cityId: id, built: { tiles: [], boxes: packCityColliders([]) } });
    const pending = other.registry.planOutings(id, []);
    other.registry.dispose();
    await expect(pending).resolves.toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    registry.dispose();
    warn.mockRestore();
    vi.useRealTimers();
  }
});

it('lets an arriving player use the layout while geometry is pending, without duplicating the worker job', () => {
  const { registry, worker, town, heightAt } = setup();
  const layout = { id: town.cityId, name: 'Early town' } as CityLayout;
  worker.result({ cityId: town.cityId, layout });
  expect(registry.layout(town)).toBe(layout);
  expect(registry.nameOf(town)).toBe('Early town');
  expect(registry.ready(town.cityId)).toBe(false);
  expect(registry.isPending(town.cityId)).toBe(true);
  expect(registry.takeBuilt(town.cityId)).toBeUndefined();
  for (let frame = 0; frame < 60; frame++) registry.prefetch(town);
  expect(worker.postMessage).toHaveBeenCalledTimes(1);
  expect(heightAt).not.toHaveBeenCalled();
  const built: BuiltCity = { tiles: [], boxes: [] };
  worker.result({ cityId: town.cityId, built: { tiles: built.tiles, boxes: packCityColliders([]) } });
  expect(registry.layout(town)).toBe(layout);
  expect(registry.ready(town.cityId)).toBe(true);
  expect(registry.isPending(town.cityId)).toBe(false);
  const received = registry.takeBuilt(town.cityId)!;
  expect(received.tiles).toBe(built.tiles);
  expect([...received.boxes]).toEqual([]);
  expect(registry.takeBuilt(town.cityId)).toBeUndefined();
  registry.dispose();
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it('retains a usable layout if the geometry worker fails after publishing it', () => {
  const { registry, worker, town, heightAt } = setup();
  const layout = { id: town.cityId, name: 'Early town' } as CityLayout;
  worker.result({ cityId: town.cityId, layout });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    worker.dispatchEvent(new Event('error'));
    expect(worker.terminate).toHaveBeenCalledOnce();
    registry.prefetch(town);
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    expect(registry.layout(town)).toBe(layout);
    expect(heightAt).not.toHaveBeenCalled();
    expect(registry.ready(town.cityId)).toBe(false);
    expect(registry.isPending(town.cityId)).toBe(false);
  } finally {
    warn.mockRestore();
    registry.dispose();
  }
});

it('keeps collision decoding out of the worker message callback and cache lookup', () => {
  const { registry, worker, town } = setup();
  worker.result({ cityId: town.cityId, layout: { id: town.cityId } as CityLayout });
  const packed = packCityColliders([
    { group: 'city', min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 }, yaw: 0, data: {} },
  ]);
  const read = vi.fn(() => packed.data);
  const boxes = {
    coordinates: packed.coordinates,
    groups: packed.groups,
    get data() {
      return read();
    },
  };
  worker.result({ cityId: town.cityId, built: { tiles: [], boxes } });
  expect(registry.ready(town.cityId)).toBe(true);
  const received = registry.takeBuilt(town.cityId)!;
  expect(read).not.toHaveBeenCalled();
  expect([...received.boxes]).toHaveLength(1);
  expect(read).toHaveBeenCalledOnce();
  registry.dispose();
});
