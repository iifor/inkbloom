import { afterEach, expect, it, vi } from 'vitest';
import type { CityJob, CityResult, OutingBatch } from '@/systems/city/city-worker';
import { planOuting } from '@/world/city/resident-routine';
import { villageActivities } from '@/world/city/resident-sites';
import { cityColliders } from '@/systems/city/city-colliders';

afterEach(() => vi.unstubAllGlobals());

it('publishes a usable early layout once, then transfers geometry and packed colliders without repeating it', async () => {
  let receive!: (event: MessageEvent<CityJob | OutingBatch>) => void;
  const messages: CityResult[] = [];
  const transferred: number[] = [];
  vi.stubGlobal('self', {
    addEventListener: (_: string, callback: typeof receive) => {
      receive = callback;
    },
    postMessage: (data: CityResult, transfer: ArrayBuffer[] = []) => {
      messages.push(structuredClone(data, { transfer }));
      transferred.push(transfer.length);
      for (const buffer of transfer) expect(buffer.byteLength).toBe(0);
    },
  });
  await import('@/systems/city/city-worker');
  const job: CityJob = {
    town: {
      cityId: 'worker-test',
      ox: 0,
      oz: 0,
      x: 64,
      z: 128,
      y: 0,
      size: 128,
      seed: 42,
      chunks: 1,
      gate: 'pz',
    },
    worldSeed: 4242,
    terrainVersion: 6,
    legacyTowns: [],
  };
  receive(new MessageEvent('message', { data: job }));
  expect(messages).toHaveLength(2);
  const early = messages[0]!,
    done = messages[1]!;
  expect(early.cityId).toBe('worker-test');
  expect(early.layout!.heights.length).toBeGreaterThan(0);
  expect(early.built).toBeUndefined();
  expect(transferred[0]).toBe(0);
  expect(done.cityId).toBe(early.cityId);
  expect(done).not.toHaveProperty('layout');
  expect(done.built!.tiles).toHaveLength(1);
  expect([...cityColliders(done.built!.boxes)].length).toBeGreaterThan(0);
  expect(done.built!.tiles[0]!.full.attributes.position!.array.length).toBeGreaterThan(0);
  expect(transferred[1]).toBeGreaterThan(1);

  const home = { ...early.layout!.spawn, seed: 10, angle: 0 };
  const requests = [{ home, job: 'guard' as const, shift: 34, duration: 360, activity: 'day' as const }];
  const batch = { cityId: early.cityId, batch: 1, requests };
  receive(new MessageEvent('message', { data: batch }));
  expect(messages[2]).toEqual({
    cityId: early.cityId, batch: 1,
    outings: [planOuting(villageActivities(early.layout!), home, 'guard', 34)],
  });
  receive(new MessageEvent('message', { data: { ...batch, batch: 2, cityId: 'evicted' } }));
  expect(messages[3]).toEqual({ cityId: 'evicted', batch: 2, outings: [] });
  receive(new MessageEvent('message', { data: { ...job, aerial: true } }));
  expect(messages).toHaveLength(5);
  const flight = messages[4]!;
  if (!('aerial' in flight)) throw Error('Expected a flight mesh');
  expect(flight).not.toHaveProperty('built');
  expect(flight).not.toHaveProperty('layout');
  expect(transferred[4]).toBeGreaterThan(1);
  expect(flight.aerial.attributes.position!.array.length).toBeGreaterThan(0);
  expect(flight.aerial.attributes.aSurface!.array.every((s) => s === -1)).toBe(true);
});
