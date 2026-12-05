// Monsters roaming the wilderness. Where they are is a pure function of (seed, chunk, how
// drained the land is), so the host can re-derive any monster from its id to validate a kill.
// Restoring the nearby city makes the land colourful again and the monsters stop appearing.
// A chunk with a seeping ink well also has its guards (see ink-wells.ts).
import { WILD_MODELS, type WildModelKey } from '@/content/wild-models';
import { enemyIndex } from '@/content/enemies';
import { TUNING } from '@/content/tuning';
import { hashAt, unit } from '../math/hash';
import { type Wilderness, WATER_LEVEL } from './generator';
import { aridityAt, treelineAt } from './ecology-rules';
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

const REGIONAL_WILD_MODELS = {
  desert: [
    'cute/Cactus',
    'big/Cactoro',
    'blob/Cactoro',
    'skeleton/Skeleton_Mage',
    'skeleton/Skeleton_Minion',
    'skeleton/Skeleton_Rogue',
    'skeleton/Skeleton_Warrior',
    'dinosaurs/Trex',
    'dinosaurs/Triceratops',
    'dinosaurs/Velociraptor',
    'dinosaurs/Stegosaurus',
    'dinosaurs/Parasaurolophus',
    'dinosaurs/Apatosaurus',
    'big/Tribal',
    'flying/Tribal',
    'big/Dino',
    'cube/Skeleton',
    'cube/Skeleton_Armor',
    'cube/Goblin',
    'cube/Giant',
    'cyber/Enemy_2Legs',
    'cyber/Enemy_Flying',
    'cyber/Enemy_Large',
  ],
  alpine: [
    'cute/Yeti',
    'big/Yeti',
    'blob/Yeti',
    'cube/Yeti',
    'flying/Goleling',
    'flying/Goleling_Evolved',
    'flying/Dragon',
    'flying/Dragon_Evolved',
    'flying/Ghost',
    'flying/Ghost_Skull',
    'cute/Ghost',
    'cute/Skull',
    'big/Orc',
    'big/Orc_Skull',
    'big/Demon',
    'big/BlueDemon',
    'cute/Demon',
    'cube/Demon',
    'cube/Wizard',
    'flying/Demon',
    'flying/Hywirl',
  ],
  coastal: [
    'big/Fish',
    'blob/Fish',
    'cute/Crab',
    'cute/Cthulhu',
    'flying/Squidle',
    'flying/Glub',
    'flying/Glub_Evolved',
    'flying/Pigeon',
    'blob/Pigeon',
    'big/Birb',
    'blob/Birb',
    'flying/Armabee',
    'flying/Armabee_Evolved',
    'big/Frog',
    'cute/YellowDragon',
    'flying/Alpaking',
    'flying/Alpaking_Evolved',
  ],
  valley: [
    'cute/Mushroom',
    'big/MushroomKing',
    'blob/Mushnub',
    'blob/Mushnub_Evolved',
    'cute/Tree',
    'cute/Bat',
    'cute/Bee',
    'cute/Deer',
    'cute/Pig',
    'cute/Chicken',
    'cute/Panda',
    'cute/GreenDemon',
    'cute/Cyclops',
    'big/Bunny',
    'big/Monkroose',
    'big/Ninja',
    'blob/GreenBlob',
    'blob/GreenSpikyBlob',
    'blob/PinkBlob',
    'blob/Cat',
    'blob/Dog',
    'blob/Chicken',
    'blob/Ninja',
    'blob/Orc',
    'blob/Wizard',
    'outbreak/Zombie_Basic',
    'outbreak/Zombie_Arm',
    'outbreak/Zombie_Chubby',
    'outbreak/Zombie_Ribcage',
    'cube/Zombie',
  ],
} as const satisfies Record<string, readonly WildModelKey[]>;

export function regionalModelKey(w: Wilderness, x: number, z: number, y: number, roll: number): WildModelKey {
  // 88% native continent/biome ecosystem, 12% wandering cross-region variety.
  if (unit(hashAt(w.seed, 'wild-native-monster', roll)) >= 0.88) {
    return WILD_MODELS[roll % WILD_MODELS.length]!.key;
  }
  const region = w.planet?.region(x, z)?.name;
  const shore = w.planet?.shore(x, z) ?? Infinity;
  let pool: readonly WildModelKey[];
  if (aridityAt(w, x, z) >= 0.42 || region === '赭泉') pool = REGIONAL_WILD_MODELS.desert;
  else if (y > treelineAt(w, x, z) - 10 || region === '枕岚') pool = REGIONAL_WILD_MODELS.alpine;
  else if (shore < 160 || region === '落灯') pool = REGIONAL_WILD_MODELS.coastal;
  else pool = REGIONAL_WILD_MODELS.valley;
  return pool[roll % pool.length]!;
}

function creatureType(w: Wilderness, cx: number, cz: number, slot: number, x: number, y: number, z: number): number {
  const roll = hashAt(w.seed, 'wild-creature', cx, cz, slot);
  if (unit(hashAt(w.seed, 'wild-model-pack', cx, cz, slot)) < 0.78)
    return enemyIndex(regionalModelKey(w, x, z, y, roll));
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
      // Amphibious frog monsters only spawn in humid/waterside terrain below snowline, not dry deserts or alpine peaks.
      const frogHabitat =
        aridityAt(w, x, z) < 0.42 &&
        y <= treelineAt(w, x, z) - 6 &&
        (w.climate(x, z).moisture > 0.05 || y < WATER_LEVEL + 5);
      const type = giant
        ? enemyIndex('giant')
        : kind < TUNING.combat.spitterChance
          ? enemyIndex('spitter')
          : kind <
              TUNING.combat.spitterChance + (1 - TUNING.combat.spitterChance) * TUNING.combat.weaselChance
            ? enemyIndex('weasel')
            : kind >= 1 - TUNING.combat.wildFrogChance
              ? frogHabitat
                ? enemyIndex('frog')
                : enemyIndex('weasel')
              : kind >= 1 - TUNING.combat.wildFrogChance - TUNING.combat.wildCreatureChance
                ? creatureType(w, cx, cz, k, x, y, z)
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
        const type =
          unit(hashAt(w.seed, 'remote-pack-3d', cx, cz, k)) < 0.65
            ? enemyIndex(regionalModelKey(w, px, pz, y, hashAt(h, 'pack-model', k)))
            : enemyIndex((['blot', 'weasel', 'spider'] as const)[h % 3]!);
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
