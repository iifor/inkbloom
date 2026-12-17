import { afterEach, expect, it, vi } from 'vitest';
import { WildScene } from '@/systems/wilderness/wild-scene';
import { SceneManager } from '@/systems/scenes/scene-manager';
import { Vector3 } from 'three';
import { TUNING } from '@/content/tuning';
import { chunkKey } from '@/world/wilderness/chunk';

afterEach(() => vi.restoreAllMocks());

it('prepares the leading flight edge only in an idle worker and commits it after crossing', () => {
  vi.spyOn(performance, 'now').mockReturnValue(0);
  const size = TUNING.world.chunkSize, radius = TUNING.world.loadRadius;
  const loaded = new Map();
  for (let x = -radius; x <= radius; x++)
    for (let z = -radius; z <= radius; z++) loaded.set(chunkKey(x, z), { cx: x, cz: z });
  const key = chunkKey(0, radius + 1);
  const ready = new Set<string>();
  const worker = {
    available: true, inFlightChunks: 0, inFlightLandscape: 1, pruneChunks: vi.fn(),
    hasChunk: (k: string) => ready.has(k),
    requestChunk: vi.fn(() => true),
    takeChunk: vi.fn((k: string) => ready.delete(k) ? { key: k } : undefined),
  };
  const commitPrebuiltSteps = vi.fn(function* () { loaded.set(key, { cx: 0, cz: radius + 1 }); });
  const scene: WildScene = Object.assign(Object.create(WildScene.prototype), {
    ctx: { player: { flying: true }, state: { cities: new Map(), peacefulVillageChance: 0.4 } },
    worker, loaded, commitPrebuiltSteps, landscape: { update: vi.fn() }, updateGrass: vi.fn(),
  });
  const fly = (z: number, dz: number) => scene['stream'](new Vector3(size / 2, 30, z), true, Math.abs(dz), 0, dz, 1/60);
  fly(size - 12, 0.5);
  expect(worker.requestChunk).not.toHaveBeenCalled();
  worker.inFlightLandscape = 0;
  fly(size - 12, 0.5);
  expect(worker.requestChunk).toHaveBeenCalledExactlyOnceWith(0, radius + 1, 0.4, []);
  ready.add(key);
  fly(size - 11, -0.5);
  expect(worker.takeChunk).not.toHaveBeenCalled();
  expect(loaded.has(key)).toBe(false);
  fly(size + 0.1, 0.5);
  expect(commitPrebuiltSteps).toHaveBeenCalledExactlyOnceWith({ key });
  expect(loaded.has(key)).toBe(true);
});

it('builds and streams town details once per frame without skipping simulation or losing fade time', () => {
  const town = { ready: false, build: vi.fn(), updateDetail: vi.fn(), updateResidents: vi.fn(), update: vi.fn() };
  const wild = { setFrameMode: vi.fn(), update: vi.fn() };
  const manager: SceneManager = Object.assign(Object.create(SceneManager.prototype), {
    ctx: { renderer: { camera: {} }, player: { position: { x: 0, z: 0 } } },
    wild, city: town, towns: new Map([['v', town]]), detailElapsed: 0, crossing: 0,
    updateTravel: vi.fn(), stream: vi.fn(), follow: vi.fn(),
  });
  for (const first of [true, false, false, true]) {
    manager.setFrameMode(first, false);
    manager.update(1 / 60);
  }
  expect(wild.setFrameMode).toHaveBeenNthCalledWith(2, false, false);
  expect(town.build).toHaveBeenCalledTimes(2);
  expect(town.updateDetail.mock.calls.map(call => call[1])).toEqual([1 / 60, 3 / 60]);
  expect(town.updateResidents).toHaveBeenCalledTimes(4);
  expect(town.update).toHaveBeenCalledTimes(4);
});

it('rotates the remaining budget, keeps nearby terrain active and simulates every step', () => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const simulate = vi.fn();
  const grass = vi.fn(() => { now += 5; });
  const landscape = vi.fn(() => { now += 5; });
  const pruneChunks = vi.fn();
  const decor = { update: vi.fn(), playerWake: vi.fn() };
  const litter = { update: vi.fn() };
  // Exercise the actual scene update without a WebGL context or worker.
  const scene: WildScene = Object.assign(Object.create(WildScene.prototype), {
    ctx: {
      player: { position: { x: 0, z: 0 } }, state: { clock: 1 },
      renderer: { atmosphere: { year: 0.375 } },
    },
    litter,
    worker: { available: true, pruneChunks },
    loaded: { has: () => true, [Symbol.iterator]: function* () {} },
    landscape: { update: landscape }, landscapeFirst: false, updateGrass: grass,
    trees: decor, weed: decor, lakeFlora: decor, riverDrift: decor, riverSpray: decor,
    updateRivers: vi.fn(), simulate,
  });
  for (const [first, hidden] of [[true, false], [false, false], [true, false], [true, true]] as const) {
    scene.setFrameMode(first, hidden);
    scene.update(1 / 60);
  }
  expect(simulate).toHaveBeenCalledTimes(4);
  expect(pruneChunks).toHaveBeenCalledTimes(3);
  expect(grass).toHaveBeenCalledOnce();
  expect(landscape).toHaveBeenCalledOnce();
  expect(litter.update).toHaveBeenCalledTimes(2);
  expect(decor.playerWake).toHaveBeenCalledTimes(3);
});
