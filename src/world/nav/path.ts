// A* on a square cell grid. Both worlds are rasters already (city: 4 m road/lot cells,
// wilderness: 4 m terrace cells), so one small pathfinder serves both. Pure; tested in Node.

/** Prepare an inclusive cell rectangle before navigation reads it. Ready data returns no work. */
export type NavPreparation = (x0: number, z0: number, x1: number, z1: number) => Generator<void, void> | undefined;

export interface NavGrid {
  /** Cell size in metres; cell (ix, iz) covers [ox + ix*cell, ox + (ix+1)*cell). */
  readonly cell: number;
  /** World position of cell (0, 0)'s corner; the origin when left out. */
  readonly ox?: number;
  readonly oz?: number;
  /** Optional cooperative preparation of cold terrain. Does not change walkability. */
  prepare?: NavPreparation;
  /** Can a monster stand in this cell? */
  walkable(ix: number, iz: number): boolean;
  /** Can it step from one cell to a neighbouring one (terrace heights)? Default: yes. */
  passable?(ax: number, az: number, bx: number, bz: number): boolean;
}

export interface Waypoint {
  readonly x: number;
  readonly z: number;
}

const DIRS = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
] as const;

/** Binary min-heap of node keys by f-score. */
/** Min-heap of integer keys by priority. */
export class Heap {
  private readonly keys: number[] = [];
  private readonly f: number[] = [];
  get size(): number {
    return this.keys.length;
  }
  push(k: number, f: number): void {
    this.keys.push(k);
    this.f.push(f);
    let i = this.keys.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.f[p]! <= this.f[i]!) break;
      this.swap(i, p);
      i = p;
    }
  }
  pop(): number {
    const top = this.keys[0]!;
    const lastK = this.keys.pop()!;
    const lastF = this.f.pop()!;
    if (this.keys.length) {
      this.keys[0] = lastK;
      this.f[0] = lastF;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < this.keys.length && this.f[l]! < this.f[m]!) m = l;
        if (r < this.keys.length && this.f[r]! < this.f[m]!) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number): void {
    const key = this.keys[a]!,
      priority = this.f[a]!;
    this.keys[a] = this.keys[b]!;
    this.f[a] = this.f[b]!;
    this.keys[b] = key;
    this.f[b] = priority;
  }
}

function step(g: NavGrid, ax: number, az: number, bx: number, bz: number): boolean {
  return g.walkable(bx, bz) && (g.passable?.(ax, az, bx, bz) ?? true);
}

/**
 * Path from one world point to another as cell-centre waypoints (start excluded, goal
 * included), straightened where the grid allows. Null when the goal cannot be reached within
 * `maxExpand` cells. A goal in a blocked cell (e.g. a player on a roof edge) is approached as
 * close as the grid allows.
 */
export function findPath(g: NavGrid, from: Waypoint, to: Waypoint, maxExpand = 2500): Waypoint[] | null {
  const search = findPathSteps(g, from, to, maxExpand);
  let result = search.next();
  while (!result.done) result = search.next();
  return result.value;
}

/** Same search, yielding bounded chunks for background resident planning. */
export function* findPathSteps(g: NavGrid, from: Waypoint, to: Waypoint, maxExpand = 2500, yieldEvery = 64): Generator<void, Waypoint[] | null> {
  const c = g.cell;
  const ox = g.ox ?? 0;
  const oz = g.oz ?? 0;
  const sx = Math.floor((from.x - ox) / c);
  const sz = Math.floor((from.z - oz) / c);
  const gx = Math.floor((to.x - ox) / c);
  const gz = Math.floor((to.z - oz) / c);
  if (sx === gx && sz === gz) return [to];
  // The frontier can travel at most one cell per expansion. Pack relative to the
  // starting cell so the same search works on every continent and in legacy worlds.
  const reach = Math.ceil(maxExpand) + 1;
  const stride = 2 * reach + 1;
  const baseX = sx - reach, baseZ = sz - reach;
  const key = (ix: number, iz: number) => (ix - baseX) * stride + iz - baseZ;
  const goalWork = g.prepare?.(gx, gz, gx, gz);
  if (goalWork) yield* goalWork;
  const goalOpen = g.walkable(gx, gz);
  const h = (ix: number, iz: number): number => {
    const dx = Math.abs(ix - gx);
    const dz = Math.abs(iz - gz);
    return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
  };
  const open = new Heap();
  // Keep search state together: each neighbour needs one lookup instead of separate
  // score, parent and settled tables. State stays local to this suspended search.
  const nodes = new Map<number, { cost: number; parent: number; settled: boolean }>();
  const start = key(sx, sz);
  nodes.set(start, { cost: 0, parent: start, settled: false });
  open.push(start, h(sx, sz));
  let best = start;
  let bestH = h(sx, sz);
  let expanded = 0;
  let reached = -1;
  while (open.size && expanded < maxExpand) {
    const k = open.pop();
    // Octile distance is consistent with our edge costs. The first expansion is final;
    // improved entries can leave older copies in the heap, but must not expand again.
    const node = nodes.get(k)!;
    if (node.settled) continue;
    node.settled = true;
    const ix = Math.floor(k / stride) + baseX;
    const iz = (k % stride) + baseZ;
    expanded++;
    const hk = h(ix, iz);
    if (hk < bestH) {
      bestH = hk;
      best = k;
    }
    if ((ix === gx && iz === gz) || (!goalOpen && hk <= 1.5)) {
      reached = k;
      break;
    }
    // All eight neighbours, diagonal corner checks and the source height share this
    // small rectangle. Cold road generation must yield inside the same path budget.
    const work = g.prepare?.(ix - 1, iz - 1, ix + 1, iz + 1);
    if (work) yield* work;
    const gk = node.cost;
    // A generator can retain for-of/destructuring iterator objects across its yields.
    // The fixed neighbour table needs no temporary arrays or iterators per expansion.
    for (let direction = 0; direction < DIRS.length; direction++) {
      const delta = DIRS[direction]!;
      const dx = delta[0],
        dz = delta[1],
        cost = delta[2];
      const nx = ix + dx;
      const nz = iz + dz;
      if (!step(g, ix, iz, nx, nz)) continue;
      // no cutting corners past a blocked cell
      if (dx !== 0 && dz !== 0 && (!step(g, ix, iz, ix + dx, iz) || !step(g, ix, iz, ix, iz + dz))) continue;
      const nk = key(nx, nz);
      const ng = gk + cost;
      const next = nodes.get(nk);
      if (ng >= (next?.cost ?? Infinity)) continue;
      if (next) {
        next.cost = ng;
        next.parent = k;
      } else nodes.set(nk, { cost: ng, parent: k, settled: false });
      open.push(nk, ng + h(nx, nz));
    }
    if (expanded % yieldEvery === 0) yield;
  }
  if (reached < 0) {
    // unreachable within budget: only accept a partial path for a blocked goal
    if (goalOpen || bestH > 2.5) return null;
    reached = best;
  }
  const cells: [number, number][] = [];
  for (let k = reached; k !== start; k = nodes.get(k)!.parent)
    cells.push([Math.floor(k / stride) + baseX, (k % stride) + baseZ]);
  cells.reverse();
  const pts = (yield* smooth(g, [sx, sz], cells)).map(([ix, iz]) => ({
    x: ox + (ix + 0.5) * c,
    z: oz + (iz + 0.5) * c,
  }));
  if (reached === key(gx, gz)) pts[pts.length - 1] = to;
  return pts;
}

/** Drop waypoints that can be skipped in a straight, walkable line. */
function* smooth(g: NavGrid, start: [number, number], cells: [number, number][]): Generator<void, [number, number][]> {
  const out: [number, number][] = [];
  let anchor = start;
  for (let i = 0; i < cells.length; i++) {
    if (i && i % 16 === 0) yield;
    const next = cells[i + 1];
    if (next && (yield* clearLine(g, anchor, next))) continue;
    out.push(cells[i]!);
    anchor = cells[i]!;
  }
  return out;
}

/** Every cell a straight line between two cells passes through is walkable and passable. */
function* clearLine(g: NavGrid, a: [number, number], b: [number, number]): Generator<void, boolean> {
  let [x, z] = a;
  const [x1, z1] = b;
  const dx = Math.abs(x1 - x);
  const dz = Math.abs(z1 - z);
  const sx = x < x1 ? 1 : -1;
  const sz = z < z1 ? 1 : -1;
  let err = dx - dz;
  let checks = 0;
  while (x !== x1 || z !== z1) {
    const e2 = 2 * err;
    const px = x;
    const pz = z;
    if (e2 > -dz) {
      err -= dz;
      x += sx;
    }
    if (e2 < dx) {
      err += dx;
      z += sz;
    }
    const work = g.prepare?.(Math.min(px, x), Math.min(pz, z), Math.max(px, x), Math.max(pz, z));
    if (work) yield* work;
    if (!step(g, px, pz, x, z)) return false;
    if (px !== x && pz !== z && (!step(g, px, pz, x, pz) || !step(g, px, pz, px, z))) return false;
    if (++checks % 64 === 0) yield;
  }
  return true;
}
