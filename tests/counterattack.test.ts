import { Group, MeshBasicMaterial, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import { generateCity } from '@/world/city/layout';
import { cityStates, createWorldState, SAVE_VERSION, serializeWorld, deserializeWorld } from '@/world/state';
import { COUNTERATTACK, canStartCounterattack, livingPopulation, partySize, validCounterattack, villageCooldown } from '@/world/counterattack';
import { CounterattackTrial, safeCounterattackSpawn } from '@/systems/combat/counterattack-trial';
import { CityMonsters } from '@/systems/city/city-monsters';
import { applyFix, cityFix } from '@/world/net/fix';
import { validPatch } from '@/world/net/validate';
import { headless } from './support/headless';

const city = generateCity('c1_1', 42, 4, 'nz', () => 0);
function setup() {
  const h = headless({ cities: { [city.id]: city, c2_2: city } });
  for (const id of [city.id, 'c2_2']) {
    cityStates(h.ctx.state, id, city);
    h.ctx.state.cities.get(id)!.peaceful = true;
  }
  return h;
}

it('loads a v19 world with its existing progress intact and no consumed trial', () => {
  const h = setup();
  h.ctx.state.clock = COUNTERATTACK.warmup;
  h.ctx.state.inventory.ink = 87;
  const saved = h.ctx.state.cities.get(city.id)!;
  saved.completed = true;
  saved.defeated[0] = 1;
  const legacy = JSON.parse(serializeWorld(h.ctx.state));
  legacy.version = 19;
  Object.assign(legacy.inventory, { generic: 47, brushTier: 2 });
  legacy.unlocked = [1, 2];
  const restored = deserializeWorld(JSON.stringify(legacy));
  expect(restored.version).toBe(SAVE_VERSION);
  expect(restored.inventory.ink).toBe(87);
  expect(restored.inventory).not.toHaveProperty('generic');
  expect(restored.inventory).not.toHaveProperty('brushTier');
  expect(restored).not.toHaveProperty('unlocked');
  expect(restored.clock).toBe(COUNTERATTACK.warmup);
  expect(restored.cities.get(city.id)!.completed).toBe(true);
  expect(restored.cities.get(city.id)!.defeated).toEqual(saved.defeated);
  expect(restored.cities.get(city.id)!.counterattack).toBeUndefined();
  expect(canStartCounterattack(restored, city.id)).toBe(true);
});

it('shares a single trial budget, enforces a long cooldown and persists consumed villages', () => {
  const h = setup(), { state } = h.ctx;
  expect(canStartCounterattack(state, city.id)).toBe(false);
  state.clock = COUNTERATTACK.warmup;
  const before = structuredClone(state.cities.get(city.id)!);
  const start = { kind: 'startCounterattack', city: city.id, mode: 'raid', gate: 0 } as const;
  expect(validPatch(start)).toEqual(start);
  expect(h.ctx.apply(start).ok).toBe(true);
  expect(h.ctx.apply(start).ok).toBe(false);
  expect(h.ctx.apply({ ...start, city: 'c2_2', mode: 'expedition' }).ok).toBe(false);
  expect(h.ctx.apply({ kind: 'finishCounterattack', city: city.id }).ok).toBe(true);
  expect(canStartCounterattack(state, 'c2_2')).toBe(false);
  const restored = deserializeWorld(serializeWorld(state));
  restored.clock += COUNTERATTACK.cooldown;
  expect(canStartCounterattack(restored, city.id)).toBe(false);
  expect(canStartCounterattack(restored, 'c2_2')).toBe(true);
  const replica = createWorldState('replica', 7);
  replica.cities.set(city.id, before);
  applyFix(replica, { city: cityFix(city.id, before, state.cities.get(city.id)!)! });
  expect(replica.cities.get(city.id)!.counterattack).toEqual(state.cities.get(city.id)!.counterattack);
  expect(validPatch({ ...start, mode: 'unlimited' })).toBeNull();
  expect(validPatch({ ...start, gate: -1 })).toBeNull();
});

it('waits for server confirmation and never replays a trial loaded from a save', () => {
  const h = setup(), trial = new CounterattackTrial(h.ctx, city.id);
  h.ctx.state.clock = COUNTERATTACK.warmup;
  const apply = h.ctx.apply;
  h.ctx.apply = vi.fn(() => ({ ok: true as const }));
  trial.request('raid');
  expect(trial.take('raid')).toBeUndefined();
  h.ctx.apply = apply;
  apply({ kind: 'startCounterattack', city: city.id, mode: 'raid', gate: 0 });
  expect(trial.take('raid')).toMatchObject({ at: COUNTERATTACK.warmup, mode: 'raid' });
  expect(trial.take('raid')).toBeUndefined();
  const reloaded = new CounterattackTrial(h.ctx, city.id);
  expect(reloaded.take('raid')).toBeUndefined();
  h.ctx.state.clock += COUNTERATTACK.cooldown;
  expect(reloaded.ready).toBe(false);
});

it('never spawns close to the player, in front of the camera, or with unknown peer positions', () => {
  const h = setup();
  h.place(0, 0, 0);
  expect(safeCounterattackSpawn(h.ctx, { x: 0, y: 0, z: 59 })).toBe(false);
  expect(safeCounterattackSpawn(h.ctx, { x: 0, y: 0, z: -90 })).toBe(false);
  expect(safeCounterattackSpawn(h.ctx, { x: 0, y: 0, z: 90 })).toBe(true);
  Object.assign(h.ctx, { net: {} });
  expect(safeCounterattackSpawn(h.ctx, { x: 0, y: 0, z: 90 })).toBe(false);
  Object.assign(h.ctx, { net: { spawnAreaClear: () => false } });
  expect(safeCounterattackSpawn(h.ctx, { x: 0, y: 0, z: 90 })).toBe(false);
});

it('spawns as many raiders as the village is populous, ends on their actual defeat and does not recreate them on reload', () => {
  const h = setup(), material = new MeshBasicMaterial();
  h.place(0, 0, -90);
  const saved = h.ctx.state.cities.get(city.id)!;
  const group = new CityMonsters(h.ctx, city, saved.defeated, h.physics, new Group(), material);
  h.ctx.state.clock = COUNTERATTACK.warmup;
  group.update(0.1);
  const wave = saved.counterattack;
  expect(wave?.mode).toBe('raid');
  expect(wave?.size).toBe(partySize(city.residents.length));
  expect(group.group.living('raid')).toHaveLength(wave!.size!);
  const positions = group.group.living('raid').map(p => p.clone());
  positions.forEach((p, slot) => {
    expect(h.ctx.apply({ kind: 'rescueInvader', city: city.id, wave: 'raid', waveStart: Math.floor(wave!.at), slot,
      fall: { scene: { kind: 'city', id: city.id }, x: p.x, y: p.y, z: p.z } }).ok).toBe(true);
  });
  group.update(0.1);
  expect(group.group.living('raid')).toHaveLength(0);
  expect(saved.counterattack?.finished).toBe(true);
  group.dispose();
  const again = new CityMonsters(h.ctx, city, saved.defeated, h.physics, new Group(), material);
  h.ctx.state.clock += COUNTERATTACK.cooldown;
  again.update(1);
  expect(again.group.living('raid')).toHaveLength(0);
  again.dispose(); material.dispose();
});

it('defers a raid when every gate is visible or blocked, without consuming the village trial', () => {
  const h = setup(), material = new MeshBasicMaterial();
  // All city gates are in front of the player.
  h.place(city.square.x, 0, city.size + 100, new Vector3(0, 0, -1));
  const saved = h.ctx.state.cities.get(city.id)!;
  const group = new CityMonsters(h.ctx, city, saved.defeated, h.physics, new Group(), material);
  h.ctx.state.clock = COUNTERATTACK.warmup;
  group.update(1);
  expect(saved.counterattack).toBeUndefined();
  expect(group.group.living('raid')).toHaveLength(0);
  h.place(0, 0, -90);
  h.physics.addBox('blocked-city', { x: -10, y: 0, z: -10 }, { x: city.size + 10, y: 8, z: city.size + 10 });
  group.update(4);
  expect(saved.counterattack).toBeUndefined();
  group.dispose(); material.dispose();
});

it('lets a village face another trial after its own cooldown, sooner with seeping wells nearby', () => {
  const h = setup(), { state } = h.ctx;
  state.clock = COUNTERATTACK.warmup;
  expect(h.ctx.apply({ kind: 'startCounterattack', city: city.id, mode: 'raid', gate: 0 }).ok).toBe(true);
  expect(h.ctx.apply({ kind: 'finishCounterattack', city: city.id }).ok).toBe(true);
  const at = state.clock;
  expect(villageCooldown(0)).toBe(3600);
  expect(villageCooldown(1)).toBe(1800);
  expect(villageCooldown(9)).toBe(900);
  state.clock = at + 900;
  expect(canStartCounterattack(state, city.id, 3)).toBe(true);
  expect(canStartCounterattack(state, city.id, 1)).toBe(false);
  state.clock = at + 3600 - 1;
  expect(canStartCounterattack(state, city.id)).toBe(false);
  state.clock++;
  expect(canStartCounterattack(state, city.id)).toBe(true);
  const restored = deserializeWorld(serializeWorld(state));
  expect(canStartCounterattack(restored, city.id)).toBe(true);
  expect(h.ctx.apply({ kind: 'startCounterattack', city: city.id, mode: 'expedition', gate: 0 }).ok).toBe(true);
  expect(canStartCounterattack(state, city.id)).toBe(false);
});

it('raids the same village again once its cooldown has passed', () => {
  const h = setup(), material = new MeshBasicMaterial();
  h.place(0, 0, -90);
  const saved = h.ctx.state.cities.get(city.id)!;
  const group = new CityMonsters(h.ctx, city, saved.defeated, h.physics, new Group(), material);
  h.ctx.state.clock = COUNTERATTACK.warmup;
  group.update(0.1);
  const first = saved.counterattack!;
  expect(group.group.living('raid')).toHaveLength(first.size!);
  h.ctx.state.clock += COUNTERATTACK.lifetime;
  group.update(3.1);
  expect(group.group.living('raid')).toHaveLength(0);
  expect(saved.counterattack?.finished).toBe(true);
  h.ctx.state.clock = first.at + villageCooldown(0);
  for (let i = 0; i < 40 && saved.counterattack!.at === first.at; i++) group.update(0.1);
  group.update(0.1);
  expect(saved.counterattack!.at).toBeGreaterThan(first.at);
  expect(group.group.living('raid')).toHaveLength(saved.counterattack!.size!);
  group.dispose();
});

it('sizes raids and expeditions by the square root of the living population', () => {
  expect([0, 29, 54, 186, 257, 1160].map(partySize)).toEqual([2, 2, 3, 5, 6, 8]);
  const state = createWorldState('t', 1);
  const home = (x: number) => ({ scene: { kind: 'wild' as const }, x, y: 0, z: 0 });
  // the dead and the taken count against a village until someone moves in
  state.infectedPeople.set('resident:1', { ...home(1), fallenHuman: true, defeated: true, lost: true });
  state.infectedPeople.set('resident:2', { ...home(2) });
  state.infectedPeople.set('resident:3', { ...home(3), defeated: true, returnedAt: 0, generation: 1 });
  state.infectedPeople.set('resident:4', { ...home(500), fallenHuman: true, defeated: true, lost: true });
  state.infectedPeople.set('traveller:5', { ...home(4) });
  state.infectedPeople.set('resident:6', { scene: { kind: 'city', id: 'c1_1' }, x: 0, y: 0, z: 0, defeated: true, lost: true });
  const villageOf = (x: number) => x < 100 ? 'c1_1' : 'c9_9';
  expect(livingPopulation(state, 'c1_1', 10, villageOf)).toBe(7);
  expect(livingPopulation(state, 'c9_9', 10, villageOf)).toBe(9);
  expect(livingPopulation(state, 'c1_1', 1, villageOf)).toBe(0);
  expect(validCounterattack({ at: 1, mode: 'raid', gate: 0, size: 5 })).toBe(true);
  expect(validCounterattack({ at: 1, mode: 'raid', gate: 0, size: COUNTERATTACK.party.max + 1 })).toBe(false);
  expect(validCounterattack({ at: 1, mode: 'raid', gate: 0, size: 2.5 })).toBe(false);
});

it('fixes the raid size when it starts, from the population then, and accepts every raider slot', () => {
  const h = setup();
  h.ctx.state.clock = COUNTERATTACK.warmup;
  const full = partySize(city.residents.length);
  for (let i = 0; i < city.residents.length - 4; i++)
    h.ctx.state.infectedPeople.set('resident:x' + i, { scene: { kind: 'city', id: city.id }, x: 0, y: 0, z: 0, defeated: true, lost: true });
  expect(h.ctx.apply({ kind: 'startCounterattack', city: city.id, mode: 'raid', gate: 0 }).ok).toBe(true);
  const raid = h.ctx.state.cities.get(city.id)!.counterattack!;
  expect(raid.size).toBe(COUNTERATTACK.party.min);
  expect(raid.size).toBeLessThan(full);
  expect(deserializeWorld(serializeWorld(h.ctx.state)).cities.get(city.id)?.counterattack?.size).toBe(raid.size);
  const fall = { scene: { kind: 'city' as const, id: city.id }, x: 0, y: 0, z: 0 };
  const rescue = (slot: number) => h.ctx.apply({ kind: 'rescueInvader', city: city.id, wave: 'raid', waveStart: Math.floor(raid.at), slot, fall });
  expect(rescue(COUNTERATTACK.party.max - 1).ok).toBe(true);
  expect(rescue(COUNTERATTACK.party.max).ok).toBe(false);
});
