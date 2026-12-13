import type { Direction, PlanetSurface, SurfacePoint } from './surface';

// Half the circumference is split into bands about 244 m wide. Each band has
// fewer cells towards the poles so a check-in covers a similar distance there.
const BANDS = 8192;
const TAU = 2 * Math.PI;
const latitudeOf = (band: number, bands: number) => (band / bands - 0.5) * Math.PI;
const columnsIn = (band: number, bands: number) =>
  Math.max(1, Math.round(2 * bands * Math.cos(latitudeOf(band, bands))));

function cellOf(n: Direction, bands: number): number {
  const latitude = Math.atan2(n.y, Math.hypot(n.x, n.z));
  const band = Math.round((latitude / Math.PI + 0.5) * bands);
  const columns = columnsIn(band, bands);
  const lon = Math.atan2(n.x, n.z);
  const column = (Math.round((lon / TAU) * columns) + columns) % columns;
  return band * (2 * bands) + column;
}

export function recordFootprint(visited: Set<number>, planet: PlanetSurface, at: SurfacePoint): boolean {
  if (!Number.isFinite(at.x) || !Number.isFinite(at.z) || !planet.valid(at.x, at.z)) return false;
  const cell = cellOf(planet.direction(at.x, at.z), BANDS);
  if (visited.has(cell)) return false;
  visited.add(cell);
  return true;
}

export function hasFootprint(visited: ReadonlySet<number>, planet: PlanetSurface, at: SurfacePoint): boolean {
  return visited.has(cellOf(planet.direction(at.x, at.z), BANDS));
}

export function validFootprint(id: unknown): id is number {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) return false;
  const band = Math.floor(id / (2 * BANDS));
  return band <= BANDS && id % (2 * BANDS) < columnsIn(band, BANDS);
}

export function footprintDirection(id: number): Direction {
  const band = Math.floor(id / (2 * BANDS));
  const lat = latitudeOf(band, BANDS);
  const lon = ((id % (2 * BANDS)) / columnsIn(band, BANDS)) * TAU;
  const ring = Math.cos(lat);
  return { x: ring * Math.sin(lon), y: Math.sin(lat), z: ring * Math.cos(lon) };
}

/** Nearby stamps share a light at planet scale but keep their individual positions when inspected. */
export function footprintGroups(visited: ReadonlySet<number>): Map<number, Direction[]> {
  const groups = new Map<number, Direction[]>();
  for (const cell of visited) {
    const n = footprintDirection(cell);
    const key = cellOf(n, 256);
    const group = groups.get(key);
    if (group) group.push(n);
    else groups.set(key, [n]);
  }
  return groups;
}
