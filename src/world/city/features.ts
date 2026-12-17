// Guards and households use independent deterministic random streams.
import { TUNING } from '@/content/tuning';
import { enemyIndex } from '@/content/enemies';
import { RESIDENT_NAMES } from '@/content/names';

const BLOT = enemyIndex('blot');
const SPITTER = enemyIndex('spitter');
import { hashInts } from '../math/hash';
import { Rng } from '../math/rng';
import type { SurfaceInfo } from './surfaces';

export interface StrongholdMonster {
  /** Index into ENEMIES. */
  readonly type: number;
  readonly x: number;
  readonly z: number;
  readonly chunk: number;
}

export interface ResidentHome {
  readonly building: number;
  readonly chunk: number;
  readonly name: string;
}

/** The parts of a city that saves and patches are checked against. */
export interface CitySkeleton {
  /** Blocks per side. */
  readonly chunks: number;
  /** Where the city stands (see CityLayout). Saved flags are matched in the city's own metres,
   * so moving a city keeps its progress. */
  readonly ox?: number;
  readonly oz?: number;
  readonly surfaces: readonly SurfaceInfo[];
  /** Reserved plots keep household assignments stable across versions. */
  readonly centralPlots?: readonly number[];
  /** Street guards grouped by district. */
  readonly monsters: readonly StrongholdMonster[];
  readonly residents: readonly ResidentHome[];
  /** Set when the guard list was cut to the settlement's population: the fingerprint of the
   * longer list older saves recorded, so their defeat flags carry over (state.ts cityStates). */
  readonly legacyMonsterFingerprint?: number;
}

interface FeatureInput {
  readonly seed: number;
  readonly n: number;
  /** Blocks per side. */
  readonly chunks: number;
  readonly cell: number;
  readonly roads: Uint8Array;
  /** Street cells over water are bridges and cannot be used as guard posts. */
  readonly water?: Uint8Array;
  readonly surfaces: readonly SurfaceInfo[];
  readonly buildings: readonly {
    readonly id: number;
    readonly x: number;
    readonly z: number;
    readonly hd: number;
    readonly angle: number;
    readonly roof: number;
  }[];
  readonly spawn: { readonly x: number; readonly z: number };
}

export function placeFeatures(c: FeatureInput): Omit<CitySkeleton, 'surfaces' | 'chunks'> {
  const { n, cell, roads } = c;
  const side = c.chunks;
  const chunkCells = n / side;
  const chunkOfCell = (ix: number, iz: number): number =>
    Math.min(side - 1, Math.floor(iz / chunkCells)) * side + Math.min(side - 1, Math.floor(ix / chunkCells));

  // Keep the original cell order so saved guard indices continue to match.
  const roadCells: number[][] = Array.from({ length: side * side }, () => []);
  for (let iz = 2; iz < n - 2; iz++)
    for (let ix = 2; ix < n - 2; ix++)
      if (roads[iz * n + ix] !== 0 && !c.water?.[iz * n + ix])
        roadCells[chunkOfCell(ix, iz)]!.push(iz * n + ix);

  // Keep the central plot of each block out of the household pool so that
  // resident IDs, homes and saved family relationships stay stable in existing worlds.
  const per = (n * cell) / side;
  const centralPlots = new Set<number>();
  for (let chunk = 0; chunk < side * side; chunk++) {
    const ccx = ((chunk % side) + 0.5) * per;
    const ccz = (Math.floor(chunk / side) + 0.5) * per;
    let best: number | undefined;
    let bestD = Infinity;
    for (const b of c.buildings) {
      if (c.surfaces[b.roof]!.chunk !== chunk) continue;
      const door = doorFront(b, 1.6);
      const d = Math.hypot(door.x - ccx, door.z - ccz);
      if (d < bestD) {
        bestD = d;
        best = b.id;
      }
    }
    if (best !== undefined) centralPlots.add(best);
  }
  // strongholds: their own stream again, so changing monster tuning moves nothing else
  const mrng = new Rng(hashInts(c.seed, 0xe11e));
  const [lo, hi] =
    side <= TUNING.city.firstCityChunks ? TUNING.combat.stronghold.first : TUNING.combat.stronghold.other;
  const monsters: StrongholdMonster[] = [];
  roadCells.forEach((cells, chunk) => {
    if (!cells.length) return;
    const count = mrng.int(lo, hi);
    // gather around one post so a stronghold reads as a group
    const post = cells[Math.floor(mrng.next() * cells.length)]!;
    const near = cells
      .map((i) => ({ i, d: Math.hypot((i % n) - (post % n), Math.floor(i / n) - Math.floor(post / n)) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, Math.max(count * 3, 6));
    for (let k = 0; k < count; k++) {
      const i = near[Math.floor(mrng.next() * near.length)]!.i;
      monsters.push({
        type: mrng.chance(TUNING.combat.spitterChance) ? SPITTER : BLOT,
        x: ((i % n) + 0.5) * cell,
        z: (Math.floor(i / n) + 0.5) * cell,
        chunk,
      });
    }
  });
  // Preserve the original garrison slots outside the entry district.
  const spawnChunk = chunkOfCell(Math.floor(c.spawn.x / cell), Math.floor(c.spawn.z / cell));
  const residentsRng = new Rng(hashInts(c.seed, 0x5e95));
  const residents: ResidentHome[] = [];
  for (let chunk = 0; chunk < side * side; chunk++) {
    const homes = c.buildings.filter(
      (b) => c.surfaces[b.roof]!.chunk === chunk && !centralPlots.has(b.id),
    );
    const want = residentsRng.int(1, 2);
    for (let k = 0; k < want && homes.length; k++) {
      const b = homes.splice(Math.floor(residentsRng.next() * homes.length), 1)[0]!;
      // Keep the stream aligned with existing worlds so the same people live in the same homes.
      for (let draw = 0; draw < 4; draw++) residentsRng.next();
      residents.push({ building: b.id, chunk, name: residentsRng.pick(RESIDENT_NAMES) });
    }
  }
  // Saved defeat bits address the original guards by index. Keep that prefix and fill
  // the remaining population with infected villagers on distinct, dry street cells.
  const guards = monsters.filter((m) => m.chunk !== spawnChunk);
  const strongholds = guards.length;
  const density = new Rng(hashInts(c.seed, 0x7ede));
  const houses = c.buildings.length;
  const targetGuards = density.int(houses, Math.floor(houses * 1.5));
  const occupied = new Set(guards.map((m) => Math.floor(m.z / cell) * n + Math.floor(m.x / cell)));
  const streets = roadCells.flatMap((cells, chunk) => {
    if (side > 1 && chunk === spawnChunk) return [];
    return cells.filter(
      (i) =>
        !occupied.has(i) &&
        Math.hypot(((i % n) + 0.5) * cell - c.spawn.x, (Math.floor(i / n) + 0.5) * cell - c.spawn.z) > 12,
    );
  });
  // How many people live here (or, occupied, have been taken by the ink): a fixed range by
  // size, not a multiple of the houses, which made a five-block town a city of a thousand.
  // Its own stream, so the rest of the layout is unchanged; lists are only ever cut short,
  // so everyone kept has the index (and so the id and saved state) they had before.
  const tiers = TUNING.city.settlements;
  const [few, many] = tiers.population[
    (tiers.small as readonly number[]).includes(side) ? 'small' : (tiers.medium as readonly number[]).includes(side) ? 'medium' : 'town'];
  const capacity = new Rng(hashInts(c.seed, 0x9091)).int(few, many);
  guards.length = Math.min(guards.length, targetGuards);
  while (guards.length < targetGuards && streets.length) {
    const k = density.int(0, streets.length - 1);
    const i = streets[k]!;
    streets[k] = streets[streets.length - 1]!;
    streets.pop();
    const ix = i % n,
      iz = Math.floor(i / n);
    guards.push({
      x: (ix + 0.5) * cell,
      z: (iz + 0.5) * cell,
      chunk: chunkOfCell(ix, iz),
      type: density.chance(TUNING.combat.spitterChance) ? SPITTER : BLOT,
    });
  }

  // Populate households in rounds so people share houses without crowding a single doorway.
  const families = new Rng(hashInts(c.seed, 0x721c));
  const originalResidents = families.int(Math.ceil(houses * 1.2), Math.floor(houses * 2.1));
  // The households first settled in each block stay, whatever the cap.
  const targetResidents = Math.max(residents.length, Math.min(originalResidents + Math.ceil(houses * 0.5), capacity));
  const occupiedHomes = new Set(residents.map((r) => r.building));
  let homes = c.buildings.filter((b) => !centralPlots.has(b.id));
  if (!homes.length) homes = [...c.buildings];
  let available = homes.filter((b) => !occupiedHomes.has(b.id));
  while (residents.length < targetResidents) {
    if (!available.length) available = [...homes];
    const k = families.int(0, available.length - 1);
    const b = available[k]!;
    available[k] = available[available.length - 1]!;
    available.pop();
    residents.push({ building: b.id, chunk: c.surfaces[b.roof]!.chunk, name: families.pick(RESIDENT_NAMES) });
  }
  // Each block keeps its own stronghold; the extra street guards are what the cap removes.
  const kept = Math.max(strongholds, Math.min(guards.length, capacity));
  if (kept >= guards.length) return { centralPlots: [...centralPlots], monsters: guards, residents };
  const legacyMonsterFingerprint = monsterFingerprint(guards);
  return { centralPlots: [...centralPlots], monsters: guards.slice(0, kept), residents, legacyMonsterFingerprint };
}

/** A point `out` metres in front of a building's door (the middle of its front, which faces
 * (sin angle, cos angle)). */
export function doorFront(
  b: { readonly x: number; readonly z: number; readonly hd: number; readonly angle: number },
  out: number,
): { x: number; z: number } {
  return { x: b.x + Math.sin(b.angle) * (b.hd + out), z: b.z + Math.cos(b.angle) * (b.hd + out) };
}

/** Identifies a monster list so saved defeat flags are dropped when strongholds move. */
export function monsterFingerprint(monsters: readonly StrongholdMonster[], ox = 0, oz = 0): number {
  let f = hashInts(0xe11e, monsters.length);
  for (const m of monsters) f = hashInts(f, m.type, Math.round((m.x - ox) * 10), Math.round((m.z - oz) * 10));
  return f;
}

/** Monsters of a block's stronghold that are still standing. */
export function standingMonsters(skel: CitySkeleton, defeated: Uint8Array, chunk: number): number[] {
  return skel.monsters.flatMap((m, i) => (m.chunk === chunk && !defeated[i] ? [i] : []));
}
