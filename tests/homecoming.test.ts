import { residentWorld } from './support/identified-player';
import { expect, it } from 'vitest';
import type { GameContext } from '@/game/types';
import { farmPopulation, villagePopulation } from '@/systems/city/residents';
import { Homecomings, returnedCount } from '@/world/city/homecoming';
import { townLayout } from '@/world/city/layout';
import { startsPeaceful } from '@/world/city/origin';
import { applyFix, cityFix } from '@/world/net/fix';
import { worldPatchContext } from '@/world/net/patch-context';
import { applyPatch } from '@/world/patch';
import { ALTAR_CAPTURED } from '@/world/city/liberation';
import { cityStates, deserializeWorld, serializeWorld } from '@/world/state';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { createWilderness } from '@/world/wilderness/generator';
import { TUNING } from '@/content/tuning';

it('keeps native guard defeats separate from legacy rescued households', () => {
  const state = residentWorld('guard-home', 4242);
  const w = createWilderness(state.seed);
  const town = w.entrancesNear(0, 0, 2).find(t => !startsPeaceful(w.seed, t.cityId))!;
  const layout = townLayout(town, w);
  const patchCtx = worldPatchContext(w, () => layout, () => 0);
  const killed = { kind: 'defeat' as const, city: town.cityId, monster: 0 };
  expect(applyPatch(state, killed, patchCtx).ok).toBe(true);
  expect(applyPatch(state, killed, patchCtx).ok).toBe(false);
  const people = (s: typeof state) => villagePopulation({ state: s } as GameContext, layout, town, new Homecomings(w, s))();
  expect(people(state)).toEqual([]);
  state.rescueHomes.set(town.cityId + ':guard:0', { city: town.cityId, since: 0 });
  const restored = people(state);
  expect(restored).toHaveLength(1);
  expect(restored[0]?.id).toBe('resident:rescued:' + town.cityId + ':guard:0');
  expect(people(deserializeWorld(serializeWorld(state)))).toEqual(restored);
});

it('returns the same people one household at a time, including farms never visited before restoration', () => {
  const state = residentWorld('test', 4242);
  const w = createWilderness(state.seed);
  const town = w.entrancesNear(0, 0, 2).find((t) => t.chunks === 2 && !startsPeaceful(w.seed, t.cityId))!;
  const layout = townLayout(town, w);
  const ctx = { state, wilderness: w, cities: { entranceOf: () => town } } as unknown as GameContext;
  const moves = new Homecomings(w, state);
  const inside = villagePopulation(ctx, layout, town, moves);
  cityStates(state, town.cityId, layout).defeated.fill(1);
  state.cities.get(town.cityId)!.altarGuards = ALTAR_CAPTURED;
  expect(inside()).toEqual([]);
  const before = structuredClone(state.cities.get(town.cityId)!);
  state.clock = 100;
  const patch = { kind: 'restoreAltar', city: town.cityId } as const;
  const patchCtx = worldPatchContext(
    w,
    () => layout,
    () => 0,
  );
  expect(applyPatch(state, patch, patchCtx).ok).toBe(true);
  const city = state.cities.get(town.cityId)!;
  const other = deserializeWorld(serializeWorld(state));
  const copy = other.cities.get(town.cityId)!;
  copy.restoredAt = 102;
  applyFix(other, { city: cityFix(town.cityId, before, city) });
  expect(copy.restoredAt).toBe(100);

  while (!moves.plan(town)) moves.update();
  const plan = moves.plan(town)!;
  expect(plan.families.length).toBeGreaterThan(2);
  const chunks = new Map<string, ReturnType<typeof farmPopulation>>();
  for (const family of plan.families) {
    const [cx, cz] = family.key.split(',').map((s) => Math.floor(Number(s) / TUNING.world.chunkSize));
    const key = [cx, cz].join(',');
    if (!chunks.has(key)) {
      const farm = generateWildChunk(w, cx!, cz!).farmstead!;
      expect(farm.refugeFor).toBe(town.cityId);
      chunks.set(key, farmPopulation(ctx, farm, moves));
    }
  }
  const outside = () => [...chunks.values()].flatMap((population) => population());
  const identities = (people: ReturnType<typeof inside>) =>
    people.map((p) => [p.seed, p.name].join(':')).sort();
  const original = identities(outside());
  for (const [clock, number] of [
    [129, 0],
    [130, 1],
    [189, 1],
    [190, 2],
    [1e6, plan.families.length],
  ] as const) {
    state.clock = clock;
    expect(inside().length).toBe(plan.families.slice(0, number).reduce((sum, f) => sum + f.members, 0));
    expect(identities([...outside(), ...inside()])).toEqual(original);
  }
  expect(outside()).toHaveLength(0);
  expect(applyPatch(state, patch, patchCtx).ok).toBe(false);
  expect(city.restoredAt).toBe(100);
  const loaded = deserializeWorld(serializeWorld(state));
  expect(returnedCount(loaded.clock, loaded.cities.get(town.cityId)!.restoredAt, plan.families.length)).toBe(
    plan.families.length,
  );

  const old = JSON.parse(serializeWorld(state));
  old.version = 7;
  delete old.cities[town.cityId].restoredAt;
  expect(deserializeWorld(JSON.stringify(old)).cities.get(town.cityId)!.restoredAt).toBe(state.clock);
});
