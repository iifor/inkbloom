import { residentWorld } from './support/identified-player';
import { describe, expect, it } from 'vitest';
import { color } from '@/content/palette';
import { TUNING } from '@/content/tuning';
import { applyPatch, unlockWeapons, type PatchContext } from '@/world/patch';
import { XUANMO_SURFACE, MINGLAN_SURFACE, type SurfaceInfo } from '@/world/city/surfaces';
import {
  SaveError,
  SAVE_VERSION,
  cityStates,
  deserializeWorld,
  savedProgress,
  serializeWorld,
} from '@/world/state';
import { ALTAR_CAPTURED } from '@/world/city/liberation';
import { validPatch } from '@/world/net/validate';
import { ENEMIES } from '@/content/enemies';
import { LEVEL_XP, MILESTONES, XP } from '@/content/progression';
import { afterArmor, levelOf, stats } from '@/world/progression';
import { KeyValueStore, LocalWorldStore, MemoryKeyValue } from '@/world/store';
import type { CitySkeleton } from '@/world/city/features';
import { GUARD_BASE } from '@/world/wilderness/ink-wells';
import type { WildMonster } from '@/world/wilderness/wild-monsters';
import type { Ruin } from '@/world/wilderness/ruins';

const SURFACES: SurfaceInfo[] = [
  { kind: 'wall', chunk: 0, color: color('cream'), area: 40, x: 10, z: 10 },
  { kind: 'roof', chunk: 0, color: color('red'), area: 400, x: 20, z: 20 },
  { kind: 'door', chunk: 1, color: color('blue'), area: 4, x: 140, z: 10 },
];
const SKEL: CitySkeleton = {
  chunks: 2,
  surfaces: SURFACES,
  monsters: [],
  residents: [],
};
const WILD: WildMonster = { id: '3,4:1', type: 0, x: 400, y: 2, z: 520 };
const WELL_GUARD: WildMonster = { ...WILD, id: `3,4:${GUARD_BASE}` };
const RUIN: Ruin = { id: 'r1_1', template: 0, x: 600, y: 3, z: 600, seed: 1 };
const OTHER_RUIN: Ruin = { ...RUIN, id: 'r2_2' };
const ctx: PatchContext = {
  cityOf: (id) => (id === 'c' ? SKEL : null),
  altarOf: (id) => (id === 'c' ? { x: 5, y: 2, z: 5, yaw: 0 } : null),
  wildMonsterOf: (id) => (id === WILD.id ? WILD : id === WELL_GUARD.id ? WELL_GUARD : null),
  ruinOf: (id) => (id === RUIN.id ? RUIN : id === OTHER_RUIN.id ? OTHER_RUIN : null),
};
const withSurfaces = (surfaces: SurfaceInfo[]): CitySkeleton => ({ ...SKEL, surfaces });

it('keeps defeated ink NPCs dead and rejects stale spread or reinfection', () => {
  const state = residentWorld('infection-patch', 1);
  const site = { scene: { kind: 'wild' as const }, x: 0, y: 0, z: 0 };
  const person = 'resident:7';
  const defeat = { kind: 'defeatInfected', person } as const;
  expect(applyPatch(state, defeat, ctx).ok).toBe(false);
  expect(applyPatch(state, { kind: 'infectNpc', person, site }, ctx).ok).toBe(true);
  expect(applyPatch(state, defeat, ctx).ok).toBe(true);
  expect(applyPatch(state, defeat, ctx).ok).toBe(false);
  expect(applyPatch(state, { kind: 'infectNpc', person, site }, ctx).ok).toBe(false);
  expect(state.infectedPeople.get(person)?.defeated).toBe(true);
  expect(applyPatch(state, { kind: 'overrun', person, site }, ctx).ok).toBe(false);
  expect(state.inkAreas.size).toBe(0);
  state.clock += 4;
  expect(applyPatch(state, { kind: 'infectNpc', person, site }, ctx).ok).toBe(false);
  expect(state.infectedPeople.get(person)?.lost).toBe(true);
});

describe('legacy client commands', () => {
  const city = 'c1_1';
  it.each([
    { kind: 'restore', city, surface: 0 },
    { kind: 'paint', city, surface: 0, color: color('red') },
    { kind: 'drain', city, surface: 0 },
    { kind: 'tideHeld', city },
    { kind: 'collect', city, stain: 0 },
    { kind: 'refine', city, studio: 0 },
    { kind: 'collectStock', city, studio: 0 },
    { kind: 'harvest', source: '1,2:0' },
    { kind: 'upgrade', tool: 'brush' },
    { kind: 'grant', generic: 100, unlock: [1] },
    { kind: 'spend', generic: 1 },
  ])('rejects $kind at the network boundary', (command) => {
    expect(validPatch(command)).toBeNull();
  });

  it('still accepts altar repairs for valid village ids only', () => {
    expect(validPatch({ kind: 'restoreAltar', city })).toEqual({ kind: 'restoreAltar', city });
    expect(validPatch({ kind: 'restoreAltar', city: 'nope' })).toBeNull();
    const state = residentWorld('w', 1);
    expect(applyPatch(state, { kind: 'restoreAltar', city: 'nope' }, ctx).ok).toBe(false);
    expect(state.cities.size).toBe(0);
  });
});

describe('saves', () => {
  it('continues the last legacy world and prevents stale tabs from restoring it after replacement', async () => {
    const kv = new MemoryKeyValue();
    const legacy = new KeyValueStore(kv);
    await legacy.save(residentWorld('older', 7));
    await legacy.save(residentWorld('played', 8));
    kv.setItem('inkbloom:last', 'played');
    const local = new LocalWorldStore(kv);
    const old = await local.open(99, []);
    expect(old.id).toBe('played');
    await local.replace(old.id, 42);
    await local.save(old);
    await expect(local.replace(old.id, 100)).rejects.toThrow();
    expect(await legacy.load(old.id)).toBeNull();
    const next = await local.open(99, []);
    expect(next.seed).toBe(42);
    expect(next.id).not.toBe(old.id);
    expect((await local.open(12, [])).id).toBe(next.id);
  });
  it('round-trips a liberated village through a store', async () => {
    const store = new KeyValueStore(new MemoryKeyValue());
    const s = residentWorld('w1', 123, '测试');
    cityStates(s, 'c', SKEL);
    s.cities.get('c')!.altarGuards = ALTAR_CAPTURED;
    expect(applyPatch(s, { kind: 'restoreAltar', city: 'c' }, ctx).ok).toBe(true);
    s.player = { scene: { kind: 'city', id: 'c' }, x: 1, y: 2, z: 3, yaw: 0.5 };
    await store.save(s);
    const back = await store.load('w1');
    expect(back).not.toBeNull();
    expect(back!.seed).toBe(123);
    expect(back!.cities.get('c')!.completed).toBe(true);
    expect([...back!.cities.get('c')!.states]).toEqual([MINGLAN_SURFACE, MINGLAN_SURFACE, MINGLAN_SURFACE]);
    expect(back!.player).toEqual(s.player);
    expect(back!.inventory).toEqual(s.inventory);
  });

  it('tells a missing save from a corrupt one', async () => {
    const kv = new MemoryKeyValue();
    const store = new KeyValueStore(kv);
    expect(await store.load('none')).toBeNull();
    kv.setItem('inkbloom:world:bad', '{not json');
    await expect(store.load('bad')).rejects.toThrow();
    expect(() =>
      deserializeWorld(
        serializeWorld(residentWorld('a', 1)).replace(
          `"version":${SAVE_VERSION}`,
          `"version":${SAVE_VERSION + 1}`,
        ),
      ),
    ).toThrow();
  });
});

describe('skeleton fingerprints', () => {
  const OTHER: SurfaceInfo[] = [
    ...SURFACES,
    { kind: 'wall', chunk: 2, color: color('cream'), area: 30, x: 300, z: 10 },
  ];
  const REORDERED: SurfaceInfo[] = [SURFACES[1]!, SURFACES[0]!, SURFACES[2]!];

  it('preserves old kills and adds guards only to uncleared strongholds', () => {
    const s = residentWorld('w', 1);
    const guards = [0, 1, 1, 0, 1].map((chunk, x) => ({ type: 0, x, z: 0, chunk }));
    cityStates(s, 'c', { ...SKEL, monsters: guards.slice(0, 3) }).defeated.set([1, 1, 0]);
    const loaded = deserializeWorld(serializeWorld(s));
    expect([...cityStates(loaded, 'c', { ...SKEL, monsters: guards }).defeated]).toEqual([1, 1, 0, 1, 0]);
  });

  it('keeps states for the same skeleton', () => {
    const s = residentWorld('w', 1);
    cityStates(s, 'c', SKEL).states[0] = MINGLAN_SURFACE;
    const again = cityStates(s, 'c', SKEL);
    expect(again.reset).toBe(false);
    expect(again.states[0]).toBe(MINGLAN_SURFACE);
  });

  it.each([
    ['a different surface count', OTHER],
    ['the same count in a different order', REORDERED],
  ])('resets instead of throwing for %s', (_, changed) => {
    const s = residentWorld('w', 1);
    cityStates(s, 'c', SKEL).states[0] = MINGLAN_SURFACE;
    const r = cityStates(s, 'c', withSurfaces(changed));
    expect(r.reset).toBe(true);
    expect([...r.states].every((v) => v === XUANMO_SURFACE)).toBe(true);
    expect(r.states.length).toBe(changed.length);
  });

  it('ignores original colour changes so palette tweaks keep progress', () => {
    const s = residentWorld('w', 1);
    cityStates(s, 'c', SKEL).states[0] = MINGLAN_SURFACE;
    const recoloured = SURFACES.map((x) => ({ ...x, color: color('purple') }));
    expect(cityStates(s, 'c', withSurfaces(recoloured)).reset).toBe(false);
  });

  it('adopts the surface count of v1 saves without carrying over painted surfaces', () => {
    const v1 = JSON.stringify({
      version: 1,
      id: 'old',
      seed: 5,
      name: '旧',
      inventory: { generic: 3, colored: [] },
      unlocked: [],
      cities: { c: btoa(String.fromCharCode(0, 1, 5)), d: btoa(String.fromCharCode(1)) },
      player: null,
    });
    const s = deserializeWorld(v1);
    const kept = cityStates(s, 'c', SKEL);
    expect(kept.reset).toBe(false);
    expect([...kept.states]).toEqual([XUANMO_SURFACE, XUANMO_SURFACE, XUANMO_SURFACE]);
    expect(savedProgress(s, 'c')).toBe(0);
    expect(cityStates(s, 'd', SKEL).reset).toBe(true);
    // The adopted fingerprint survives a new save.
    const back = deserializeWorld(serializeWorld(s));
    expect(back.cities.get('c')!.fingerprint).not.toBeNull();
  });
});

describe('save recovery', () => {
  it('moves a corrupt save aside so a fresh world can be created', async () => {
    const kv = new MemoryKeyValue();
    const store = new KeyValueStore(kv);
    kv.setItem('inkbloom:world:w', '{broken');
    await expect(store.load('w')).rejects.toBeInstanceOf(SaveError);
    const backup = await store.quarantine('w');
    expect(backup).toMatch(/^inkbloom:world:w:corrupt-\d+$/);
    expect(kv.getItem(backup!)).toBe('{broken');
    expect(await store.load('w')).toBeNull();
    expect(await store.quarantine('w')).toBeNull();
  });
});

describe('legacy world migration', () => {
  it('keeps ink and the world clock while dropping obsolete production and wave data', () => {
    const s = residentWorld('w', 1);
    s.inventory.ink = 42;
    s.clock = 1800;
    cityStates(s, 'c', SKEL).states.fill(MINGLAN_SURFACE);
    const raw = JSON.parse(serializeWorld(s));
    raw.version = 6;
    Object.assign(raw.inventory, { generic: 30, colored: [2, 3], brushTier: 3 });
    raw.unlocked = [1, 2, 3];
    Object.assign(raw.cities.c, {
      rf: 123, rd: 'AQE=', sk: [120], co: 'AQEBAQ==', st: 'AQE=', sf: 13,
      td: { n: 0, w: [1, 2, 0, 41, 7] },
    });

    const loaded = deserializeWorld(JSON.stringify(raw));
    expect(loaded.inventory).toEqual(s.inventory);
    expect(loaded.clock).toBe(s.clock);
    expect(loaded.cities.get('c')!.completed).toBe(false);
    expect(savedProgress(loaded, 'c')).toBe(0);
    expect(applyPatch(loaded, { kind: 'complete', city: 'c' }, ctx).ok).toBe(false);
    expect(loaded.growth).toEqual(s.growth);
    const saved = JSON.parse(serializeWorld(loaded));
    expect(saved).not.toHaveProperty('unlocked');
    for (const key of ['generic', 'colored', 'brushTier']) expect(saved.inventory).not.toHaveProperty(key);
    for (const key of ['rf', 'rd', 'sk', 'co', 'st', 'sf', 'td']) expect(saved.cities.c).not.toHaveProperty(key);
  });

  it('keeps already liberated villages and their claimed rewards after migration', () => {
    const s = residentWorld('w', 1);
    cityStates(s, 'c', SKEL);
    s.growth.milestones.push('city:c:restored');
    s.inventory.glider = true;
    const raw = JSON.parse(serializeWorld(s));
    raw.version = 19;
    Object.assign(raw.cities.c, { c: 1, restoredAt: 70, sk: [50] });
    const loaded = deserializeWorld(JSON.stringify(raw));
    expect(savedProgress(loaded, 'c')).toBe(1);
    expect(loaded.cities.get('c')).toMatchObject({ completed: true, restoredAt: 70 });
    expect(loaded.cities.get('c')!.states.every((v) => v === MINGLAN_SURFACE)).toBe(true);
    const changed = cityStates(loaded, 'c', withSurfaces(SURFACES.slice(1)));
    expect(changed.reset).toBe(true);
    expect([...changed.states]).toEqual([MINGLAN_SURFACE, MINGLAN_SURFACE]);
    expect(loaded.cities.get('c')).toMatchObject({ completed: true, restoredAt: 70 });
    expect(applyPatch(loaded, { kind: 'complete', city: 'c' }, ctx).ok).toBe(false);
    expect(loaded.inventory).toEqual(s.inventory);
    expect(loaded.growth).toEqual(s.growth);
  });
});

describe('city liberation', () => {
  it('cannot be triggered by the appearance of surfaces, even with the altar guards down', () => {
    const s = residentWorld('w', 1);
    cityStates(s, 'c', SKEL).states.fill(MINGLAN_SURFACE);
    const town = s.cities.get('c')!;
    town.altarGuards = ALTAR_CAPTURED;
    expect(applyPatch(s, { kind: 'complete', city: 'c' }, ctx).ok).toBe(false);
    expect(town.completed).toBe(false);
    expect(town.restoredAt).toBeNull();
    expect(savedProgress(s, 'c')).toBe(0);
    expect(s.growth.xp).toBe(0);
    expect(s.inventory.glider).toBe(false);

    town.states.fill(XUANMO_SURFACE);
    s.clock = 42;
    expect(applyPatch(s, { kind: 'restoreAltar', city: 'c' }, ctx).ok).toBe(true);
    expect(town.completed).toBe(true);
    expect(town.restoredAt).toBe(42);
    expect(savedProgress(s, 'c')).toBe(1);
    expect(s.inventory.ink).toBe(TUNING.city.completeReward.ink);
    expect(s.inventory.glider).toBe(true);
    expect(s.growth.xp).toBe(XP.cityRestored);
    expect(s.growth.points).toBe(MILESTONES.cityRestored);
    expect(applyPatch(s, { kind: 'restoreAltar', city: 'c' }, ctx).ok).toBe(false);
    expect(applyPatch(s, { kind: 'complete', city: 'c' }, ctx).ok).toBe(false);
    const loaded = deserializeWorld(serializeWorld(s));
    expect(loaded.cities.get('c')!.completed).toBe(true);
    expect(loaded.inventory.glider).toBe(true);
    expect(loaded.inventory.ink).toBe(TUNING.city.completeReward.ink);
    expect(loaded.growth.xp).toBe(XP.cityRestored);
  });

  it('only grants a pending personal reward once without changing the shared village', () => {
    const s = residentWorld('w', 1);
    cityStates(s, 'c', SKEL);
    const town = s.cities.get('c')!;
    Object.assign(town, { completed: true, restoredAt: 42 });
    const before = structuredClone(town);
    s.clock = 90;
    const reward = { kind: 'complete', city: 'c' } as const;
    expect(applyPatch(s, reward, ctx).ok).toBe(true);
    expect(applyPatch(s, reward, ctx).ok).toBe(false);
    expect(town).toEqual(before);
    expect(s.inventory.ink).toBe(TUNING.city.completeReward.ink);
    expect(s.growth.xp).toBe(XP.cityRestored);
    expect(s.growth.points).toBe(MILESTONES.cityRestored);
  });

  it('prevents the ink faction from repairing an altar or taking the reward', () => {
    const s = residentWorld('w', 1);
    cityStates(s, 'c', SKEL);
    const town = s.cities.get('c')!;
    town.altarGuards = ALTAR_CAPTURED;
    s.infectedAt = { scene: { kind: 'city', id: 'c' }, x: 5, y: 2, z: 5 };
    expect(applyPatch(s, { kind: 'restoreAltar', city: 'c' }, ctx).ok).toBe(false);
    expect(town.completed).toBe(false);
    town.completed = true;
    expect(applyPatch(s, { kind: 'complete', city: 'c' }, ctx).ok).toBe(false);
    expect(s.inventory.glider).toBe(false);
    expect(s.growth.xp).toBe(0);
  });
});

describe('combat rules', () => {
  const GUARDED: CitySkeleton = {
    ...SKEL,
    monsters: [
      { type: 0, x: 200, z: 100, chunk: 1 },
      { type: 1, x: 202, z: 102, chunk: 1 },
    ],
  };
  const g: PatchContext = { ...ctx, cityOf: (id) => (id === 'c' ? GUARDED : null) };

  it('requires the street and altar guards to fall before a village can be liberated', () => {
    const s = residentWorld('w', 1);
    const repair = { kind: 'restoreAltar', city: 'c' } as const;
    const guard = { kind: 'defeatAltarGuard', city: 'c', guard: 0 } as const;
    expect(applyPatch(s, guard, g).ok).toBe(false);
    expect(applyPatch(s, repair, g).ok).toBe(false);
    expect(applyPatch(s, { kind: 'defeat', city: 'c', monster: 0 }, g).ok).toBe(true);
    expect(applyPatch(s, guard, g).ok).toBe(true);
    expect(applyPatch(s, repair, g).ok).toBe(false);
    for (const index of [1, 2]) expect(applyPatch(s, { ...guard, guard: index }, g).ok).toBe(true);
    expect(s.cities.get('c')!.completed).toBe(false);
    expect(applyPatch(s, repair, g).ok).toBe(true);
    expect(s.cities.get('c')!.completed).toBe(true);
  });

  it('pays ink once per defeated monster', () => {
    const s = residentWorld('w', 1);
    expect(applyPatch(s, { kind: 'defeat', city: 'c', monster: 1 }, g).ok).toBe(true);
    expect(s.inventory.ink).toBe(ENEMIES[1]!.ink);
    expect(applyPatch(s, { kind: 'defeat', city: 'c', monster: 1 }, g).ok).toBe(false);
    expect(applyPatch(s, { kind: 'defeat', city: 'c', monster: 7 }, g).ok).toBe(false);
    expect(s.inventory.ink).toBe(ENEMIES[1]!.ink);
  });

  it('drops a share of ink on death and gives it back once', () => {
    const s = residentWorld('w', 1);
    s.inventory.ink = 41;
    applyPatch(s, { kind: 'death', scene: { kind: 'city', id: 'c' }, x: 1, y: 0, z: 2 }, ctx);
    const lost = Math.floor(41 * TUNING.combat.deathInkShare);
    expect(s.inventory.ink).toBe(41 - lost);
    expect(s.drop).toMatchObject({ x: 1, z: 2, ink: lost });
    const back = deserializeWorld(serializeWorld(s));
    expect(back.drop).toEqual(s.drop);
    expect(applyPatch(s, { kind: 'recover' }, ctx).ok).toBe(true);
    expect(s.inventory.ink).toBe(41);
    expect(applyPatch(s, { kind: 'recover' }, ctx).ok).toBe(false);
  });

  it('dying again replaces the old drop', () => {
    const s = residentWorld('w', 1);
    s.inventory.ink = 20;
    applyPatch(s, { kind: 'death', scene: { kind: 'wild' }, x: 0, y: 0, z: 0 }, ctx);
    applyPatch(s, { kind: 'death', scene: { kind: 'wild' }, x: 5, y: 0, z: 5 }, ctx);
    expect(s.drop).toMatchObject({ x: 5, z: 5, ink: 5 });
    expect(s.inventory.ink).toBe(5);
  });

  it('resets defeat flags without changing surface state when strongholds move', () => {
    const s = residentWorld('w', 1);
    cityStates(s, 'c', GUARDED).states[0] = MINGLAN_SURFACE;
    applyPatch(s, { kind: 'defeat', city: 'c', monster: 0 }, g);
    const moved = { ...GUARDED, monsters: [{ type: 0, x: 1, z: 1, chunk: 0 }] };
    const r = cityStates(s, 'c', moved);
    expect(r.reset).toBe(false);
    expect(r.states[0]).toBe(MINGLAN_SURFACE);
    expect([...r.defeated]).toEqual([0]);
  });
});

describe('wilderness hunting', () => {
  it('pays once for ordinary monsters and replenishes only well guards', () => {
    const s = residentWorld('w', 1);
    expect(applyPatch(s, { kind: 'hunt', monster: WILD.id }, ctx).ok).toBe(true);
    expect(s.inventory.ink).toBe(ENEMIES[0]!.ink);
    expect(applyPatch(s, { kind: 'hunt', monster: WILD.id }, ctx).ok).toBe(false);
    expect(applyPatch(s, { kind: 'hunt', monster: WELL_GUARD.id }, ctx).ok).toBe(true);
    expect(applyPatch(s, { kind: 'hunt', monster: WELL_GUARD.id }, ctx).ok).toBe(false);
    s.clock += TUNING.combat.wildRespawnSeconds;
    expect(applyPatch(s, { kind: 'hunt', monster: WILD.id }, ctx).ok).toBe(false);
    expect(applyPatch(s, { kind: 'hunt', monster: WELL_GUARD.id }, ctx).ok).toBe(true);
    expect(s.inventory.ink).toBe(3 * ENEMIES[0]!.ink);
    expect(applyPatch(s, { kind: 'hunt', monster: 'nowhere' }, ctx).ok).toBe(false);
  });

  it('keeps fresh kills in the save and drops ones that came back', () => {
    const s = residentWorld('w', 1);
    applyPatch(s, { kind: 'hunt', monster: WILD.id }, ctx);
    applyPatch(s, { kind: 'hunt', monster: WELL_GUARD.id }, ctx);
    expect(deserializeWorld(serializeWorld(s)).hunted).toEqual(s.hunted);
    s.clock = TUNING.combat.wildRespawnSeconds + 1;
    expect(deserializeWorld(serializeWorld(s)).hunted).toEqual(new Map([[WILD.id, 0]]));
  });
});

describe('growth', () => {
  it('levels follow the experience table', () => {
    expect(levelOf(0)).toBe(1);
    expect(levelOf(LEVEL_XP[1]! - 1)).toBe(1);
    expect(levelOf(LEVEL_XP[1]!)).toBe(2);
    expect(levelOf(1e9)).toBe(LEVEL_XP.length);
  });

  it('awards monster experience once per defeat', () => {
    const s = residentWorld('w', 1);
    const hunt = { kind: 'hunt', monster: WILD.id } as const;
    expect(applyPatch(s, hunt, ctx).ok).toBe(true);
    expect(applyPatch(s, hunt, ctx).ok).toBe(false);
    expect(s.growth.xp).toBe(XP.monster);
  });

  it('spends points on attributes that change stats, with armour reducing damage', () => {
    const s = residentWorld('w', 1);
    expect(applyPatch(s, { kind: 'assign', attr: 'health' }, ctx).ok).toBe(false);
    s.growth.points = 2;
    const base = stats(s.growth);
    applyPatch(s, { kind: 'assign', attr: 'health' }, ctx);
    applyPatch(s, { kind: 'assign', attr: 'armor' }, ctx);
    const after = stats(s.growth);
    expect(after.maxHp).toBeGreaterThan(base.maxHp);
    expect(afterArmor(100, after)).toBeLessThan(100);
    expect(afterArmor(100, base)).toBe(100);
    expect(s.growth.points).toBe(0);
    expect(deserializeWorld(serializeWorld(s)).growth).toEqual(s.growth);
  });
});

describe('ruins', () => {
  it('rewards exploration once per site without collecting items or unlocking colours', () => {
    const s = residentWorld('w', 1);
    const before = structuredClone(s.inventory);
    for (const ruin of [RUIN.id, OTHER_RUIN.id]) {
      expect(applyPatch(s, { kind: 'discover', ruin }, ctx).ok).toBe(true);
      expect(applyPatch(s, { kind: 'discover', ruin }, ctx).ok).toBe(false);
    }
    expect(s.growth.xp).toBe(2 * XP.ruinFound);
    expect(s.growth.points).toBe(0);
    expect(s.growth.milestones).toEqual([]);
    expect(s.inventory).toEqual(before);
    expect(s).not.toHaveProperty('unlocked');
    expect(deserializeWorld(serializeWorld(s)).discovered).toEqual([RUIN.id, OTHER_RUIN.id]);
  });
});

describe('ink marks', () => {
  it('places up to three free marks and lets the player reclaim a slot', () => {
    const s = residentWorld('w', 1);
    const before = structuredClone(s.inventory);
    expect(TUNING.marks.max).toBe(3);
    for (let i = 0; i < TUNING.marks.max; i++)
      expect(applyPatch(s, { kind: 'mark', x: i, y: 0, z: 0 }, ctx).ok).toBe(true);
    expect(applyPatch(s, { kind: 'mark', x: 9, y: 0, z: 0 }, ctx).ok).toBe(false);
    expect(s.inventory).toEqual(before);
    const id = s.marks[0]!.id;
    expect(applyPatch(s, { kind: 'unmark', id }, ctx).ok).toBe(true);
    expect(applyPatch(s, { kind: 'mark', x: 9, y: 0, z: 0 }, ctx).ok).toBe(true);
    expect(new Set(s.marks.map((m) => m.id)).size).toBe(TUNING.marks.max);
    const back = deserializeWorld(serializeWorld(s));
    expect(back.marks).toEqual(s.marks);
    expect(back.nextMark).toBe(s.nextMark);
  });
});

describe('weapon unlocks', () => {
  it('start with the rifle and unlock the rest by growth', () => {
    const s = residentWorld('w', 1);
    expect(s.inventory.weapons).toEqual(['rifle']);
    expect(unlockWeapons(s)).toEqual([]);
    s.growth.xp = LEVEL_XP[1]!;
    expect(unlockWeapons(s)).toEqual(['katana']);
    s.growth.xp = LEVEL_XP[2]!; // level 3
    expect(unlockWeapons(s)).toEqual(['sniper']);
    cityStates(s, 'x', SKEL); // a city entered but not restored
    expect(unlockWeapons(s)).toEqual([]);
    s.cities.get('x')!.completed = true;
    expect(unlockWeapons(s).sort()).toEqual(['launcher', 'staff']);
    expect(unlockWeapons(s)).toEqual([]);
    expect(deserializeWorld(serializeWorld(s)).inventory.weapons).toEqual(s.inventory.weapons);
  });
});
