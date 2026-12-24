import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { buildCity, buildCitySteps, type ColliderSink, type CityTile } from '@/systems/city/build-city';
import { generateCity, townLayout } from '@/world/city/layout';
import { createWilderness } from '@/world/wilderness/generator';
import { CityScene } from '@/systems/city/city-scene';
import { CityDistrict, updateDistricts } from '@/systems/city/city-district';
import { npcBattles } from '@/systems/combat/npc-combat';
import { Homecomings } from '@/world/city/homecoming';
import { headless } from './support/headless';
import { Lamps } from '@/engine/render/lamps';

type RecordedBox = Parameters<ColliderSink['addBox']>;

function fingerprint(tiles: CityTile[], boxes: RecordedBox[]): string {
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
  const boxes: RecordedBox[] = [];
  const physics: ColliderSink = { addBox: (...box) => boxes.push(structuredClone(box)) };
  return { boxes, physics };
}

// Keep an independent baseline of the original collision and paving data
// when updating the visual geometry in the full fingerprint.
const fixtures = [
  [
    'seeded',
    () => generateCity('incremental-city', 42, 1),
    '8f5624da00d3371389bce25691cea1f48ff92eccc74dfb93f5ce35873662c0b6',
    '99f442851fff0bde9513bb6fd04b64e88ba022426b5a48b59047f42b256b00f1',
  ],
  [
    'liuchuan',
    () => {
      const land = createWilderness(4242);
      const town = land.entrancesNear(388, 188, 0).find((e) => e.cityId === 'c2_1')!;
      return townLayout(town, land);
    },
    '88cf30362e0ccad8d074e4aae75c401084b02849e82d8a97115c48ab17b43ee8',
    'e668983a1d69d94a490481c53ce5d041e5d8f2b53d97e71a0786bde97e076ebb',
  ],
] as const;

it.each(fixtures)(
  'preserves all geometry attributes, paving and colliders for %s',
  (_name, layout, expected, physical) => {
    const { boxes, physics } = recorder();
    const tiles = buildCity(layout(), physics);
    expect(boxes.every(([, , , data = {}]) => !('faces' in data) && !('decals' in data))).toBe(true);
    expect(boxes.every(([, min, max]) => min.x < max.x && min.y < max.y && min.z < max.z)).toBe(true);
    expect(boxes.some(([, , , , yaw = 0]) => Math.abs(Math.sin(2 * yaw)) > 0.05)).toBe(true);
    expect(boxes.some(([, , , data]) => data?.tag === 'walk-surface')).toBe(true);
    expect(boxes.some(([, , , data]) => data?.noAutoStep)).toBe(true);
    const ground = JSON.stringify([boxes, tiles.map((t) => t.paving)]);
    expect(createHash('sha256').update(ground).digest('hex')).toBe(physical);
    expect(fingerprint(tiles, boxes)).toBe(expected);
  },
);

it.each(fixtures)('streams %s with identical colliders and paving', (_name, layout) => {
  const city = layout();
  const original = recorder();
  const streamed = recorder();
  const all = buildCity(city, original.physics);
  const bases = buildCity(city, streamed.physics, true);
  expect(streamed.boxes).toEqual(original.boxes);
  expect(bases.map((b) => b.paving)).toEqual(all.map((b) => b.paving));
  expect(bases[0]!.full.build().getAttribute('position').count)
    .toBeLessThan(all[0]!.full.build().getAttribute('position').count);
});

it('keeps Liuchuan chimneys at the same height when approaching houses', () => {
  const city = fixtures[1][1]();
  const house = city.buildings[0]!;
  // A raised district center must not sink the detailed meshes below their colliders.
  const center = new THREE.Vector3(house.x, 8, house.z);
  const origin = { x: center.x, z: center.z };
  const lamps = new Lamps();
  const material = new THREE.MeshBasicMaterial();
  const district = new CityDistrict(city, city.buildings, center, material, new THREE.BufferGeometry(),
    new THREE.BufferGeometry(), (g) => lamps.add(g, undefined, origin));
  district.build(Infinity);
  const nearby = lamps.chimneysNear(center, 10, 12);
  expect(nearby.length).toBeGreaterThan(0);
  district.dispose();
  for (const tile of buildCity(city, recorder().physics, true)) {
    const geometry = tile.far.build(origin);
    lamps.add(geometry, undefined, origin);
    geometry.dispose();
  }
  expect(nearby).toEqual(lamps.chimneysNear(center, 10, 12));
  material.dispose();
});

it('keeps a shell while building, retains nearby detail and releases distant houses and lamp registrations', () => {
  const city = fixtures[0][1]();
  const center = new THREE.Vector3();
  const shell = new THREE.BufferGeometry();
  const material = new THREE.MeshBasicMaterial();
  const lit = new Set<THREE.BufferGeometry>();
  const district = new CityDistrict(city, city.buildings, center, material, new THREE.BufferGeometry(), shell, (g) => {
    lit.add(g);
    return () => lit.delete(g);
  });
  const select = (x: number) => updateDistricts([district], new THREE.Vector3(x, 0, 0), 1);
  const [near, far, shadowProxy] = district.root.children;
  expect(select(250)).toBe(true);
  expect(shadowProxy!.visible).toBe(false);
  expect(select(0)).toBe(false);
  expect(far!.visible).toBe(true);
  for (let i = 0; i < 200 && !select(0); i++) { /* finish in slices */ }
  expect(near!.visible).toBe(true);
  expect(far!.visible).toBe(false);
  expect(shadowProxy!.visible).toBe(true);
  const house = near!.children[1] as THREE.Mesh;
  expect(house.layers.mask).not.toBe(1);
  expect(shadowProxy!.layers.mask).not.toBe(1);
  const disposed = vi.spyOn(house.geometry, 'dispose');
  expect([...lit]).toEqual(near!.children.slice(1).map((mesh) => (mesh as THREE.Mesh).geometry));
  select(145);
  expect(far!.visible).toBe(true);
  expect(shadowProxy!.visible).toBe(false);
  expect(disposed).not.toHaveBeenCalled();
  select(180);
  expect(disposed).toHaveBeenCalledOnce();
  expect(near!.children).toHaveLength(1);
  expect([...lit]).toEqual([shell]);
  district.dispose();
  expect(lit.size).toBe(0);
});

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
