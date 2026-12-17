// Where a village's gate to the arena stands: at the edge of the square, facing the well. Worked
// out from the layout alone, so every player finds it in the same place and no save knows of it.
import type { CityLayout } from './layout';
import { ALTAR_RADIUS, openGround, travelAltar } from './travel-altar';

export interface ArenaGateSite {
  readonly x: number;
  /** The ground at its highest under the gate. */
  readonly y: number;
  readonly z: number;
  /** Turns the gate's front (+z) towards the middle of the square. */
  readonly yaw: number;
}

/** From the middle of the opening to the middle of either post, and half a post's width. */
export const GATE_HALF = 1.9;
export const GATE_POST = 0.22;
const CLEAR = GATE_HALF + 0.7;
const cache = new WeakMap<CityLayout, ArenaGateSite | null>();

/** The two posts' centres. */
export const gatePosts = (g: ArenaGateSite): { x: number; z: number }[] =>
  [-1, 1].map((s) => ({ x: g.x + s * Math.cos(g.yaw) * GATE_HALF, z: g.z - s * Math.sin(g.yaw) * GATE_HALF }));

export function arenaGate(l: CityLayout): ArenaGateSite | null {
  if (cache.has(l)) return cache.get(l)!;
  const altar = travelAltar(l);
  let best: ArenaGateSite | null = null;
  let score = Infinity;
  // rings outwards from the square's rim, until one has room
  for (let ring = 0; ring < 5 && !best; ring++)
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const r = 8 + ring * 3;
      const x = l.square.x + Math.cos(a) * r;
      const z = l.square.z + Math.sin(a) * r;
      if (altar && Math.hypot(x - altar.x, z - altar.z) < ALTAR_RADIUS + 0.75 + CLEAR + 1) continue;
      if (Math.hypot(x - l.spawn.x, z - l.spawn.z) < CLEAR + 1) continue;
      const land = openGround(l, x, z, CLEAR);
      if (!land || land.hi - land.lo > 0.9) continue;
      // beside the streets rather than in them
      const inStreet = l.streets.some((s) => s.points.some((p) => Math.hypot(p.x - x, p.z - z) < CLEAR));
      const cost = land.hi - land.lo + (inStreet ? 2 : 0) + i * 0.001;
      if (cost < score) {
        score = cost;
        best = { x, y: land.hi, z, yaw: Math.atan2(l.square.x - x, l.square.z - z) };
      }
    }
  cache.set(l, best);
  return best;
}
