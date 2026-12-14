import { Group, MeshBasicMaterial, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import { generateCity } from '@/world/city/layout';
import { cityStates, createWorldState, SAVE_VERSION, serializeWorld, deserializeWorld } from '@/world/state';
import { COUNTERATTACK, canStartCounterattack } from '@/world/counterattack';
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

it('spawns only three raiders, ends on their actual defeat and does not recreate them on reload', () => {
  const h = setup(), material = new MeshBasicMaterial();
  h.place(0, 0, -90);
  const saved = h.ctx.state.cities.get(city.id)!;
  const group = new CityMonsters(h.ctx, city, saved.defeated, h.physics, new Group(), material);
  h.ctx.state.clock = COUNTERATTACK.warmup;
  group.update(0.1);
  const wave = saved.counterattack;
  expect(wave?.mode).toBe('raid');
  expect(group.group.living('raid')).toHaveLength(3);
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
