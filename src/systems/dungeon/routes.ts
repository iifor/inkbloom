import { Rng } from '@/world/math/rng';
import { Vector3 } from 'three';
import type { PhysicsWorld } from '@/engine/physics/world';

// One character is a 6 m square. All bounds, paving, map artwork and
// pathfinding use these same plans. S and E are the two thresholds.
const plans = [
  [
    '......#E#......',
    '....#####..###.',
    '..###...####3#.',
    '..###...#..###.',
    '..#.....#....#.',
    '.####..###...#.',
    '.#2##..#*#####.',
    '.####..###...#.',
    '...#....#..###.',
    '...######..#*#.',
    '....###....###.',
    '..###.###...#..',
    '.#*#....##.##..',
    '.###...##1##...',
    '...#####.###...',
    '.......#.......',
    '.......S.......',
  ],
  [
    '.....##E##.....',
    '.#############.',
    '.####.###.####.',
    '.#*##.###.##3#.',
    '.####..#..####.',
    '...#########...',
    '...##.....##...',
    '####..###..####',
    '#1#####*#####2#',
    '####..###..####',
    '..##...#...##..',
    '..#######.###..',
    '..#*#..####.#..',
    '..###.###.###..',
    '....#######....',
    '......###......',
    '.......S.......',
  ],
  [
    '......#E#......',
    '...#######.....',
    '...#..###..###.',
    '.###...#...#3#.',
    '.#*#...#####.#.',
    '.###.......#.#.',
    '...#..###..###.',
    '...####2####...',
    '...#..###..#...',
    '.###...#...###.',
    '.#.#...#...#*#.',
    '.###...#...###.',
    '...#####.....#.',
    '..###..#...###.',
    '..#1#..#####*#.',
    '..###..#...###.',
    '.......S.......',
  ],
] as const;
export const destinations = [
  ['萤石厅', '流泉眼', '悬钟窟'],
  ['西阙', '东阙', '观星台'],
  ['初荷渡', '镜心亭', '望月岛'],
] as const;
export const stories = [
  [
    '石缝里留着一截灯芯，摸上去还是热的。',
    '水声最响的地方，岩壁上刻着一扇小门。',
    '铜铃没有铃舌。风一吹，整座洞窟都在震。',
  ],
  [
    '砖上刻着一行小字：暮色落到第三级台阶，便该回家。',
    '旗边缝着一块褪了色的布，上面绣着两座城门。',
    '日轮背面刻着数百道细痕，最后一道只刻了一半。',
  ],
  [
    '莲叶底下系着一张纸船，船舱里装满了星光。',
    '水底的灯影比桥上的灯多了一盏。',
    '石栏上有一双小小的湿脚印，朝着月亮。',
  ],
] as const;
export type Tile = { x: number; z: number; y: number; mark: string; row: number; col: number };
export const size = 6;
const width = 15,
  height = 17;
export const start = new Vector3(0, 0.02, 10);
export const end = new Vector3(0, 0, start.z - (height - 1) * size - 2);
const half = size / 2;
export class Plan {
  readonly tiles: Tile[] = [];
  readonly lamps: Tile[] = [];
  readonly echoes: Tile[] = [];
  private readonly cells: (Tile | undefined)[] = [];
  constructor(
    readonly variant: number,
    seed: number,
  ) {
    const plan = plans[variant]!;
    const flip = !!(seed & 1);
    // Connect different banks at each entrance. Only bridge existing routes:
    // no seed may remove a mandatory path or leave a detached island.
    const r = new Rng(seed);
    const crossings: number[] = [];
    for (let z = 2; z < 14; z++)
      for (let x = 1; x < 14; x++) {
        if (plan[z]![x] !== '.') continue;
        if (
          (plan[z]![x - 1] !== '.' && plan[z]![x + 1] !== '.') ||
          (plan[z - 1]![x] !== '.' && plan[z + 1]![x] !== '.')
        )
          crossings.push(z * width + x);
      }
    const shortcuts = new Set<number>();
    for (let i = 0; i < 4 && crossings.length; i++) {
      shortcuts.add(crossings.splice(r.int(0, crossings.length - 1), 1)[0]!);
    }
    for (let row = 0; row < height; row++)
      for (let col = 0; col < width; col++) {
        const column = flip ? width - 1 - col : col;
        const mark = shortcuts.has(row * width + column) ? '#' : plan[row]![column]!;
        if (mark === '.') continue;
        const x = (col - 7) * size,
          z = start.z + (row - height + 1) * size;
        // Low terraces stay under the player's 36 cm step height.
        const level =
          variant === 1
            ? Math.min(row, height - 1 - row) * 0.24
            : variant === 0
              ? Math.min(row, height - 1 - row, Math.abs(col - 7)) * 0.17
              : Math.min(row, height - 1 - row, 2, Math.abs(col - 7)) * 0.13;
        const tile = { mark, x, z, y: level, row, col };
        this.cells[row * width + col] = tile;
        this.tiles.push(tile);
        if (mark === '*') this.echoes.push(tile);
        if (Number(mark)) this.lamps[Number(mark) - 1] = tile;
      }
  }
  at(x: number, z: number) {
    const col = Math.floor((x + half) / size) + 7,
      row = Math.floor((z - start.z + half) / size) + height - 1;
    if (col < 0 || col >= width || row < 0 || row >= height) return;
    return this.cells[row * width + col];
  }
}

// Reverse flood fields are cached per destination. Half-metre samples retain
// headroom around the railings and include only connected, walkable surfaces.
const stride = 192,
  rows = 216,
  total = stride * rows;
const index = (x: number, z: number) => Math.round(2 * (z + 92)) * stride + Math.round(2 * (x + 48));
const X = (i: number) => (i % stride) / 2 - 48,
  Z = (i: number) => Math.floor(i / stride) / 2 - 92;
const offsets = [-stride, 1, stride, -1];
export class Trails {
  private readonly free = new Uint8Array(total);
  private readonly queue = new Int32Array(total);
  private readonly fields = new Map<number, Int16Array>();
  readonly area: number;
  constructor(
    readonly plan: Plan,
    physics: PhysicsWorld,
  ) {
    const boxes = physics
      .query({ x: -50, y: -1, z: -94 }, { x: 50, y: 15, z: 15 })
      .filter((b) => b.data.tag !== 'walk-surface');
    // Disjoint tiles. Keep the edge clear unless it meets another floor.
    for (const { x, z } of plan.tiles) {
      for (let j = -6; j < 6; j++)
        for (let k = -6; k < 6; k++) {
          const u = x + j * 0.5,
            v = z + k * 0.5;
          if (
            (j === -6 && !plan.at(u - 0.4, v)) ||
            (k === -6 && !plan.at(u, v - 0.4)) ||
            (j === -6 && k === -6 && !plan.at(u - 0.4, v - 0.4))
          )
            continue;
          this.free[index(u, v)] = 1;
        }
    }
    for (const { min, max } of boxes) {
      for (let j = Math.ceil(2 * (min.x - 0.51)); j <= 2 * (max.x + 0.51); j++)
        for (let k = Math.ceil(2 * (min.z - 0.51)); k <= 2 * (max.z + 0.51); k++)
          this.free[index(j / 2, k / 2)] = 0;
    }
    const reachable = this.field(index(start.x, start.z));
    this.area = reachable.reduce((a, b) => a + (b >= 0 ? 0.25 : 0), 0);
  }
  private field(goal: number) {
    const cached = this.fields.get(goal);
    if (cached) return cached;
    const d = new Int16Array(total).fill(-1);
    d[goal] = 0;
    this.queue[0] = goal;
    let n = 1;
    for (let head = 0; head < n; head++) {
      const cell = this.queue[head]!;
      for (const delta of offsets) {
        const next = cell + delta;
        if (this.free[next] && d[next] === -1) {
          d[next] = d[cell]! + 1;
          this.queue[n++] = next;
        }
      }
    }
    this.fields.set(goal, d);
    return d;
  }
  private closest(i: number) {
    if (this.free[i]) return i;
    let best = i,
      dist = Infinity;
    for (let x = -5; x <= 5; x++)
      for (let z = -5; z <= 5; z++) {
        const id = i + x + z * stride;
        if (this.free[id] && x * x + z * z < dist) {
          best = id;
          dist = x * x + z * z;
        }
      }
    return best;
  }
  private visible(p: Vector3, to: number) {
    const dx = X(to) - p.x,
      dz = Z(to) - p.z,
      n = Math.ceil(Math.hypot(dx, dz) * 6);
    for (let j = 1; j < n; j++) if (!this.free[index(p.x + (dx * j) / n, p.z + (dz * j) / n)]) return false;
    return true;
  }
  // Extend the current firefly segment along the same downhill path for the map.
  trace(from: Vector3, goal: Vector3, draw: (x: number, z: number) => void) {
    const d = this.field(this.closest(index(goal.x, goal.z)));
    let cell = this.closest(index(from.x, from.z));
    draw(X(cell), Z(cell));
    while (d[cell]! > 0) {
      const dir = offsets.find((o) => d[cell + o] === d[cell]! - 1);
      if (!dir) break;
      cell += dir;
      draw(X(cell), Z(cell));
    }
  }
  guide(p: Vector3, goal: Vector3, q: Vector3) {
    const d = this.field(this.closest(index(goal.x, goal.z)));
    const here = this.closest(index(p.x, p.z));
    const remaining = d[here]!;
    if (remaining < 0) {
      q.copy(goal);
      return p.distanceTo(goal);
    }
    let next = here;
    for (let j = 0; j < Math.min(remaining, 16); j++) {
      const dir = offsets.find((o) => d[next + o] === d[next]! - 1);
      if (!dir || !this.visible(p, next + dir)) break;
      next += dir;
    }
    const x = X(next),
      z = Z(next);
    q.set(x, this.plan.at(x, z)?.y ?? 0, z);
    return p.distanceTo(q) + d[next]! * 0.5;
  }
}
