import { TUNING } from '@/content/tuning';
import { Rng } from '../math/rng';
import { CONTINENTS } from '../planet/geography';
import { CHARTS } from '../planet/surface';
import type { Wilderness } from './generator';
import { SPAWN_CENTER } from './spawn-circle';
import { WATER_LEVEL } from './water-level';

/** Choose a personal starting place on the same terrain triangles the player will walk on. */
export function choosePlayerSpawn(
  world: Wilderness,
  seed: number,
  clear: (x: number, feet: number, z: number) => boolean,
) {
  const rng = new Rng(seed);
  const planet = world.planet;
  const face = rng.int(0, CONTINENTS.length - 1);
  const cell = TUNING.world.cellSize;
  const half = cell / 2;
  const spot = (east: number, south: number) => {
    const x = Math.floor(east / cell) * cell + half;
    const z = Math.floor(south / cell) * cell + half;
    if (planet && (!planet.valid(x, z) || planet.shore(x, z) < cell)) return null;
    if (world.townAt(x, z, cell)) return null;
    if (world.terrainHeightAt(x, z) < WATER_LEVEL + 0.5) return null;
    // The whole cell must be dry and gentle, including the first step away from the landing.
    const heights = [
      world.heightAt(x - half, z - half),
      world.heightAt(x + half, z - half),
      world.heightAt(x - half, z + half),
      world.heightAt(x + half, z + half),
    ];
    const low = Math.min(...heights);
    if (!(low >= WATER_LEVEL + 0.5 && Math.max(...heights) - low <= cell * 0.24)) return null;
    const y = world.heightAt(x, z);
    return clear(x, y, z) ? { x, y, z, yaw: rng.range(-Math.PI, Math.PI) } : null;
  };

  for (let attempt = 0; attempt < 24; attempt++) {
    let east: number;
    let south: number;
    if (planet) {
      const lobes = CONTINENTS[face]!.lobes;
      const [cx, cz, width, length] = lobes[rng.int(0, lobes.length - 1)]!;
      const angle = rng.range(0, 2 * Math.PI);
      const radius = Math.sqrt(rng.next()) * Math.min(width, length) * 0.85;
      east = CHARTS[face]!.x + planet.radius * (cx + Math.cos(angle) * radius);
      south = CHARTS[face]!.z + planet.radius * (cz + Math.sin(angle) * radius);
    } else {
      // Older flat worlds have no continent charts.
      east = rng.range(-4800, 4800);
      south = rng.range(-4800, 4800);
    }
    for (const distance of [0, 16, 48, 128]) {
      const angle = rng.range(0, 2 * Math.PI);
      const found = spot(east + Math.cos(angle) * distance, south + Math.sin(angle) * distance);
      if (found) return found;
    }
  }
  // The original raised clearing is a bounded last resort. Check it like any other site.
  for (const dx of [0, -8, 8]) {
    for (const dz of [0, -8, 8]) {
      const found = spot(SPAWN_CENTER + dx, SPAWN_CENTER + dz);
      if (found) return found;
    }
  }
  throw new Error('未找到可以安全落脚的陆地');
}
