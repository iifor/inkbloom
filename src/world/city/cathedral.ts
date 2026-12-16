import type { CityLayout } from './layout';
import { groundAt, WET, type Point } from './site';
import { rectsOverlap } from './houses';
import { hashAt, unit } from '../math/hash';

export const CATHEDRAL_MAX_SCALE = 1.68;
export const STAIR_TREAD = 0.42;
export const STAIR_RISE = 0.24;
export const PLINTH_FRONT = 11.3;
export const STAIR_LIMIT = 12;

export interface CathedralSite extends Point {
  readonly angle: number;
  readonly base: number;
  readonly foot: number;
  readonly scale: number;
  readonly steps: number;
}

export function cathedralPoint(site: CathedralSite, u: number, v: number) {
  const c = Math.cos(site.angle) * site.scale,
    s = Math.sin(site.angle) * site.scale;
  return { x: site.x + c * u + s * v, z: site.z - s * u + c * v };
}
export function onCathedralPlot(site: CathedralSite, p: Point, margin = 0) {
  const c = Math.cos(site.angle),
    s = Math.sin(site.angle),
    x = p.x - site.x,
    z = p.z - site.z;
  const u = Math.abs(c * x - s * z),
    v = s * x + c * z;
  return (
    (u < 7.5 * site.scale + margin && Math.abs(v) < 11.4 * site.scale + margin) ||
    (u < 2.9 * site.scale + margin &&
      v >= 0 &&
      v < PLINTH_FRONT * site.scale + STAIR_TREAD * site.steps + margin)
  );
}

// Survey only after all saved plots, surfaces and households have been assigned.
// The nave faces the square. Keep the entrance clear as well as the building.
export function cathedralSite(city: CityLayout, altar: Point | null): CathedralSite | null {
  if (city.chunks < 3) return null;
  const q = city.square;
  const near = (p: Point) => Math.abs(p.x - q.x) < 120 && Math.abs(p.z - q.z) < 120;
  const plots = city.buildings.filter(near).map((b) => {
    const front = Math.max(2, b.garden) / 2;
    return {
      x: b.x + Math.sin(b.angle) * front,
      z: b.z + Math.cos(b.angle) * front,
      angle: b.angle,
      hw: b.hw + 0.85,
      hd: b.hd + front + 0.85,
    };
  });
  const roads: { x: number; z: number; r: number }[] = [];
  for (const street of city.streets) {
    for (let j = 1; j < street.points.length; j++) {
      const a = street.points[j - 1]!,
        b = street.points[j]!;
      if (!near(a) && !near(b)) continue;
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 1.5));
      for (let k = 0; k <= n; k++)
        roads.push({
          x: a.x + ((b.x - a.x) * k) / n,
          z: a.z + ((b.z - a.z) * k) / n,
          r: street.width / 2 + 0.5,
        });
    }
  }
  const phase = unit(hashAt(city.seed, 'cathedral')) * Math.PI * 2;
  const scales = city.chunks >= 4 ? [CATHEDRAL_MAX_SCALE, 1.44, 1.24] : [1.44, 1.24];
  // Project the local streets once for each heading. Only samples along the
  // same radial strip can overlap a plot at any of the candidate distances.
  const headings = Array.from({ length: 96 }, (_, i) => {
    const angle = phase + (i * Math.PI) / 48,
      c = Math.cos(angle),
      s = Math.sin(angle);
    const nearby = [];
    for (const p of roads) {
      const u = (p.x - q.x) * c - (p.z - q.z) * s;
      if (Math.abs(u) > 7.5 * scales[0]! + p.r) continue;
      const v = -((p.x - q.x) * s + (p.z - q.z) * c);
      if (v + p.r >= 12) nearby.push({ u: Math.abs(u) - p.r, v, r: p.r });
    }
    return { angle, c, s, nearby };
  });
  // Prefer a spot near the well, then try the next street before reducing
  // the nave width in a densely built centre.
  const searches = [
    { sizes: scales, from: 14, to: 48 },
    { sizes: scales, from: 50, to: 62 },
    { sizes: [1.06, 0.95], from: 14, to: 62 },
  ];
  for (const { sizes, from, to } of searches)
    for (const scale of sizes) {
      for (let d = from; d <= to; d += 2) {
        for (let i = 0; i < headings.length; i++) {
          const { angle: a, c, s, nearby } = headings[i]!;
          if (nearby.some((p) => p.u < 7.5 * scale && Math.abs(p.v - d - 11 * scale) < 11.5 * scale + p.r))
            continue;
          const x = q.x - s * (d + 11 * scale),
            z = q.z - c * (d + 11 * scale);
          const site = { x, z, angle: a, scale, base: 0, foot: 0, steps: STAIR_LIMIT };
          if (
            (altar && onCathedralPlot(site, altar, 3.4)) ||
            (city.wheel && onCathedralPlot(site, city.wheel, 4))
          )
            continue;
          const footprint = { x, z, hw: 7.55 * scale, hd: 11.5 * scale, angle: a };
          const path = {
            x: x + s * (PLINTH_FRONT * scale + 3),
            z: z + c * (PLINTH_FRONT * scale + 3),
            hw: 3.15 * scale,
            hd: 3,
            angle: a,
          };
          if (
            plots.some(
              (b) =>
                Math.abs(b.x - x) < 38 &&
                Math.abs(b.z - z) < 38 &&
                (rectsOverlap(footprint, b) || rectsOverlap(path, b)),
            )
          )
            continue;
          let lo = Infinity,
            hi = -Infinity;
          for (let j = -4; j <= 4; j++)
            for (let k = -6; k <= 6; k++) {
              const px = x + scale * (c * j * 1.85 + s * k * 1.85),
                pz = z + scale * (c * k * 1.85 - s * j * 1.85);
              const y = groundAt(city, px, pz);
              hi = Math.max(hi, y);
              lo = Math.min(lo, y);
            }
          if (lo < WET + 0.28 || hi - lo > 3.8) continue;
          const base = hi + 0.4;
          // The last step must meet the actual terrain across the centre of the stairs.
          for (let steps = 2; steps <= STAIR_LIMIT; steps++) {
            const rise = STAIR_RISE * steps;
            const end = PLINTH_FRONT + (STAIR_TREAD * steps) / scale;
            if (d - 0.3 * scale - steps * STAIR_TREAD < q.r + 0.35) break;
            if (
              [-1.1, 0, 1.1].some((u) => {
                const p = cathedralPoint(site, u, end + 0.25 / scale);
                const y = groundAt(city, p.x, p.z);
                return y < WET + 0.22 || Math.abs(base - rise - y) > 0.16;
              })
            )
              continue;
            return { ...site, base, foot: lo - 0.6, steps };
          }
        }
      }
    }
  return null;
}
