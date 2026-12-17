import { describe, expect, it } from 'vitest';
import { TUNING } from '@/content/tuning';
import { RUINS } from '@/content/templates';
import { generateCity } from '@/world/city/layout';
import { monsterFingerprint } from '@/world/city/features';
import { cityStates, createWorldState } from '@/world/state';
import { createWilderness } from '@/world/wilderness/generator';
import { ruinInCell } from '@/world/wilderness/ruins';
import { farmsteadInChunk } from '@/world/wilderness/farmsteads';
import { WATER_LEVEL } from '@/world/wilderness/water-level';

const hills = (x: number, z: number) => 4 + 2 * Math.sin(x / 37) + 1.5 * Math.cos(z / 29);
const { population } = TUNING.city.settlements;

describe('settlement population follows its size, not its house count', () => {
  it('a village, a three-block place and a town house the design numbers', () => {
    for (const [chunks, [, most]] of [[1, population.small], [2, population.small], [3, population.medium], [5, population.town]] as const) {
      for (const seed of [11, 12, 13]) {
        const city = generateCity('c1_1', seed, chunks, 'pz', hills);
        // a block's first families always stay, even past the cap
        expect(city.residents.length).toBeLessThanOrEqual(Math.max(most, chunks * chunks * 2));
        expect(city.monsters.length).toBeLessThanOrEqual(Math.max(most, (chunks * chunks - 1) * 6));
      }
    }
    const town = generateCity('c1_1', 11, 5, 'pz', hills);
    expect(town.buildings.length).toBeGreaterThan(150);
    expect(town.residents.length).toBeLessThanOrEqual(population.town[1]);
  });

  it('keeps the people and guards it keeps at the same index, so ids and saves still match', () => {
    const town = generateCity('c1_1', 11, 5, 'pz', hills);
    expect(town.legacyMonsterFingerprint).toBeDefined();
    // a save made when the town had its longer garrison: its flags carry over for the guards kept
    const state = createWorldState('t', 1);
    const kept = town.monsters.length;
    const defeated = new Uint8Array(kept + 40);
    defeated[0] = 1; defeated[kept - 1] = 1; defeated[kept + 3] = 1;
    state.cities.set(town.id, {
      fingerprint: null, states: new Uint8Array(0), completed: false, restoredAt: null, peaceful: false,
      monsterFingerprint: town.legacyMonsterFingerprint!, defeated, altarGuards: 0,
    });
    const after = cityStates(state, town.id, town).defeated;
    expect(after.length).toBe(kept);
    expect([after[0], after[1], after[kept - 1]]).toEqual([1, 0, 1]);
    expect(state.cities.get(town.id)!.monsterFingerprint).toBe(monsterFingerprint(town.monsters, town.ox, town.oz));
  });
});

describe('ruins fit their site in new worlds', () => {
  it('an old bridge stands by water, a hill shrine on a rise; old worlds keep their picks', () => {
    const w = createWilderness(4242);
    const old = createWilderness(4242, undefined, 8);
    const kinds = new Map<string, number>();
    let changed = 0;
    for (let gx = -12; gx <= 12; gx++)
      for (let gz = -12; gz <= 12; gz++) {
        const r = ruinInCell(w, gx, gz);
        if (!r) continue;
        const shape = RUINS[r.template]!.shape;
        kinds.set(shape, (kinds.get(shape) ?? 0) + 1);
        if (shape === 'bridge') {
          let water = false;
          for (let k = 0; k < 8; k++) for (const d of [12, 24, 36])
            water ||= w.terrainHeightAt(r.x + Math.cos(k * Math.PI / 4) * d, r.z + Math.sin(k * Math.PI / 4) * d) <= WATER_LEVEL;
          expect(water).toBe(true);
        }
        const before = ruinInCell(old, gx, gz);
        expect(before && { x: before.x, z: before.z, id: before.id }).toEqual({ x: r.x, z: r.z, id: r.id });
        if (before!.template !== r.template) changed++;
      }
    expect(changed).toBeGreaterThan(0);
    expect(kinds.size).toBeGreaterThanOrEqual(3);
  });

  it('farms vary their layout in new worlds and keep it in old ones', () => {
    const w = createWilderness(4242), old = createWilderness(4242, undefined, 8);
    let farms = 0, moved = 0;
    for (let cx = -30; cx <= 30 && farms < 12; cx++)
      for (let cz = -30; cz <= 30 && farms < 12; cz++) {
        const a = farmsteadInChunk(old, cx, cz, []), b = farmsteadInChunk(w, cx, cz, []);
        if (!a || !b || a.x !== b.x || a.z !== b.z) continue;
        farms++;
        if (b.buildings.some((h, i) => h.x !== a.buildings[i]!.x || h.z !== a.buildings[i]!.z)) moved++;
        // buildings stay inside the yard and clear of each other
        for (const h of b.buildings) {
          expect(Math.abs(h.x - b.x) + h.hw).toBeLessThanOrEqual(b.hw);
          expect(Math.abs(h.z - b.z) + h.hd).toBeLessThanOrEqual(b.hd);
        }
        for (let i = 0; i < b.buildings.length; i++) for (let j = i + 1; j < b.buildings.length; j++) {
          const p = b.buildings[i]!, q = b.buildings[j]!;
          expect(Math.abs(p.x - q.x) >= p.hw + q.hw + 1 || Math.abs(p.z - q.z) >= p.hd + q.hd + 1).toBe(true);
        }
      }
    expect(farms).toBeGreaterThan(3);
    expect(moved).toBe(farms);
  });
});
