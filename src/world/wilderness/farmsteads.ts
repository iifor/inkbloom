import { TUNING } from '@/content/tuning';
import { hashAt, hashInts, unit } from '../math/hash';
import { startsPeaceful } from '../city/origin';
import { type Wilderness, townDistance, WATER_LEVEL } from './generator';
import { isDesert, rareException, treelineAt } from './ecology-rules';
import { pathsOf } from './paths';

export interface FarmBuilding {
  x: number;
  z: number;
  hw: number;
  hd: number;
  foot: number;
  base: number;
  height: number;
  barn: boolean;
  residents: number;
}

export const OUTSKIRTS_RANGE = 180;

export interface Farmstead {
  /** End of the walk from the yard gate to a nearby trail, in world Z. */
  approachZ?: number;
  /** Original village of displaced households. Peaceful outlying farms stay occupied. */
  refugeFor?: string;
  x: number;
  z: number;
  hw: number;
  hd: number;
  front: 1 | -1;
  stoneWall: boolean;
  seed: number;
  buildings: readonly FarmBuilding[];
}

const SIZE = TUNING.world.chunkSize;
const CELL = TUNING.world.cellSize;
const GRID = 3;

export function farmsteadInChunk(
  w: Wilderness,
  cx: number,
  cz: number,
  obstacles: readonly { x: number; z: number; room: number }[],
  isPeaceful = (id: string) => startsPeaceful(w.seed, id),
): Farmstead | null {
  if (w.terrainVersion < 4) return null;
  // Preserve the original farm plots. Extra households use a separate stream around towns.
  const region = hashAt(w.seed, 'farmstead', Math.floor(cx / GRID), Math.floor(cz / GRID));
  const original =
    unit(region) < 0.85 &&
    ((cx % GRID) + GRID) % GRID === hashInts(region, 1) % GRID &&
    ((cz % GRID) + GRID) % GRID === hashInts(region, 2) % GRID;
  const h = original ? region : hashAt(w.seed, 'refuge-homes', cx, cz);
  const centreX = (cx + 0.5) * SIZE,
    centreZ = (cz + 0.5) * SIZE;
  const towns = w.entrancesNear(centreX, centreZ, 1);
  function nearbyVillage(x: number, z: number) {
    let nearest,
      distance = OUTSKIRTS_RANGE;
    for (const town of towns) {
      const d = townDistance(town, x, z);
      if (d < distance) {
        nearest = town;
        distance = d;
      }
    }
    return nearest;
  }
  if (
    !original &&
    (unit(h) > 0.65 || !towns.some((t) => townDistance(t, centreX, centreZ) < OUTSKIRTS_RANGE + SIZE / 2))
  )
    return null;
  const roll = unit(hashInts(h, 3));
  const paths = pathsOf(w);
  for (let i = 0; i < 12; i++) {
    const spot = hashInts(h, 10 + i);
    const x = cx * SIZE + 32 + unit(spot) * (SIZE - 64);
    const z = cz * SIZE + 32 + unit(hashInts(spot, 1)) * (SIZE - 64);
    const nearest = nearbyVillage(x, z);
    const refuge = !!nearest && !isPeaceful(nearest.cityId);
    if (!original && (!nearest || (!refuge && unit(h) >= 0.12))) continue;
    const count = original ? (roll < 0.52 ? 1 : roll < 0.85 ? 2 : 3) : refuge ? (roll < 0.6 ? 2 : 3) : 1;
    const hw = count === 1 ? 9 : 14;
    const hd = count === 3 ? 13 : 10;
    if (Math.hypot(x - SIZE / 2, z - SIZE / 2) < 155 || w.townAt(x, z, 43)) continue;
    if (
      obstacles.some(
        (o) =>
          Math.hypot(Math.max(0, Math.abs(x - o.x) - hw), Math.max(0, Math.abs(z - o.z) - hd)) < o.room + 1,
      )
    )
      continue;
    const front = paths.edgeDistance(x, z + hd + 5) <= paths.edgeDistance(x, z - hd - 5) ? 1 : -1;
    const yard = groundRange(w, x, z, hw + 2, hd + 2);
    if (yard.low < WATER_LEVEL + 0.65 || yard.high - yard.low > 2.1) continue;
    // Keep farms out of arid deserts and snowy peaks (allow <=0.8% rare oasis/alpine hermitage).
    const desert = isDesert(w, x, z, 0.45);
    const harshClimate = desert || yard.high > treelineAt(w, x, z) - 4;
    if (harshClimate && !rareException(w.seed, 'farm-harsh', x, z, 0.008)) continue;
    // From v10 a river's damp corridor is the desert's farmland; dunes get no farms at all.
    if (desert && w.terrainVersion >= 10) continue;
    // In planet worlds, non-refuge farms belong near roads or settlements (<=0.8% remote exception).
    if (
      w.planet &&
      !nearest &&
      paths.edgeDistance(x, z) > 95 &&
      !towns.some((t) => townDistance(t, x, z) < 480) &&
      !rareException(w.seed, 'farm-remote', x, z, 0.008)
    )
      continue;
    let clear = true;
    for (let dx = -hw; dx <= hw && clear; dx += 2)
      for (let dz = -hd; dz <= hd && clear; dz += 2) clear = paths.edgeDistance(x + dx, z + dz) > 3;
    if (!clear) continue;
    const plans =
      count === 1
        ? [[0, -2, 4.2, 3.1]]
        : [
            [-6, -4.5, 4, 3],
            [6, -4, 3.4, 2.8],
          ];
    if (count === 3) plans.push([7.5, 6, 2.8, 2.45]);
    // Not every farm is laid out the same way: some are mirrored, and each building stands
    // a little off the plan (by less than half the gap between any two of them).
    const varied = w.terrainVersion >= 9;
    const mirror = varied && hashInts(h, 60) % 2 ? -1 : 1;
    const buildings = plans.map(([dx, dz, width, depth], index): FarmBuilding => {
      const bx = x + mirror * dx! + (varied ? (unit(hashInts(h, 61, index)) - 0.5) * 2 : 0);
      const bz = z + (dz! + (varied ? (unit(hashInts(h, 62, index)) - 0.5) * 1.6 : 0)) * front;
      const range = groundRange(w, bx, bz, width! + 0.25, depth! + 0.25);
      return {
        x: bx,
        z: bz,
        hw: width!,
        hd: depth!,
        foot: range.low - 0.14,
        base: range.high + 0.08,
        height: (index === 2 ? 2.8 : 3.25) + unit(hashInts(h, 40 + index)) * 0.65,
        barn: original && index === 1,
        residents: original && index === 1 ? 0 : 2 + (hashInts(h, 50, index) % 2),
      };
    });
    if (buildings.some((b) => b.base - b.foot > 1.05)) continue;
    const gate = z + front * hd;
    let approachZ: number | undefined;
    // Keep the approach within the same streamed chunk. Only lay it if it reaches dry road.
    if (paths.edgeDistance(x, gate) <= 16) {
      let previous = w.heightAt(x, gate);
      for (let d = 1; d <= 16; d++) {
        const pz = gate + front * d, ground = w.heightAt(x, pz);
        if (ground < WATER_LEVEL + 0.25 || Math.abs(ground - previous) > 0.45 ||
          obstacles.some(o => Math.hypot(x - o.x, pz - o.z) < o.room + 1)) break;
        if (paths.edgeDistance(x, pz) <= -0.15 && !paths.bridgeAt(x, pz)) {
          approachZ = pz;
          break;
        }
        previous = ground;
      }
    }
    return {
      approachZ,
      refugeFor: refuge ? nearest!.cityId : undefined,
      x,
      z,
      hw,
      hd,
      front,
      stoneWall: unit(hashInts(h, 4)) < 0.45,
      seed: h,
      buildings,
    };
  }
  return null;
}

export function onFarmApproach(yard: Farmstead, x: number, z: number, margin: number): boolean {
  if (yard.approachZ === undefined || Math.abs(x - yard.x) > margin) return false;
  const gate = yard.z + yard.front * yard.hd;
  return z >= Math.min(gate, yard.approachZ) - margin && z <= Math.max(gate, yard.approachZ) + margin;
}

/** Include all grid corners of the terrain triangles that touch the footprint. */
function groundRange(w: Wilderness, x: number, z: number, hw: number, hd: number) {
  let low = Infinity;
  let high = -Infinity;
  for (let gx = Math.floor((x - hw) / CELL) * CELL; gx <= Math.ceil((x + hw) / CELL) * CELL; gx += CELL)
    for (let gz = Math.floor((z - hd) / CELL) * CELL; gz <= Math.ceil((z + hd) / CELL) * CELL; gz += CELL) {
      const y = w.heightAt(gx, gz);
      low = Math.min(low, y);
      high = Math.max(high, y);
    }
  return { low, high };
}
