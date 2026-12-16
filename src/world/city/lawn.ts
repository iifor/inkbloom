import { color } from '@/content/palette';
import { onCathedralPlot, PLINTH_FRONT, STAIR_TREAD } from './cathedral';
import type { CityLayout } from './layout';
import { villageGroundEdge } from './outline';
import { villageFields } from './fields';

/** Where a town is paved (its streets' strips and the square), a metre to a cell, with half a
 * metre to spare; worked out once a town. */
const paving = new WeakMap<CityLayout, Uint8Array>();
function pavingOf(l: CityLayout): Uint8Array {
  let grid = paving.get(l);
  if (grid) return grid;
  const side = l.n * l.cell;
  grid = new Uint8Array(side * side);
  const stamp = (cx: number, cz: number, r: number, inside: (x: number, z: number) => boolean): void => {
    for (let z = Math.max(0, Math.floor(cz - r)); z <= Math.min(side - 1, Math.ceil(cz + r)); z++)
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(side - 1, Math.ceil(cx + r)); x++)
        if (inside(x + 0.5, z + 0.5)) grid![z * side + x] = 1;
  };
  for (const st of l.streets) {
    const half = st.width / 2 + 0.5;
    for (let k = 0; k + 1 < st.points.length; k++) {
      const a = st.points[k]!;
      const b = st.points[k + 1]!;
      const ax = a.x - l.ox,
        az = a.z - l.oz,
        bx = b.x - l.ox,
        bz = b.z - l.oz;
      const dx = bx - ax, dz = bz - az;
      const len2 = dx ** 2 + dz ** 2 || 1;
      // Sweep along the major axis. Only the narrow band around the segment can
      // be paved; a diagonal road must not scan its entire bounding rectangle.
      const alongX = Math.abs(dx) >= Math.abs(dz);
      const aMajor = alongX ? ax : az, bMajor = alongX ? bx : bz;
      const aMinor = alongX ? az : ax, bMinor = alongX ? bz : bx;
      const majorDelta = bMajor - aMajor, minorDelta = bMinor - aMinor;
      const band = majorDelta ? half * Math.hypot(dx, dz) / Math.abs(majorDelta) : half;
      const lo = Math.max(0, Math.floor(Math.min(aMajor, bMajor) - half));
      const hi = Math.min(side - 1, Math.ceil(Math.max(aMajor, bMajor) + half));
      for (let major = lo; major <= hi; major++) {
        const centre = aMinor + (majorDelta ? (major + 0.5 - aMajor) * minorDelta / majorDelta : 0);
        // A spare cell makes the bounds conservative at floating-point seams.
        const from = Math.max(0, Math.floor(Math.max(Math.min(aMinor, bMinor) - half, centre - band - 1)));
        const to = Math.min(side - 1, Math.ceil(Math.min(Math.max(aMinor, bMinor) + half, centre + band + 1)));
        for (let minor = from; minor <= to; minor++) {
          const ix = alongX ? major : minor, iz = alongX ? minor : major;
          const x = ix + 0.5, z = iz + 0.5;
          const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
          if (Math.hypot(x - ax - t * dx, z - az - t * dz) < half) grid[iz * side + ix] = 1;
        }
      }
    }
  }
  const sq = l.square;
  const h = l.cathedral;
  if (h) {
    const radius = Math.hypot(7.5 * h.scale + 1, PLINTH_FRONT * h.scale + h.steps * STAIR_TREAD + 1);
    stamp(h.x - l.ox, h.z - l.oz, radius, (x, z) =>
      onCathedralPlot(h, { x: x + l.ox, z: z + l.oz }, .83));
  }
  for (const f of villageFields(l)) {
    const x=f.x-l.ox, z=f.z-l.oz;
    stamp(x,z,f.length/2+1.8,(px,pz)=>Math.abs(px-x)<f.rows*0.6+0.9 && Math.abs(pz-z)<f.length/2+1.4);
  }
  stamp(
    sq.x - l.ox,
    sq.z - l.oz,
    sq.r + 1,
    (x, z) => Math.hypot(x - (sq.x - l.ox), z - (sq.z - l.oz)) < sq.r + 0.5,
  );
  paving.set(l, grid);
  return grid;
}
/** Yard colours that are lawn. */
const GRASSY = new Set([color('grass'), color('green')]);
/** -1 paving, house, water or outside; 0 bare yard; 1 grass. */
export function villageLawnKind(l: CityLayout, px: number, pz: number): -1 | 0 | 1 {
  const paved = pavingOf(l);
  const ix = Math.floor((px - l.ox) / l.cell);
  const iz = Math.floor((pz - l.oz) / l.cell);
  if (ix < 0 || iz < 0 || ix >= l.n || iz >= l.n) return -1;
  const i = iz * l.n + ix;
  if (l.buildingOf[i] || l.water[i]) return -1;
  const side = l.n * l.cell;
  const mx = Math.floor(px - l.ox);
  const mz = Math.floor(pz - l.oz);
  if (paved[mz * side + mx]) return -1;
  const s = l.groundOf[i]!;
  return s < 0 || GRASSY.has(l.surfaces[s]!.color) || villageGroundEdge(l, s, px, pz) > 0.5 ? 1 : 0;
}
