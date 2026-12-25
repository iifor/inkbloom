// Everything about a world that is saved. Generated content (terrain, city skeletons) is not
// here because it is recomputed from the seed. Change this file only together with a bump of
// SAVE_VERSION and a note in docs/EXTENDING.md.
import { validTravelLeg, type TravelLeg } from './wilderness/travellers';
import { TUNING } from '@/content/tuning';
import { wellOfGuard } from './wilderness/ink-wells';
import { WEAPONS } from '@/content/weapons';
import { XUANMO_SURFACE, MINGLAN_SURFACE, surfaceFingerprint } from './city/surfaces';
import { peacefulChanceForSeed, startsPeaceful } from './city/origin';
import { type Growth, createGrowth, validGrowth } from './progression';
import { type CitySkeleton, monsterFingerprint } from './city/features';

import { TERRAIN_VERSION, type TerrainVersion } from './wilderness/terrain-version';
import { PLANET_CIRCUMFERENCE, PlanetSurface } from './planet/surface';
import { recordFootprint, validFootprint } from './planet/footprints';

import { type PlayerInfection, type InkSite, type InfectedPerson, validInkSite } from './infection';
import { type WildOccupation, validOccupation, wildId, occupationAmount } from './wilderness/occupation';

import { validInkPool, type InkPool } from './infection';
import { validCounterattack, type Counterattack } from './counterattack';
export const SAVE_VERSION = 21;
export interface RescueHome { city: string; since: number }

/** A place in the open world: what saves and shared changes may name. */
export type SceneRef = { readonly kind: 'wild' } | { readonly kind: 'city'; readonly id: string };
/** Where a player is: the open world, or the arena, an instance with coordinates of its own. */
export type PlaceRef = SceneRef | { readonly kind: 'arena' };

export interface Inventory {
  ink: number;
  /** The paper plane, earned by restoring a first city. */
  glider: boolean;
  /** Weapon keys owned, in the order they were earned. */
  weapons: string[];
}

/** A teleport mark planted in the wilderness. */
export interface InkMark {
  id: string;
  x: number;
  y: number;
  z: number;
}

export interface PlayerSave {
  scene: SceneRef;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface WorldState {
  readonly version: typeof SAVE_VERSION;
  readonly id: string;
  readonly seed: number;
  /** The chance that an ordinary village begins peaceful in this world. */
  readonly peacefulVillageChance: number;
  readonly terrainVersion: TerrainVersion;
  readonly circumference?: number;
  name: string;
  inventory: Inventory;
  /** Per-city surface states, created when a city is first entered. */
  cities: Map<string, CitySave>;
  travellerMemorySince: number;
  travellerLegs: Map<string, TravelLeg>;
  /** Pre-v4 towns retain the original 2/5-block footprints across clients and workers. */
  legacyTowns: string[];
  player: PlayerSave | null;
  /** Elapsed play time. Cooldowns pause while the world is closed. */
  clock: number;
  /** Extra environment seconds accumulated by time acceleration; never used for cooldowns. */
  calendarOffset: number;
  /** A new player observes until baptism or entry into a seeping well. */
  observing: boolean;
  infectedAt: PlayerInfection | null;
  infectedPeople: Map<string, InfectedPerson>;
  inkAreas: Map<string, InkSite>;
  inkPools: Map<string, InkPool>;
  rescueHomes: Map<string, RescueHome>;
  wildOccupations: Map<string, WildOccupation>;
  /** At most one drop at a time; dying again loses the old one. */
  drop: InkDrop | null;
  /** Wilderness monster id -> clock time it was defeated. */
  hunted: Map<string, number>;
  /** Ink well id -> clock time it was cleansed (for good: it never seeps again). */
  cleansed: Map<string, number>;
  heldWells: Set<string>;
  /** `${well}:${guard}` -> clock time that well guard (a person, not a monster) fell. The dead
   * stay dead; the post is filled by someone sent from the villages after `wells.relief`. */
  garrisonLosses: Map<string, number>;
  growth: Growth;
  /** Ruins already found, by id. */
  discovered: string[];
  /** Planet surface cells visited by this player in this world. */
  explored: Set<number>;
  marks: InkMark[];
  /** Counter for mark ids. */
  nextMark: number;
}

export interface CitySave {
  counterattack?: Counterattack;
  /** surfaceFingerprint of the skeleton the states belong to; null for v1 saves. */
  fingerprint: number | null;
  states: Uint8Array;
  /** Reclaimed through the altar. Naturally peaceful villages track their own origin. */
  completed: boolean;
  /** World play time of the first restoration, shared by all returning households. */
  restoredAt: number | null;
  /** Naturally unpolluted, not a restoration by the player. False for existing v1/v2 towns. */
  peaceful: boolean;
  /** monsterFingerprint of the stronghold list `defeated` belongs to. */
  monsterFingerprint: number | null;
  /** 1 per stronghold monster already defeated. */
  defeated: Uint8Array;
  /** Bit per defeated altar garrison guard; separate from the unchanged street-guard list. */
  altarGuards?: number;
}

/** Ink dropped on death, waiting where the player fell. */
export interface InkDrop {
  scene: SceneRef;
  x: number;
  y: number;
  z: number;
  ink: number;
}

export function createWorldState(id: string, seed: number, name = '新世界'): WorldState {
  return {
    version: SAVE_VERSION,
    terrainVersion: TERRAIN_VERSION,
    circumference: PLANET_CIRCUMFERENCE,
    id,
    seed,
    peacefulVillageChance: peacefulChanceForSeed(seed),
    name,
    inventory: {
      ink: 0,
      glider: false,
      weapons: WEAPONS.filter((w) => w.unlock.kind === 'start').map((w) => w.key),
    },
    cities: new Map(),
    travellerMemorySince: 0,
    travellerLegs: new Map(),
    legacyTowns: [],
    player: null,
    clock: 0,
    calendarOffset: 0,
    observing: true,
    infectedAt: null,
    infectedPeople: new Map(),
    inkAreas: new Map(),
    inkPools: new Map(),
    rescueHomes: new Map(),
    wildOccupations: new Map(),
    drop: null,
    hunted: new Map(),
    cleansed: new Map(),
    heldWells: new Set(),
    garrisonLosses: new Map(),
    growth: createGrowth(),
    discovered: [],
    explored: new Set(),
    marks: [],
    nextMark: 1,
  };
}

/** A geometry change rebuilds presentation data without changing village ownership. */
export function cityStates(
  state: WorldState,
  cityId: string,
  skel: CitySkeleton,
): {
  states: Uint8Array;
  defeated: Uint8Array;
  reset: boolean;
} {
  const fingerprint = surfaceFingerprint(skel.surfaces);
  const monsterFp = monsterFingerprint(skel.monsters, skel.ox, skel.oz);
  let saved = state.cities.get(cityId);
  let reset = false;
  if (saved) {
    // v1 saves carry no fingerprint: adopt them when the surface count still matches
    if (saved.fingerprint === null && saved.states.length === skel.surfaces.length)
      saved.fingerprint = fingerprint;
    if (saved.fingerprint !== fingerprint || saved.states.length !== skel.surfaces.length) {
      saved.fingerprint = fingerprint;
      saved.states = new Uint8Array(skel.surfaces.length).fill(saved.peaceful || saved.completed ? MINGLAN_SURFACE : XUANMO_SURFACE);
      reset = true;
    }
  } else {
    const peaceful = peacefulVillage(state, cityId);
    saved = {
      fingerprint,
      states: new Uint8Array(skel.surfaces.length).fill(peaceful ? MINGLAN_SURFACE : 0),
      completed: false,
      restoredAt: null,
      peaceful,
      monsterFingerprint: monsterFp,
      defeated: new Uint8Array(skel.monsters.length).fill(peaceful ? 1 : 0),
      altarGuards: 0,
    };
    state.cities.set(cityId, saved);
  }
  if (saved.monsterFingerprint !== monsterFp) {
    const previous = saved.defeated;
    const defeated = new Uint8Array(skel.monsters.length).fill(saved.peaceful || saved.completed ? 1 : 0);
    if (previous.length > defeated.length && saved.monsterFingerprint === skel.legacyMonsterFingerprint) {
      // The guard list was cut to the town's population: the guards kept are the first ones.
      defeated.set(previous.subarray(0, defeated.length));
    } else if (
      previous.length < defeated.length &&
      saved.monsterFingerprint ===
        monsterFingerprint(skel.monsters.slice(0, previous.length), skel.ox, skel.oz)
    ) {
      defeated.set(previous);
      const cleared = new Set(skel.monsters.slice(0, previous.length).map((m) => m.chunk));
      for (let i = 0; i < previous.length; i++) if (!previous[i]) cleared.delete(skel.monsters[i]!.chunk);
      for (let i = previous.length; i < defeated.length; i++)
        defeated[i] =
          saved.peaceful ||
          saved.completed ||
          cleared.has(skel.monsters[i]!.chunk)
            ? 1
            : 0;
    }
    saved.monsterFingerprint = monsterFp;
    saved.defeated = defeated;
  }
  return {
    states: saved.states,
    defeated: saved.defeated,
    reset,
  };
}

export const GARRISON_POST = /^w-?\d+_-?\d+:\d{1,2}$/;
export const garrisonPost = (well: string, guard: number): string => `${well}:${guard}`;

/** Whether the person at a held well's post (`garrisonPost`) is there: never fell, or has
 * since been replaced by someone sent from the villages. */
export function wellGuardStanding(state: Pick<WorldState, 'garrisonLosses' | 'clock'>, post: string): boolean {
  const t = state.garrisonLosses.get(post);
  return t === undefined || state.clock - t >= TUNING.combat.wells.relief;
}

/** Whether a defeated wilderness monster has come back. Well guards return on a fixed timer;
 * others only as `returnDelay` allows (see `wildReturnDelay`), and never without it. */
export function wildMonsterBack(state: WorldState, id: string, returnDelay?: (id: string) => number | null): boolean {
  if (state.rescueHomes.has('wild:' + id)) return false;
  const t = state.hunted.get(id);
  if (t === undefined) return true;
  if (wellOfGuard(id)) return state.clock - t >= TUNING.combat.wildRespawnSeconds;
  const delay = returnDelay?.(id);
  return delay != null && state.clock - t >= delay;
}

/** A saved origin takes precedence, including an old village's explicit non-peaceful origin. */
export function peacefulVillage(state: WorldState, cityId: string): boolean {
  return state.cities.get(cityId)?.peaceful ?? startsPeaceful(state.seed, cityId, state.peacefulVillageChance);
}

/** Village control is independent of building materials and visual effects. */
export function savedProgress(state: WorldState, cityId: string): number {
  return state.cities.get(cityId)?.completed || peacefulVillage(state, cityId) ? 1 : 0;
}

// ---- serialisation ----------------------------------------------------------------------

interface WorldJson {
  terrainVersion?: TerrainVersion;
  circumference?: number;
  legacyTowns?: string[];
  version: number;
  id: string;
  seed: number;
  peacefulVillageChance?: number;
  name: string;
  inventory: Inventory;
  /** v1 stored only base64 states. Later versions include ownership and guards. */
  cities: Record<
    string,
    | {
        f: number;
        s: string;
        c?: 1;
        restoredAt?: number;
        p?: 1;
        mf?: number;
        d?: string;
        ag?: number;
        ca?: Counterattack;
      }
    | string
  >;
  player: PlayerSave | null;
  clock?: number;
  calendarOffset?: number;
  travellerMemorySince?: number;
  travellerLegs?: Record<string, TravelLeg>;
  drop?: InkDrop | null;
  observing?: boolean;
  infectedAt?: PlayerInfection | null;
  infectedPeople?: Record<string, InfectedPerson>;
  inkAreas?: Record<string, InkSite>;
  inkPools?: Record<string, InkPool>;
  rescueHomes?: Record<string, RescueHome>;
  wildOccupations?: Record<string, WildOccupation>;
  hunted?: Record<string, number>;
  cleansed?: Record<string, number>;
  heldWells?: string[];
  garrisonLosses?: Record<string, number>;
  growth?: Growth;
  discovered?: string[];
  explored?: number[];
  marks?: InkMark[];
  nextMark?: number;
}

const toBase64 = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s);
};
const fromBase64 = (text: string): Uint8Array => {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};

export function serializeWorld(state: WorldState): string {
  const json: WorldJson = {
    version: state.version,
    terrainVersion: state.terrainVersion,
    circumference: state.circumference,
    id: state.id,
    seed: state.seed,
    peacefulVillageChance: state.peacefulVillageChance,
    name: state.name,
    inventory: state.inventory,
    cities: Object.fromEntries(
      [...state.cities].map(([k, v]) =>
        v.fingerprint === null
          ? [k, toBase64(v.states)]
          : [
              k,
              {
                f: v.fingerprint,
                s: toBase64(v.states),
                ...(v.completed ? { c: 1 as const, restoredAt: v.restoredAt ?? state.clock } : {}),
                ...(v.peaceful ? { p: 1 as const } : {}),
                ...(v.monsterFingerprint === null
                  ? {}
                  : { mf: v.monsterFingerprint, d: toBase64(v.defeated) }),
                ...(v.altarGuards ? { ag: v.altarGuards } : {}),
                ...(v.counterattack ? { ca: v.counterattack } : {}),
              },
            ],
      ),
    ),
    travellerMemorySince: state.travellerMemorySince,
    travellerLegs: state.travellerLegs.size ? Object.fromEntries(state.travellerLegs) : undefined,
    legacyTowns: state.legacyTowns,
    player: state.player,
    clock: state.clock,
    calendarOffset: state.calendarOffset,
    drop: state.drop,
    observing: state.observing,
    infectedAt: state.infectedAt,
    infectedPeople: Object.fromEntries(state.infectedPeople),
    inkAreas: Object.fromEntries(state.inkAreas),
    inkPools: Object.fromEntries(state.inkPools),
    rescueHomes: Object.fromEntries(state.rescueHomes),
    wildOccupations: Object.fromEntries([...state.wildOccupations].filter(([, a]) =>
      a.clearedAt === undefined || occupationAmount(a, state.clock) > 0)),
    hunted: Object.fromEntries([...state.hunted].filter(([id]) => !wildMonsterBack(state, id))),
    ...(state.heldWells.size ? { heldWells: [...state.heldWells] } : {}),
    ...(state.garrisonLosses.size ? { garrisonLosses: Object.fromEntries([...state.garrisonLosses]
      .filter(([key]) => !wellGuardStanding(state, key))) } : {}),
    cleansed: Object.fromEntries(state.cleansed),
    growth: state.growth,
    discovered: state.discovered,
    explored: state.explored.size ? [...state.explored] : undefined,
    marks: state.marks,
    nextMark: state.nextMark,
  };
  return JSON.stringify(json);
}

export class SaveError extends Error {}

export function deserializeWorld(text: string): WorldState {
  let json: WorldJson;
  try {
    json = JSON.parse(text) as WorldJson;
  } catch (e) {
    throw new SaveError(`存档不是有效的 JSON：${(e as Error).message}`);
  }
  if (
    json.version !== 1 &&
    json.version !== 2 &&
    json.version !== 3 &&
    json.version !== 4 &&
    json.version !== 5 &&
    json.version !== 6 &&
    json.version !== 7 &&
    json.version !== 8 &&
    json.version !== 9 &&
    json.version !== 10 &&
    json.version !== 11 &&
    json.version !== 12 &&
    json.version !== 13 &&
    json.version !== 14 &&
    json.version !== 15 &&
    json.version !== 16 &&
    json.version !== 17 &&
    json.version !== 18 &&
    json.version !== 19 &&
    json.version !== 20 &&
    json.version !== SAVE_VERSION
  )
    throw new SaveError(`不支持的存档版本 ${json.version}`);
  if (json.version >= 6 && ![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].some((version) => version === json.terrainVersion))
    throw new SaveError(`不支持的地形版本 ${json.terrainVersion}`);
  const hasPlanet = (json.terrainVersion ?? 0) >= 7;
  if (hasPlanet && json.circumference !== PLANET_CIRCUMFERENCE)
    throw new SaveError('不支持的星球周长');
  if (typeof json.id !== 'string' || !Number.isInteger(json.seed))
    throw new SaveError('存档缺少世界编号或种子');
  const clock = Number.isFinite(json.clock) ? Math.max(0, json.clock!) : 0;
  const chance = json.peacefulVillageChance;
  const peacefulVillageChance = json.version < 19
    ? TUNING.city.legacyPeacefulChance
    : typeof chance === 'number' && chance >= 0 && chance <= 1
      ? chance
      : peacefulChanceForSeed(json.seed);
  const explored = new Set(Array.isArray(json.explored) ? json.explored.filter(validFootprint) : []);
  const marks = (json.marks ?? []).filter(
    (m) => typeof m?.id === 'string' && [m.x, m.y, m.z].every(Number.isFinite),
  );
  if (json.version === 16 && hasPlanet) {
    // These are known stops. Shared towns and the route between stops are not personal history.
    const planet = new PlanetSurface(json.circumference);
    if (json.player) recordFootprint(explored, planet, json.player);
    for (const mark of marks) recordFootprint(explored, planet, mark);
  }
  return {
    version: SAVE_VERSION,
    terrainVersion: json.version < 6 ? 1 : json.terrainVersion!,
    ...(hasPlanet ? { circumference: json.circumference } : {}),
    id: json.id,
    legacyTowns:
      json.version < 4
        ? Object.keys(json.cities ?? {})
        : (json.legacyTowns ?? []).filter((id) => typeof id === 'string'),
    seed: json.seed,
    peacefulVillageChance,
    name: String(json.name ?? '世界'),
    inventory: {
      ink: Math.max(0, Math.floor(json.inventory?.ink ?? 0)),
      glider: json.inventory?.glider === true,
      weapons: (json.inventory?.weapons ?? ['rifle']).filter((k) => WEAPONS.some((w) => w.key === k)),
    },
    travellerMemorySince:
      json.version >= 10 && Number.isFinite(json.travellerMemorySince)
        ? Math.max(0, Math.min(clock, json.travellerMemorySince!))
        : clock,
    travellerLegs: new Map(Object.entries(json.travellerLegs ?? {}).filter(([, v]) => validTravelLeg(v))),
    cities: new Map(
      Object.entries(json.cities ?? {}).map(([k, v]): [string, CitySave] =>
        typeof v === 'string'
          ? [
              k,
              {
                fingerprint: null,
                states: fromBase64(v).fill(XUANMO_SURFACE),
                completed: false,
                restoredAt: null,
                peaceful: false,
                monsterFingerprint: null,
                defeated: new Uint8Array(),
              },
            ]
          : [
              k,
              {
                fingerprint: Number.isInteger(v.f) ? v.f : null,
                // Old per-surface values cannot override village ownership.
                states: fromBase64(v.s).fill(v.c === 1 || (json.version >= 3 && v.p === 1) ? MINGLAN_SURFACE : XUANMO_SURFACE),
                completed: v.c === 1,
                restoredAt:
                  v.c === 1 ? (Number.isFinite(v.restoredAt) ? Math.max(0, v.restoredAt!) : clock) : null,
                peaceful: json.version >= 3 && v.p === 1,
                monsterFingerprint: Number.isInteger(v.mf) ? v.mf! : null,
                defeated: v.d ? fromBase64(v.d) : new Uint8Array(),
                altarGuards: Number.isInteger(v.ag) && v.ag! >= 0 && v.ag! <= 7 ? v.ag : 0,
                ...(validCounterattack(v.ca) ? { counterattack: { ...v.ca } } : {}),
              },
            ],
      ),
    ),
    player: json.player ?? null,
    clock,
    calendarOffset: Number.isFinite(json.calendarOffset) ? Math.max(0, json.calendarOffset!) : 0,
    growth: validGrowth(json.growth),
    discovered: (json.discovered ?? []).filter((d) => typeof d === 'string'),
    explored,
    marks,
    nextMark: Number.isInteger(json.nextMark) ? json.nextMark! : 1,
    observing: json.observing === true && !validInkSite(json.infectedAt),
    infectedAt: validInkSite(json.infectedAt) ? json.infectedAt : null,
    infectedPeople: new Map(Object.entries(json.infectedPeople ?? {}).filter(([,v]) => validInkSite(v)).map(([id, v]) => [id, v.defeated && !v.lost && v.returnedAt === undefined ? { ...v, returnedAt: clock } : v])),
    inkAreas: new Map(Object.entries(json.inkAreas ?? {}).filter(([,v]) => validInkSite(v))),
    inkPools: new Map(Object.entries(json.inkPools ?? {}).filter(([, p]) => validInkPool(p))),
    rescueHomes: new Map(Object.entries(json.rescueHomes ?? {}).filter(([, v]) => v && typeof v.city === "string" && Number.isFinite(v.since))),
    wildOccupations: new Map(Object.entries(json.wildOccupations ?? {}).filter(([id, v]) => wildId(id) && validOccupation(v))),
    hunted: new Map(
      Object.entries(json.hunted ?? {}).filter((e): e is [string, number] => Number.isFinite(e[1])),
    ),
    heldWells: new Set((Array.isArray(json.heldWells) ? json.heldWells : []).filter(id => /^w-?\d+_-?\d+$/.test(id))),
    garrisonLosses: new Map(Object.entries(json.garrisonLosses ?? {})
      .filter((e): e is [string, number] => GARRISON_POST.test(e[0]) && Number.isFinite(e[1]))),
    cleansed: new Map(
      Object.entries(json.cleansed ?? {}).filter((e): e is [string, number] => Number.isFinite(e[1])),
    ),
    drop:
      json.drop && [json.drop.x, json.drop.y, json.drop.z, json.drop.ink].every(Number.isFinite)
        ? { ...json.drop, ink: Math.max(0, Math.floor(json.drop.ink)) }
        : null,
  };
}
