import { residentWorld } from './support/identified-player';
import { describe, expect, it } from 'vitest';
import { TUNING } from '@/content/tuning';
import { applyPatch, type PatchContext } from '@/world/patch';
import { deserializeWorld, serializeWorld } from '@/world/state';
import { applyFix } from '@/world/net/fix';
import { validPatch } from '@/world/net/validate';
import {
  OccupationWatch,
  occupationAmount,
  type Occupant,
  type WildOccupation,
  type OccupationRules,
} from '@/world/wilderness/occupation';

const pack = (ids = [0, 1, 2]): Occupant[] =>
  ids.map((id, i) => ({ id: `3,4:${id}`, x: 450 + i * 2, z: 550 }));
const rule: OccupationRules = { ...TUNING.occupation };
const empty = new Map<string, WildOccupation>();
function advance(watch: OccupationWatch, seconds: number, actors = pack(), rules = rule) {
  return watch.update(seconds, actors, empty, seconds, rules);
}

describe('continuous occupation observation', () => {
  it('requires the full minute, then drains gradually for twenty seconds', () => {
    const w = new OccupationWatch();
    expect(advance(w, 0)).toEqual([]);
    expect(advance(w, 59.9)).toEqual([]);
    expect(advance(w, 0.1)).toHaveLength(1);
    const a: WildOccupation = { x: 450, z: 550, radius: 24, startedAt: 60, members: pack().map((m) => m.id) };
    expect(occupationAmount(a, 60)).toBe(0);
    expect(occupationAmount(a, 70)).toBe(0.5);
    expect(occupationAmount(a, 80)).toBe(1);
  });

  it('restarts if the population drops below three', () => {
    const w = new OccupationWatch();
    advance(w, 0);
    advance(w, 50);
    advance(w, 1, pack([0, 1]));
    expect(advance(w, 10)).toEqual([]);
    expect(advance(w, 59)).toEqual([]);
    expect(advance(w, 1)).toHaveLength(1);
  });

  it('requires one identity throughout, rather than rotating all three in relays', () => {
    const w = new OccupationWatch();
    advance(w, 0);
    advance(w, 20, pack([0, 1, 3]));
    advance(w, 20, pack([0, 4, 3]));
    expect(advance(w, 20, pack([5, 4, 3]))).toEqual([]);
    expect(advance(w, 59, pack([5, 4, 3]))).toEqual([]);
    expect(advance(w, 1, pack([5, 4, 3]))).toHaveLength(1);
  });

  it('allows other companions to change while one monster stays', () => {
    const w = new OccupationWatch();
    advance(w, 0);
    advance(w, 30, pack([0, 4, 5]));
    const claims = advance(w, 30, pack([0, 6, 7]));
    expect(claims).toHaveLength(1);
    expect(claims[0]?.area).toBe('3,4:0');
  });

  it('does not count unloaded time, pauses, or separate distant packs', () => {
    const w = new OccupationWatch();
    advance(w, 0);
    advance(w, 59);
    advance(w, 30, []);
    expect(advance(w, 100)).toEqual([]);
    expect(advance(w, 0)).toEqual([]);
    expect(
      advance(
        w,
        10,
        pack().map((m, i) => ({ ...m, x: m.x + i * 100 })),
      ),
    ).toEqual([]);
    expect(advance(w, 60)).toEqual([]);
  });

  it('supports independent count, duration, radius and enable parameters', () => {
    const w = new OccupationWatch();
    const config = { ...rule, monsters: 2, dwellSeconds: 3, radius: 4 };
    advance(w, 0, pack([0, 1]), config);
    expect(advance(w, 3, pack([0, 1]), config)).toHaveLength(1);
    expect(advance(w, 100, pack(), { ...config, enabled: false })).toEqual([]);
    expect(advance(w, 100, pack(), config)).toEqual([]);
  });

  it('adds new arrivals to an established area without restarting its fade', () => {
    const a: WildOccupation = { x: 450, z: 550, radius: 24, startedAt: 0, members: ['3,4:0'] };
    const w = new OccupationWatch();
    expect(w.update(1, pack(), new Map([['3,4:0', a]]), 100)).toEqual([
      { area: '3,4:0', x: 450, z: 550, members: ['3,4:1', '3,4:2'] },
    ]);
    expect(w.update(100, [], new Map([['3,4:0', a]]), 200)).toEqual([]);
  });
});

function fixture() {
  const state = residentWorld('occupation-test', 42);
  const monsters = pack([0, 1, 2, 3]).map((m) => ({ ...m, type: 0, y: 0 }));
  const ctx: PatchContext = {
    cityOf: () => null,
    sourceOf: () => null,
    ruinOf: () => null,
    wildMonsterOf: (id) => monsters.find((m) => m.id === id) ?? null,
  };
  const patch = {
    kind: 'occupyWild',
    area: '3,4:0',
    x: 450,
    z: 550,
    members: pack().map((m) => m.id),
  } as const;
  const act = (p: Parameters<typeof applyPatch>[1]) => applyPatch(state, p, ctx);
  return { state, ctx, patch, act };
}

describe('saved occupation and combat cleanup', () => {
  it.each([false, true])('recovers only after every occupying monster is defeated (NPC=%s)', (npc) => {
    const { state, patch, act } = fixture();
    expect(act(patch).ok).toBe(true);
    state.clock = 20;
    for (const id of patch.members.slice(0, 2))
      expect(act({ kind: 'hunt', monster: id, ...(npc ? { npc: true } : {}) }).ok).toBe(true);
    expect(state.wildOccupations.get(patch.area)?.clearedAt).toBeUndefined();
    expect(occupationAmount(state.wildOccupations.get(patch.area)!, 200)).toBe(1);
    expect(act({ kind: 'hunt', monster: patch.members[2]!, ...(npc ? { npc: true } : {}) }).ok).toBe(true);
    const a = state.wildOccupations.get(patch.area)!;
    expect(a.members).toEqual([]);
    expect(occupationAmount(a, 24)).toBe(0.5);
    expect(occupationAmount(a, 28)).toBe(0);
    expect(npc ? state.inventory.ink === 0 : state.inventory.ink > 0).toBe(true);
  });

  it('recovers smoothly if the pack is defeated halfway through draining', () => {
    const { state, patch, act } = fixture();
    act(patch);
    state.clock = 10;
    for (const monster of patch.members) act({ kind: 'hunt', monster });
    const a = state.wildOccupations.get(patch.area)!;
    expect(occupationAmount(a, 10)).toBe(0.5);
    expect(occupationAmount(a, 12)).toBe(0.25);
    expect(occupationAmount(a, 14)).toBe(0);
  });

  it('saves occupied and recovering land, migrates old saves and drops malformed records', () => {
    const { state, patch, act } = fixture();
    act(patch);
    state.clock = 20;
    const loaded = deserializeWorld(serializeWorld(state));
    expect(loaded.wildOccupations).toEqual(state.wildOccupations);
    const old = JSON.parse(serializeWorld(state));
    delete old.wildOccupations;
    old.version = 13;
    expect(deserializeWorld(JSON.stringify(old)).wildOccupations.size).toBe(0);
    old.wildOccupations = { '3,4:0': { ...state.wildOccupations.get(patch.area), radius: -1 } };
    expect(deserializeWorld(JSON.stringify(old)).wildOccupations.size).toBe(0);
    for (const monster of patch.members) act({ kind: 'hunt', monster });
    state.clock = 24;
    expect(
      occupationAmount(deserializeWorld(serializeWorld(state)).wildOccupations.get(patch.area)!, 24),
    ).toBe(0.5);
    state.clock = 28;
    expect(deserializeWorld(serializeWorld(state)).wildOccupations.size).toBe(0);
  });

  it('merges arrivals and duplicate claims, with no faster drain or early recovery', () => {
    const { state, patch, act } = fixture();
    act(patch);
    state.clock = 10;
    expect(act(patch).ok).toBe(true);
    expect(state.wildOccupations.get(patch.area)?.startedAt).toBe(0);
    expect(act({ ...patch, members: ['3,4:3'] }).ok).toBe(true);
    for (const monster of patch.members) act({ kind: 'hunt', monster });
    expect(state.wildOccupations.get(patch.area)?.members).toEqual(['3,4:3']);
    expect(state.wildOccupations.get(patch.area)?.clearedAt).toBeUndefined();
  });

  it('rejects invalid, hunted, overlapping, relocated or non-wilderness claims', () => {
    const { state, ctx, patch, act } = fixture();
    expect(act({ ...patch, members: ['3,4:0'] }).ok).toBe(false);
    expect(act({ ...patch, members: ['3,4:0', '3,4:1', '3,4:999'] }).ok).toBe(false);
    expect(act({ ...patch, x: 9999 }).ok).toBe(false);
    expect(applyPatch(state, patch, { ...ctx, canOccupyWild: () => false }).ok).toBe(false);
    expect(act(patch).ok).toBe(true);
    expect(act({ ...patch, area: '3,4:1' }).ok).toBe(false);
    expect(act({ ...patch, x: 451 }).ok).toBe(false);
    act({ kind: 'hunt', monster: '3,4:0' });
    expect(act(patch).ok).toBe(false);
  });

  it('validates network shapes and applies authoritative corrections without aliasing', () => {
    const { state, patch, act } = fixture();
    act(patch);
    expect(validPatch({ ...patch, extra: 1 })).toEqual(patch);
    for (const bad of [
      { ...patch, x: NaN },
      { ...patch, members: ['bad'] },
      { ...patch, members: [...patch.members, patch.members[0]] },
    ])
      expect(validPatch(bad)).toBeNull();
    const client = residentWorld('client', 42);
    applyFix(client, { wildOccupations: [...state.wildOccupations] });
    expect(client.wildOccupations).toEqual(state.wildOccupations);
    client.wildOccupations.get(patch.area)!.members.pop();
    expect(state.wildOccupations.get(patch.area)!.members).toHaveLength(3);
    applyFix(client, { wildOccupations: [[patch.area, null]] });
    expect(client.wildOccupations.size).toBe(0);
  });
});
