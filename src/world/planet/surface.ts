/** Positions saved by the local physics engine are metres in one of six overlapping
 * stereographic charts. Directions on the unit sphere are shared by all six. The
 * normalised cube face selects the chart, including at the geographic poles. */
export const PLANET_CIRCUMFERENCE = 4_000_000;
/** Includes all packed charts and their local rendering overlap. */
export const WORLD_COORD_LIMIT = 2_000_000;
const STRIDE = 1_310_720;
export interface SurfacePoint {
  x: number;
  z: number;
}
export interface Direction {
  x: number;
  y: number;
  z: number;
}
const v = (x: number, y: number, z: number): Direction => ({ x, y, z });
const dot = (a: Direction, b: Direction) => a.x * b.x + a.y * b.y + a.z * b.z;
const chart = (col: number, row: number, n: Direction, e: Direction, s: Direction) => ({
  x: col * STRIDE,
  z: row * STRIDE,
  n,
  e,
  s,
});
export const CHARTS = [
  chart(0, 0, v(0, 0, 1), v(1, 0, 0), v(0, -1, 0)),
  chart(1, 0, v(0, 1, 0), v(1, 0, 0), v(0, 0, 1)),
  chart(-1, 0, v(-1, 0, 0), v(0, 0, 1), v(0, -1, 0)),
  chart(0, 1, v(0, 0, -1), v(-1, 0, 0), v(0, -1, 0)),
  chart(1, 1, v(1, 0, 0), v(0, 0, -1), v(0, -1, 0)),
  chart(-1, 1, v(0, -1, 0), v(1, 0, 0), v(0, 0, -1)),
] as const;
const PACKING = [
  [2, 0, 1],
  [5, 3, 4],
] as const;
export function chartAt(x: number, z: number): number {
  return PACKING[z > STRIDE / 2 ? 1 : 0][x < -STRIDE / 2 ? 0 : x > STRIDE / 2 ? 2 : 1];
}
export function chartFor(n: Direction): number {
  const ax = Math.abs(n.x),
    ay = Math.abs(n.y),
    az = Math.abs(n.z);
  if (az >= ay && az >= ax) return n.z >= 0 ? 0 : 3;
  if (ay >= ax) return n.y >= 0 ? 1 : 5;
  return n.x >= 0 ? 4 : 2;
}
/** Derivative of the inverse stereographic map, normalised to physical metres. */
function tangent(axis: Direction, normal: Direction, n: Direction, u: number): Direction {
  return v(axis.x - u * (normal.x + n.x), axis.y - u * (normal.y + n.y), axis.z - u * (normal.z + n.z));
}
export class PlanetSurface {
  readonly radius: number;
  constructor(readonly circumference = PLANET_CIRCUMFERENCE) {
    this.radius = circumference / (2 * Math.PI);
  }
  direction(x: number, z: number): Direction {
    const c = CHARTS[chartAt(x, z)]!;
    const u = (x - c.x) / (2 * this.radius),
      w = (z - c.z) / (2 * this.radius);
    const q = u * u + w * w,
      a = (1 - q) / (1 + q),
      b = (2 * u) / (1 + q),
      d = (2 * w) / (1 + q);
    return v(
      a * c.n.x + b * c.e.x + d * c.s.x,
      a * c.n.y + b * c.e.y + d * c.s.y,
      a * c.n.z + b * c.e.z + d * c.s.z,
    );
  }
  project(n: Direction, face = chartFor(n)): SurfacePoint {
    const c = CHARTS[face]!,
      scale = (2 * this.radius) / (1 + dot(c.n, n));
    return { x: c.x + scale * dot(n, c.e), z: c.z + scale * dot(n, c.s) };
  }
  /** Projected metres per metre travelled. */
  scaleAt(x: number, z: number): number {
    const c = CHARTS[chartAt(x, z)]!;
    return 1 + ((x - c.x) ** 2 + (z - c.z) ** 2) / (4 * this.radius ** 2);
  }
  valid(x: number, z: number): boolean {
    const c = CHARTS[chartAt(x, z)]!,
      n = this.direction(x, z);
    // Network rounding and a boat's seat can put a point just across a chart edge.
    return dot(c.n, n) + 0.00002 >= Math.max(Math.abs(n.x), Math.abs(n.y), Math.abs(n.z));
  }
  private frame(p: SurfacePoint, n: Direction, face = chartAt(p.x, p.z)) {
    const c = CHARTS[face]!;
    return {
      e: tangent(c.e, c.n, n, (p.x - c.x) / (2 * this.radius)),
      s: tangent(c.s, c.n, n, (p.z - c.z) / (2 * this.radius)),
    };
  }
  /** Great-circle distance and initial heading, expressed in the observer's tangent plane. */
  offset(a: SurfacePoint, b: SurfacePoint): SurfacePoint {
    const n = this.direction(a.x, a.z),
      m = this.direction(b.x, b.z);
    const f = this.frame(a, n),
      east = dot(m, f.e),
      south = dot(m, f.s);
    const sin = Math.hypot(east, south),
      metres = this.radius * Math.atan2(sin, dot(n, m));
    if (sin < 1e-14) return { x: 0, z: metres };
    return { x: (metres * east) / sin, z: (metres * south) / sin };
  }
  /** Parallel transport the direction of travel as well as the position. Holding
   * forward therefore crosses both chart boundaries and poles without a turn. */
  advance(x: number, z: number, dx: number, dz: number): SurfacePoint & { turn: number } {
    const distance = Math.hypot(dx, dz);
    if (!distance) return { x, z, turn: 0 };
    const n = this.direction(x, z),
      f = this.frame({ x, z }, n);
    const e = dx / distance,
      s = dz / distance;
    const t = v(f.e.x * e + f.s.x * s, f.e.y * e + f.s.y * s, f.e.z * e + f.s.z * s);
    const a = distance / this.radius,
      ca = Math.cos(a),
      sa = Math.sin(a);
    const m = v(n.x * ca + t.x * sa, n.y * ca + t.y * sa, n.z * ca + t.z * sa);
    const to = this.project(m),
      end = this.frame(to, m);
    const heading = v(t.x * ca - n.x * sa, t.y * ca - n.y * sa, t.z * ca - n.z * sa);
    const turn = Math.atan2(dot(heading, end.e), dot(heading, end.s)) - Math.atan2(dx, dz);
    return { ...to, turn: Math.atan2(Math.sin(turn), Math.cos(turn)) };
  }
  /** Render a nearby point and its heading on the viewer's chart. */
  onChart(p: SurfacePoint, face: number) {
    const n = this.direction(p.x, p.z),
      to = this.project(n, face);
    const before = this.frame(p, n),
      after = this.frame(to, n, face);
    return { ...to, turn: Math.atan2(dot(before.s, after.e), dot(before.s, after.s)) };
  }
}
