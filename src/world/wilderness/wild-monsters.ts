// Monsters roaming the wilderness. Where they are is a pure function of (seed, chunk, how
// drained the land is), so the host can re-derive any monster from its id to validate a kill.
// Restoring the nearby city makes the land colourful again and the monsters stop appearing.
// A chunk with a seeping ink well also has its guards (see ink-wells.ts).
import { WILD_MODELS } from '@/content/wild-models';
import { enemyIndex } from '@/content/enemies';
import { TUNING } from '@/content/tuning';
import { hashAt, unit } from '../math/hash';
import { type Wilderness, WATER_LEVEL } from './generator';
import { influenceOf, saturationAt } from './drain';
import { inkWellInChunk, wellGuards } from './ink-wells';
import { pathsOf } from './paths';

export interface WildMonster {
  /** `<cx>,<cz>:<k>`; stable across sessions for the same land. */
  readonly id: string;
  readonly type: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const ATTEMPTS = 10;
const wildCreatures = [
  'rat',
  'snake',
  'snake-angry',
  'spider',
  'wasp',
  'star-mote',
  'star-orb',
  'star-wing',
  'star-brute',
] as const;

function creatureType(seed: number, cx: number, cz: number, slot: number): number {
  const roll = hashAt(seed, 'wild-creature', cx, cz, slot);
  if (unit(hashAt(seed, 'wild-model-pack', cx, cz, slot)) < 0.45)
    return enemyIndex(WILD_MODELS[roll % WILD_MODELS.length]!.key);
  return enemyIndex(wildCreatures[roll % wildCreatures.length]!);
}

/** How many monsters a chunk holds at this saturation (0 grey .. 1 full colour). */
export function wildMonsterCount(seed: number, cx: number, cz: number, saturation: number): number {
  const W = TUNING.combat.wild;
  const [lo, hi] = saturation < W.drainedBelow ? W.drained : saturation < W.greyBelow ? W.grey : [0, 0];
  return 2 * (lo + Math.floor(unit(hashAt(seed, 'wild-count', cx, cz)) * (hi - lo + 1)));
}

/** A chunk's monsters, its ink well's guards among them (unless the well is `cleansed`). */
export function wildMonstersInChunk(
  w: Wilderness,
  cx: number,
  cz: number,
  saturation: number,
  cleansed = false,
): WildMonster[] {
  const size = TUNING.world.chunkSize;
  const cell = TUNING.world.cellSize;
  const n = size / cell;
  const count = wildMonsterCount(w.seed, cx, cz, saturation);
  const out: WildMonster[] = [];
  for (let k = 0; k < count; k++) {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const h = hashAt(w.seed, 'wild-monster', cx, cz, k, attempt);
      const x = cx * size + ((h % n) + 0.5) * cell;
      const z = cz * size + (((h >>> 8) % n) + 0.5) * cell;
      const y = w.heightAt(x, z);
      if (y <= WATER_LEVEL + 0.5) continue;
      if (Math.hypot(x, z) < 60) continue; // leave the spawn area calm
      if (w.townAt(x, z, TUNING.structures.townClearance)) continue;
      const giant =
        k === 0 &&
        saturation < TUNING.combat.wild.drainedBelow &&
        unit(hashAt(w.seed, 'wild-giant', cx, cz)) < TUNING.combat.giantChance.wild;
      // its own hash for the kind: `h` shifted down is too few bits for `unit` (that made every
      // wild monster a spitter)
      const kind = unit(hashAt(w.seed, 'wild-kind', cx, cz, k));
      const type = giant
        ? enemyIndex('giant')
        : kind < TUNING.combat.spitterChance
          ? enemyIndex('spitter')
          : kind <
              TUNING.combat.spitterChance + (1 - TUNING.combat.spitterChance) * TUNING.combat.weaselChance
            ? enemyIndex('weasel')
            : kind >= 1 - TUNING.combat.wildFrogChance
              ? enemyIndex('frog')
              : kind >= 1 - TUNING.combat.wildFrogChance - TUNING.combat.wildCreatureChance
                ? creatureType(w.seed, cx, cz, k)
                : enemyIndex('blot');
      out.push({ id: `${cx},${cz}:${k}`, type, x, y, z });
      break;
    }
  }
  const well = inkWellInChunk(w, cx, cz);
  if (well) out.push(...wellGuards(w, well, saturation, cleansed));
  // Occasional packs in remote, colourful wilderness. Restored village outskirts and
  // the opening meadow stay safe; these slots never collide with ordinary/well guards.
  if (
    !cleansed &&
    saturation >= TUNING.combat.wild.greyBelow &&
    unit(hashAt(w.seed, 'remote-pack', cx, cz)) < 0.44
  ) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const h = hashAt(w.seed, 'remote-pack-home', cx, cz, attempt);
      const x = cx * size + 20 + unit(h) * (size - 40);
      const z = cz * size + 20 + unit(hashAt(h, 'z')) * (size - 40);
      if (Math.hypot(x - size / 2, z - size / 2) < 260 || w.townAt(x, z, TUNING.drain.outerRadius + 40))
        continue;
      if (pathsOf(w).edgeDistance(x, z) < 18 || w.heightAt(x, z) < WATER_LEVEL + 1) continue;
      for (let k = 0; k < 2 + (h % 2); k++) {
        const px = x + Math.sin(k * 2.4) * 4,
          pz = z + Math.cos(k * 2.4) * 4;
        const y = w.heightAt(px, pz);
        if (y < WATER_LEVEL + 1 || Math.abs(y - w.heightAt(x, z)) > 1.5) continue;
        const type = enemyIndex((['blot', 'weasel', 'spider'] as const)[h % 3]!);
        out.push({ id: `${cx},${cz}:${100 + k}`, type, x: px, y, z: pz });
      }
      break;
    }
  }
  return out;
}

/** Look a wilderness monster up by id at the given saturation, or null. */
export function wildMonsterById(w: Wilderness, id: string, saturation: number): WildMonster | null {
  const m = /^(-?\d+),(-?\d+):(\d+)$/.exec(id);
  if (!m) return null;
  return wildMonstersInChunk(w, Number(m[1]), Number(m[2]), saturation).find((x) => x.id === id) ?? null;
}

/** An established occupation keeps its guards even if a nearby town is restored. */
export function occupiedMonsterById(w: Wilderness, id: string): WildMonster | null {
  return wildMonsterById(w, id, 0) ?? wildMonsterById(w, id, 1);
}

/** Saturation at a chunk's centre, from the progress of the cities around it. */
export function chunkSaturation(
  w: Wilderness,
  cx: number,
  cz: number,
  progressOf: (cityId: string) => number,
): number {
  const size = TUNING.world.chunkSize;
  const x = (cx + 0.5) * size;
  const z = (cz + 0.5) * size;
  const cities = w.entrancesNear(x, z, 1).map((e) => influenceOf(e, progressOf(e.cityId)));
  return saturationAt(x, z, cities);
}
