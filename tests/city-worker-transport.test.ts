import { afterEach, expect, it, vi } from 'vitest';
import type { CityJob, CityResult } from '@/systems/city/city-worker';
import { cityColliders } from '@/systems/city/city-colliders';

afterEach(() => vi.unstubAllGlobals());

it('publishes a usable early layout once, then transfers geometry and packed colliders without repeating it', async () => {
  let receive!: (event: MessageEvent<CityJob>) => void;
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
  receive(
    new MessageEvent('message', {
      data: {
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
      },
    }),
  );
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
});
