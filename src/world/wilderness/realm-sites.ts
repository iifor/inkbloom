import { TUNING } from '@/content/tuning';
import { RUINS } from '@/content/templates';
import { hashAt, hashInts, unit } from '../math/hash';
import { StepCache } from '../math/steps';
import { isDesert, waterKindAt } from './ecology-rules';
import { WATER_LEVEL, type Wilderness } from './generator';
import { ruinInCell } from './ruins';

export type RealmKind = 0 | 1 | 2;
export type RealmSite = {
  readonly id: string;
  readonly variant: RealmKind;
  readonly seed: number;
  readonly x: number;
  readonly z: number;
  readonly landmark: string;
  readonly ruinId?: string;
};
const size = TUNING.world.chunkSize;
const span = size * TUNING.structures.ruinGrid;

// Keep the old settlement and ruin generation untouched. One survey supplies both
// the village's clue and the streaming chunk, even when they run concurrently.
export function isDeepWell(seed: number) {
  return (hashAt(seed, 'deep-well') & 7) === 0;
}

const offsets = [
  [4, 0],
  [-4, 0],
  [0, 4],
  [0, -4],
] as const;
function candidate(w: Wilderness, x: number, z: number) {
  const y = w.terrainHeightAt(x, z);
  if (y <= WATER_LEVEL + 0.65 || w.townAt(x, z, 36) || Math.hypot(x - size / 2, z - size / 2) < 95) return;
  let peak = y,
    base = y,
    water = 0;
  for (const [dx, dz] of offsets) {
    if (Math.abs(w.terrainHeightAt(x + dx, z + dz) - y) > 1.38) return;
    const n = w.terrainHeightAt(x + dx * 6, z + dz * 6);
    if (n < WATER_LEVEL - 0.18 && waterKindAt(w, x + dx * 6, z + dz * 6) === 'fresh') water++;
    peak = Math.max(peak, n);
    base = Math.min(base, n);
  }
  const dry = isDesert(w, x, z);
  if (water && waterKindAt(w, x, z) === 'fresh' && y < WATER_LEVEL + 4.8 && !dry)
    return {
      variant: 2,
      landmark: water >= 3 ? '湖心小岛' : w.climate(x, z).moisture > 0.15 ? '林间水岸' : '河湖岸边',
      score: 3 + water * 0.33,
    } as const;
  if (peak - y >= 4.2 && peak > 9)
    return {
      variant: 0,
      landmark: base < y - 3 ? '峡谷石径' : '山腰岩壁',
      score: 2.8 + Math.min(1, (peak - y) / 13),
    } as const;
  if (y > 16 && peak - y < 0.75 && y - base > 3.2)
    return { variant: 1, landmark: '山顶残台', score: 2.5 } as const;
  if (dry) return { variant: 1, landmark: '荒漠石门', score: 2.3 } as const;
  if (y > 13 && peak - base > 3.4) return { variant: 0, landmark: '山间石径', score: 2.6 } as const;
}

function* survey(w: Wilderness, gx: number, gz: number): Generator<void, RealmSite | null> {
  const id = gx + ',' + gz;
  const key = hashAt(w.seed, 'realm-region', gx, gz);
  const ruin = ruinInCell(w, gx, gz);
  let best: RealmSite | null = null,
    score = 0;
  if (ruin) {
    const template = RUINS[ruin.template]!;
    best = {
      id,
      variant: 1,
      seed: ruin.seed,
      x: ruin.x,
      z: ruin.z,
      landmark: template.name,
      ruinId: ruin.id,
    };
    score =
      template.shape === 'shrine' || template.shape === 'steles' || isDesert(w, ruin.x, ruin.z) ? 4.35 : 2.35;
    yield;
  }
  // Jittered strata prevent a single cluster of samples in a corner. Keep
  // the collision adjustment and the entire gateway inside the owning chunk.
  const grid = TUNING.structures.ruinGrid;
  for (let i = 0; i < grid * grid; i++) {
    const seed = hashInts(key, i);
    const axis = (cell: number, n: number, h: number) =>
      cell * span + n * size + 16 + Math.floor((unit(h) * (size - 32)) / 4) * 4;
    const x = axis(gx, i % grid, seed),
      z = axis(gz, Math.floor(i / grid), hashInts(seed, 1));
    if (!ruin || Math.hypot(x - ruin.x, z - ruin.z) > 36) {
      const spot = candidate(w, x, z);
      if (spot) {
        const rank = spot.score + unit(hashInts(seed, 2)) * 0.95;
        if (rank > score) {
          score = rank;
          best = { id, variant: spot.variant, seed, x, z, landmark: spot.landmark };
        }
      }
    }
    yield;
  }
  return best;
}

export class RealmAtlas {
  private readonly cells = new StepCache<string, RealmSite | null>();
  constructor(private readonly world: Wilderness) {}
  cell(gx: number, gz: number) {
    return this.cells.prepare(gx + ',' + gz, () => survey(this.world, gx, gz));
  }
  *chunk(cx: number, cz: number) {
    const grid = TUNING.structures.ruinGrid;
    const site = yield* this.cell(Math.floor(cx / grid), Math.floor(cz / grid));
    return site && Math.floor(site.x / size) === cx && Math.floor(site.z / size) === cz ? site : null;
  }
  // Return the closest known example of each landscape, nearest first.
  *clues(x: number, z: number, blocked: ReadonlySet<string>): Generator<void, RealmSite[]> {
    const gx = Math.floor(x / span),
      gz = Math.floor(z / span);
    const nearest = new Map<RealmKind, RealmSite>();
    const distance = (s: RealmSite) => Math.hypot(s.x - x, s.z - z);
    for (let radius = 0; radius <= 3; radius++) {
      for (let j = -radius; j <= radius; j++)
        for (let k = -radius; k <= radius; k++) {
          if (Math.max(Math.abs(j), Math.abs(k)) !== radius) continue;
          const site = yield* this.cell(gx + j, gz + k);
          if (!site || blocked.has(site.id)) continue;
          const previous = nearest.get(site.variant);
          if (!previous || distance(site) < distance(previous)) nearest.set(site.variant, site);
        }
      if (
        radius >= 1 &&
        nearest.size === 3 &&
        [...nearest.values()].every((s) => distance(s) <= radius * span)
      )
        break;
    }
    return [...nearest.values()].sort((a, b) => distance(a) - distance(b));
  }
}
