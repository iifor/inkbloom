import { describe, expect, it } from 'vitest';
import { BIOMES } from '@/content/biomes';
import { SCENERY_TYPES } from '@/content/scenery';
import { TUNING } from '@/content/tuning';
import { ROAD_NONE, generateCity } from '@/world/city/layout';
import { createWilderness } from '@/world/wilderness/generator';
import { sourcesInChunk } from '@/world/wilderness/sources';
import { generateWildChunk } from '@/world/wilderness/chunk';

const SEED = 20261102;

describe('wilderness scenery', () => {
  it('preserves site IDs, type order and positions across worlds with the same seed', () => {
    expect(SCENERY_TYPES.map((type) => type.key)).toEqual([
      'flowers', 'berries', 'ore', 'reeds', 'shells', 'ochre', 'snowlotus', 'coral',
    ]);
    const w = createWilderness(SEED);
    const again = createWilderness(SEED);
    const ids = new Set<string>();
    for (let cx = -4; cx <= 4; cx++) {
      for (let cz = -4; cz <= 4; cz++) {
        const sites = sourcesInChunk(w, cx, cz);
        expect(sourcesInChunk(again, cx, cz)).toEqual(sites);
        for (const site of sites) {
          expect(site.id).toBe(`${cx},${cz}:${site.kind}`);
          expect(ids.has(site.id)).toBe(false);
          ids.add(site.id);
        }
      }
    }
    expect(ids.size).toBeGreaterThan(20);
  });

  it('places sites inside their chunks on matching biomes away from spawn', () => {
    const w = createWilderness(SEED);
    const size = TUNING.world.chunkSize;
    for (let cx = -3; cx <= 3; cx++)
      for (let cz = -3; cz <= 3; cz++)
        for (const s of sourcesInChunk(w, cx, cz)) {
          expect(Math.floor(s.x / size)).toBe(cx);
          expect(Math.floor(s.z / size)).toBe(cz);
          const def = SCENERY_TYPES[s.kind]!;
          expect(def.biomes as readonly string[]).toContain(BIOMES[w.biomeAt(s.x, s.z)]!.key);
          expect(def.colors as readonly number[]).toContain(s.color);
          expect(Math.hypot(s.x, s.z)).toBeGreaterThanOrEqual(12);
        }
  });

  it('keeps trees away from scenery sites', () => {
    const w = createWilderness(SEED);
    for (let cx = -2; cx <= 2; cx++) {
      const c = generateWildChunk(w, cx, 1);
      for (const s of c.sources)
        expect(c.trees.every((t) => Math.hypot(t.x - s.x, t.z - s.z) >= 4)).toBe(true);
    }
  });
});

describe('city scenery', () => {
  it.each([1, 2, 3, 99, 12345])('keeps guard posts on roads without collection sites (seed %i)', (seed) => {
    const city = generateCity('x', seed);
    const { n, cell } = city;
    expect(city.monsters.length).toBeGreaterThan(0);
    for (const guard of city.monsters) {
      const index = Math.floor(guard.z / cell) * n + Math.floor(guard.x / cell);
      expect(city.roads[index]).not.toBe(ROAD_NONE);
      expect(city.water[index]).toBe(0);
    }
    expect(city).not.toHaveProperty('stains');
    expect(city).not.toHaveProperty('studios');
    expect(city).not.toHaveProperty('homeStudio');
  });
});

describe('resident homes', () => {
  it.each([1, 2, 99])('place residents at real houses in every block (seed %i)', (seed) => {
    const city = generateCity('x', seed, 2);
    // a two-block village houses 12 to 24 people, however many houses it has
    const [few, many] = TUNING.city.settlements.population.small;
    expect(city.residents.length).toBeGreaterThanOrEqual(few);
    expect(city.residents.length).toBeLessThanOrEqual(many);
    for (let b = 0; b < city.chunks * city.chunks; b++) {
      const mine = city.residents.filter((r) => r.chunk === b);
      expect(mine.length).toBeGreaterThanOrEqual(1);
      for (const r of mine) {
        expect(city.buildings[r.building]).toBeDefined();
        expect(city.surfaces[city.buildings[r.building]!.roof]!.chunk).toBe(b);
        expect(r.name.length).toBeGreaterThan(0);
      }
    }
  });
});
