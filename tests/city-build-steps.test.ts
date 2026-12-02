import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { buildCity, buildCitySteps, type ColliderSink, type CityTile } from '@/systems/city/build-city';
import { generateCity, townLayout } from '@/world/city/layout';
import { createWilderness } from '@/world/wilderness/generator';
import { CityScene } from '@/systems/city/city-scene';
import { npcBattles } from '@/systems/combat/npc-combat';
import { Homecomings } from '@/world/city/homecoming';
import { headless } from './support/headless';

function fingerprint(tiles: CityTile[], boxes: unknown[]): string {
  const hash = createHash('sha256');
  for (const tile of tiles) {
    hash.update(JSON.stringify(tile.paving));
    for (const builder of [tile.full, tile.far]) {
      const geometry = builder.build();
      for (const name of Object.keys(geometry.attributes).sort()) {
        const attr = geometry.getAttribute(name);
        hash.update(name);
        hash.update(Buffer.from(attr.array.buffer, attr.array.byteOffset, attr.array.byteLength));
      }
      const index = geometry.index?.array;
      if (index) hash.update(Buffer.from(index.buffer, index.byteOffset, index.byteLength));
      geometry.dispose();
    }
  }
  hash.update(JSON.stringify(boxes));
  return hash.digest('hex');
}

function recorder() {
  const boxes: unknown[] = [];
  const physics: ColliderSink = { addBox: (...box) => boxes.push(structuredClone(box)) };
  return { boxes, physics };
}

const fixtures = [
  [
    'seeded',
    () => generateCity('incremental-city', 42, 1),
    '8444043e2de48d52d5c0d0ed53956290543ce57e7c4f691fa56e5ca31470b66c',
  ],
  [
    'liuchuan',
    () => {
      const land = createWilderness(4242);
      const town = land.entrancesNear(388, 188, 0).find((e) => e.cityId === 'c2_1')!;
      return townLayout(town, land);
    },
    '96d9250e7fc457c3eb63b953758dac1c387a5fe67fbdab4a790b1fd81cd5b6d0',
  ],
] as const;

// Golden fingerprints captured from the original synchronous builder before splitting it.
it.each(fixtures)(
  'preserves all geometry attributes, paving and colliders for %s',
  (_name, layout, expected) => {
    const { boxes, physics } = recorder();
    expect(fingerprint(buildCity(layout(), physics), boxes)).toBe(expected);
  },
);

it('interleaves independent builds without changing either result', () => {
  const jobs = fixtures.map(([, layout, expected]) => {
    const record = recorder();
    return { ...record, expected, steps: buildCitySteps(layout(), record.physics), done: false, count: 0 };
  });
  while (jobs.some((job) => !job.done))
    for (const job of jobs) {
      if (job.done) continue;
      const next = job.steps.next();
      if (next.done) {
        job.done = true;
        expect(fingerprint(next.value, job.boxes)).toBe(job.expected);
      } else job.count++;
    }
  expect(jobs.every((job) => job.count > 20)).toBe(true);
});

it('cancels an unfinished build without generating its remaining houses or colliders', () => {
  const record = recorder();
  const steps = buildCitySteps(fixtures[1][1](), record.physics);
  for (let i = 0; i < 5; i++) expect(steps.next().done).toBe(false);
  const before = record.boxes.length;
  steps.return([]);
  expect(steps.next().done).toBe(true);
  expect(record.boxes).toHaveLength(before);
});

it.each([false, true])('disposes a streamed-out city without finishing it (started=%s)', (started) => {
  const h = headless(),
    land = createWilderness(4242);
  const town = land.entrancesNear(388, 188, 0).find((e) => e.cityId === 'c2_1')!;
  const layout = townLayout(town, land);
  Object.assign(h.ctx, { wilderness: land, cities: { takeBuilt: () => undefined, isPending: () => false } });
  const scene = new CityScene(h.ctx, town, layout, h.physics, new Homecomings(land, h.ctx.state));
  const finish = vi.spyOn(scene, 'finish').mockImplementation(() => {
    throw Error('unexpected finish');
  });
  expect(npcBattles(h.ctx).shelters.size).toBeGreaterThan(0);
  if (started) {
    for (let i = 0; i < 1000 && h.physics.boxCount === 0; i++) scene.build(0.001);
    expect(h.physics.boxCount).toBeGreaterThan(0);
  }
  expect(scene.ready).toBe(false);
  scene.dispose();
  expect(finish).not.toHaveBeenCalled();
  expect(h.physics.boxCount).toBe(0);
  expect(npcBattles(h.ctx).shelters.size).toBe(0);
});
