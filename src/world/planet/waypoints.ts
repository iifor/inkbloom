import { CONTINENTS } from './geography';
import { CHARTS } from './surface';
import type { Wilderness } from '../wilderness/generator';
import { WATER_LEVEL } from '../wilderness/water-level';
import { hasFootprint } from './footprints';

interface Waypoint {
  id: string;
  name: string;
  continent: string;
  x: number;
  y: number;
  z: number;
}

const names = [
  ['中央平原', '东北河谷', '西北丘陵', '东南半岛'],
  ['山麓', '东部高地', '西南山径'],
  ['西北岛', '中央岛', '东南岛', '东北岛', '西南岛', '南岛', '北岛'],
  ['中央旱原', '西北绿洲外缘', '东南旱原'],
] as const;
const cache = new WeakMap<Wilderness, readonly Waypoint[]>();
const coastCache = new WeakMap<Wilderness, Waypoint | null>();

/** Find a dry shelf beside the tidal inlet north of the starting valley. */
export function coastalGate(world: Wilderness): Waypoint | null {
  if (coastCache.has(world)) return coastCache.get(world)!;
  const planet = world.planet;
  if (!planet) return null;
  for (let z = -7200; z >= -14400; z -= 300) {
    for (let x = -2600; x <= 3200; x += 30) {
      const shore = planet.shore(x, z);
      if (shore < 35 || shore > 120) continue;
      const seaX = [x - 155, x + 155].find(candidate => planet.shore(candidate, z) < -45);
      if (seaX === undefined || world.terrainHeightAt(seaX, z) >= WATER_LEVEL) continue;
      const y = world.terrainHeightAt(x, z);
      const rim = [-3, 3].flatMap(dx => [-3, 3].map(dz => world.terrainHeightAt(x + dx, z + dz)));
      const floor = Math.min(y, ...rim);
      const top = Math.max(y, ...rim);
      if (floor < WATER_LEVEL + 0.35 || top - floor > 0.24 || world.townAt(x, z, 75)) continue;
      const point = { id: 'waypoint-coastal-gate', name: '洄禾 · 海边传送阵', continent: CONTINENTS[0].name, x, y: top, z };
      coastCache.set(world, point);
      return point;
    }
  }
  coastCache.set(world, null);
  return null;
}

export function planetWaypoints(world: Wilderness): readonly Waypoint[] {
  const cached = cache.get(world);
  if (cached) return cached;
  const result: Waypoint[] = [];
  const planet = world.planet;
  if (!planet) return result;
  const coastal = coastalGate(world);
  if (coastal) result.push(coastal);

  CONTINENTS.forEach((region, face) => {
    const chart = CHARTS[face]!;
    region.lobes.forEach(([east, south, width, length, angle], index) => {
      // Sample inside each lobe so separate islands get their own destinations.
      for (const r of [0, 0.18, 0.36, 0.54, 0.72]) {
        const steps = r === 0 ? 1 : 8;
        for (let i = 0; i < steps; i++) {
          const theta = (2 * Math.PI * i) / steps;
          const u = r * width * Math.cos(theta);
          const v = r * length * Math.sin(theta);
          const x = chart.x + (east + u * Math.cos(angle) - v * Math.sin(angle)) * planet.radius;
          const z = chart.z + (south + u * Math.sin(angle) + v * Math.cos(angle)) * planet.radius;
          if (planet.region(x, z)?.name !== region.name) continue;
          const y = world.terrainHeightAt(x, z);
          if (y < WATER_LEVEL + 1 || y > 65) continue;
          const heights = [y, ...[-6, 6].flatMap(d => [world.terrainHeightAt(x + d, z), world.terrainHeightAt(x, z + d)])];
          const relief = Math.max(...heights) - Math.min(...heights);
          if (Math.min(...heights) < WATER_LEVEL + 0.5 || relief > 2) continue;
          if (world.townAt(x, z, 75)) continue;
          result.push({ id: `waypoint-${face}-${index}`, name: `${region.name} · ${names[face]![index]}`, continent: region.name, x, y, z });
          return;
        }
      }
    });
  });
  cache.set(world, result);
  return result;
}

export function waypointVisited(world: Wilderness, explored: ReadonlySet<number>, point: Waypoint): boolean {
  return !!world.planet && hasFootprint(explored, world.planet, point);
}
