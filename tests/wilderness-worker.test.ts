import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { fromGeometryData, GeometryBuilder } from '@/engine/render/geometry-builder';
import { buildTerrainSteps } from '@/systems/wilderness/build-chunk';
import { buildFarmstead, placeFarmstead } from '@/systems/wilderness/build-farmstead';
import { DistantTerrain, landscapeGeometry } from '@/systems/wilderness/distant-terrain';
import {
  buildChunkPayload,
  buildLandscapePayload,
  type WildernessJob,
  type WildernessResult,
} from '@/systems/wilderness/wilderness-worker';
import { WildernessWorkerClient, type WorkerLike } from '@/systems/wilderness/wilderness-worker-client';
import { habitatAnimals, lifeInChunk } from '@/world/wilderness/ambient-life';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { countrysideSites } from '@/world/wilderness/countryside';
import { createWilderness } from '@/world/wilderness/generator';
import { landscapeTiles } from '@/world/wilderness/landscape';
import { pathsOf, type TrailResult } from '@/world/wilderness/paths';
import { StepCache } from '@/world/math/steps';

function makeMockWorker(w: ReturnType<typeof createWilderness>) {
  let onMessage: ((event: MessageEvent<WildernessResult>) => void) | null = null;
  let onError: ((event: ErrorEvent) => void) | null = null;
  const jobs: WildernessJob[] = [];
  let terminated = false;
  const worker: WorkerLike = {
    postMessage(job) {
      jobs.push(job);
    },
    addEventListener(type: 'message' | 'error', listener: any) {
      if (type === 'message') onMessage = listener;
      else onError = listener;
    },
    terminate() {
      terminated = true;
    },
  };
  return {
    worker,
    jobs,
    get terminated() {
      return terminated;
    },
    flushOne() {
      const job = jobs.shift();
      if (!job || !onMessage) return false;
      const out =
        job.kind === 'chunk'
          ? buildChunkPayload(w, job.cx, job.cz, job.peacefulVillageChance, job.peacefulOverrides).result
          : buildLandscapePayload(w, job.tile).result;
      onMessage({ data: out } as MessageEvent<WildernessResult>);
      return true;
    },
    fail(message = 'worker crash') {
      onError?.({ message } as ErrorEvent);
    },
  };
}

describe('wilderness-worker', () => {
  it('transfers the same farm mesh and replays every box, opening door and cleared patch in order', () => {
    const w = createWilderness(173);
    const { result, transfer } = buildChunkPayload(w, 3, -12, 0, []);
    const payload = structuredClone(result, { transfer });
    const { chunk, farmPlacements } = payload;
    expect(chunk.farmstead).toBeTruthy();
    expect(farmPlacements?.some(p => p.kind === 'door')).toBe(true);
    const expected: unknown[] = [], actual: unknown[] = [];
    const effects = (log: unknown[]) => [
      (min: unknown, max: unknown, data?: unknown) => log.push(['box', min, max, data]),
      (...args: unknown[]) => log.push(['door', ...args]),
      (...args: unknown[]) => log.push(['clearing', ...args]),
    ] as const;
    const builder = new GeometryBuilder();
    const steps = buildTerrainSteps(chunk, w, builder);
    while (!steps.next().done);
    buildFarmstead(builder, w, chunk.farmstead!, ...effects(expected));
    placeFarmstead(farmPlacements!, ...effects(actual));
    expect(actual).toEqual(expected);
    const reference = builder.build({ x: chunk.x0, z: chunk.z0 });
    const received = fromGeometryData(payload.terrain);
    expect(Object.keys(received.attributes)).toEqual(Object.keys(reference.attributes));
    for (const key of Object.keys(reference.attributes))
      expect(Buffer.from(received.getAttribute(key).array.buffer).equals(
        Buffer.from(reference.getAttribute(key).array.buffer),
      )).toBe(true);
    expect(received.index?.array).toEqual(reference.index?.array);
    received.dispose();
    reference.dispose();
  });

  it('produces bit-identical chunk data, terrain geometry, fauna and sites to main thread', () => {
    const wMain = createWilderness(4242);
    const wWorker = createWilderness(4242);
    const chunkMain = generateWildChunk(wMain, 1, 0);
    const g = new GeometryBuilder();
    const steps = buildTerrainSteps(chunkMain, wMain, g);
    while (!steps.next().done);
    const geoMain = g.build({ x: chunkMain.x0, z: chunkMain.z0 });
    const faunaMain = habitatAnimals(wMain, chunkMain);
    const sitesMain = countrysideSites(wMain, chunkMain);

    const { result, transfer } = buildChunkPayload(wWorker, 1, 0, 0, []);
    const geoWorker = fromGeometryData(result.terrain);

    expect(result.chunk).toEqual(chunkMain);
    expect(result.fauna).toEqual(faunaMain);
    expect(result.outings).toEqual(lifeInChunk(wMain, 1, 0));
    expect(result.routes.length).toBeGreaterThan(0);
    const network = pathsOf(createWilderness(4242));
    network.supplyTrails(structuredClone(result.routes));
    const repeated: TrailResult[] = [];
    const span = chunkMain.n * chunkMain.cell;
    const roads = network.recordTrails(repeated, () =>
      network.trailsNear(chunkMain.x0, chunkMain.z0, chunkMain.x0 + span, chunkMain.z0 + span),
    );
    expect(roads).toEqual(chunkMain.trails);
    expect(repeated).toEqual([]);
    expect(result.sites).toEqual(sitesMain);
    expect(transfer).toContain(result.chunk.heights.buffer);
    expect(transfer).toContain(result.chunk.biomes.buffer);
    for (const name of Object.keys(geoMain.attributes)) {
      expect(geoWorker.getAttribute(name).array).toEqual(geoMain.getAttribute(name).array);
    }
    expect(geoWorker.index?.array).toEqual(geoMain.index?.array);
    geoMain.dispose();
    geoWorker.dispose();
  });

  it('accepts a completed worker result without resuming an unfinished local route', () => {
    const cache = new StepCache<string, number | null>();
    let closed = false;
    const reader = cache.prepare('road', function* () {
      try {
        yield;
        throw Error('local route should not continue');
      } finally {
        closed = true;
      }
    });
    expect(reader.next().done).toBe(false);
    cache.supply('road', null);
    expect(reader.next()).toEqual({ done: true, value: null });
    expect(closed).toBe(true);
  });

  it('produces bit-identical distant landscape tiles to main thread', () => {
    const wMain = createWilderness(4242);
    const wWorker = createWilderness(4242);
    const tile = landscapeTiles(64, 64)[0]!;
    const steps = landscapeGeometry(wMain, tile);
    let next = steps.next();
    while (!next.done) next = steps.next();
    const geoMain = next.value;

    const { result, transfer } = buildLandscapePayload(wWorker, tile);
    const geoWorker = fromGeometryData(result.geometry);

    expect(transfer.length).toBeGreaterThanOrEqual(4);
    for (const name of Object.keys(geoMain.attributes)) {
      expect(geoWorker.getAttribute(name).array).toEqual(geoMain.getAttribute(name).array);
    }
    expect(geoWorker.index?.array).toEqual(geoMain.index?.array);
    geoMain.dispose();
    geoWorker.dispose();
  });

  it('streams landscape tiles through WildernessWorkerClient and falls back cleanly on error', () => {
    const w = createWilderness(4242);
    const mock = makeMockWorker(createWilderness(4242));
    const client = new WildernessWorkerClient(w, () => mock.worker);
    expect(client.available).toBe(true);

    // Enqueue chunks, check deduplication and pruning.
    expect(client.requestChunk(0, 0, 0, [])).toBe(true);
    expect(client.requestChunk(0, 0, 0, [])).toBe(true);
    expect(mock.jobs.length).toBe(1);
    expect(mock.flushOne()).toBe(true);
    expect(client.hasChunk('0,0')).toBe(true);
    client.pruneChunks((cx, cz) => cx === 99 && cz === 99);
    expect(client.hasChunk('0,0')).toBe(false);

    // Drive DistantTerrain with the worker until a tile arrives.
    const root = new THREE.Group();
    const distant = new DistantTerrain(w, root, client);
    const detailed = new Map<string, unknown>();
    distant.update({ x: 64, y: 20, z: 64 }, detailed, 4);
    expect(mock.jobs.length).toBeGreaterThan(0);
    while (mock.flushOne());
    distant.update({ x: 64, y: 20, z: 64 }, detailed, 4);
    expect(distant.startupProgress.done).toBeGreaterThan(0);

    // On worker error, client marks itself unavailable so callers fall back to main thread.
    mock.fail('boom');
    expect(client.available).toBe(false);
    expect(mock.terminated).toBe(true);
    distant.dispose();
    client.dispose();
  });
});
