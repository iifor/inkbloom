type Lump = readonly [number, number, number, number, number];
type Section = readonly [number, number, number, number];
type Branch = { order: number; parent: number; knots: Section[] };
export type Habit = 'oak' | 'spire' | 'maple' | 'blossom';

const BROADLEAF: readonly Lump[] = [
  [-1.18, 0.27, 0.28, 0.73, 0.28],
  [1.02, 0.69, 0.39, 0.81, 0.37],
  [0.16, 0.38, -1.03, 0.77, 0.29],
  [-0.23, 0.72, 0.93, 0.67, 0.34],
  [-0.63, 1.03, -0.29, 0.81, 0.44],
  [0.53, 1.22, -0.28, 0.84, 0.46],
  [-0.24, 1.59, 0.13, 0.73, 0.38],
];

// Lower, outstretched fans frame windows of sky between the main forks.
// Coordinates are shared by the terminal twigs and the banks of leaves.
const FANS: readonly Lump[] = [
  [-1.48, 0.51, -0.32, 0.51, 0.19],
  [1.31, 0.33, 0.91, 0.49, 0.18],
  [0.81, 0.66, -1.16, 0.43, 0.21],
  [-0.85, 1.06, 1.05, 0.56, 0.23],
  [-1.28, 0.19, 0.88, 0.43, 0.16],
  [0.34, 0.69, 1.43, 0.36, 0.16],
  [1.18, 1.26, -0.67, 0.42, 0.17],
  [-0.87, 1.11, -0.94, 0.46, 0.24],
];

// Narrow upland crowns have an exposed rising leader. The same centres
// steer the branch skeleton and leaf banks in both levels of detail.
const UPRIGHT: readonly Lump[] = [
  [-0.94, 0.54, 0.24, 0.57, 0.30],
  [0.86, 0.39, 0.34, 0.68, 0.31],
  [-0.08, 0.89, -0.86, 0.62, 0.34],
  [0.26, 1.12, 0.71, 0.60, 0.38],
  [-0.56, 1.32, -0.05, 0.70, 0.51],
  [0.46, 1.54, -0.27, 0.63, 0.46],
  [-0.1, 1.96, 0.09, 0.57, 0.49],
];
const FAN_PARENT = [0, 1, 2, 3, 0, 3, 5, 4];
const UPRIGHT_FANS = FANS.map(([x, y, z, r, h], i): Lump => {
  const parent = FAN_PARENT[i]!;
  const old = BROADLEAF[parent]!, next = UPRIGHT[parent]!;
  return [next[0] + 0.85 * (x - old[0]), next[1] + y - old[1],
    next[2] + 0.85 * (z - old[2]), r * 0.87, h];
});

// Wood occupies the first 60% of a tree unit, foliage the next 40%.
const tip = ([x, y, z]: Lump, radius: number): Section => [x, 1 + y * 2 / 3, z, radius];
const tuft = ([x, y, z]: Section, r: number, h: number): Lump => [x, (y - 1) * 1.5, z, r, h];

export function growTree(habit: Habit) {
  const tall = habit === 'spire';
  const arch = habit === 'blossom';
  const shape = ([x, y, z, r, h]: Lump): Lump => {
    if (arch) return [x + y * 0.39, y * 0.89 - 0.18 * Math.hypot(x, z), z * 1.04, r * 1.12, h * 0.96];
    // Maples spread in nearly level shelves. Offset the upper boughs
    // from the lower ones so light can reach the interior of the crown.
    if (habit === 'maple') return [1.21 * x - 0.24 * y, y * 0.76 + 0.09, z * 1.12, r * 1.16, h * 0.79];
    if (tall) return [x * (1.14 - 0.13 * y), y, z, r, h * 1.05];
    // Round, full clumps that close over the forks, as broad as they are deep.
    return [x + 0.16 * z, y + 0.14 * Math.sin(x * 2 + z), z * 1.06, r * 1.20, h * 1.38];
  };
  const banks = (tall ? UPRIGHT : BROADLEAF).map(shape);
  const fans = (tall ? UPRIGHT_FANS : FANS).map(shape);
  const leader = tip(banks[6]!, 0.012);
  const spine = [0, 0.10, 0.24, 0.42, 0.59, 0.69, 0.79, 0.91, 1.05, 1.21, 1.36, 1.57, 1.78, leader[1]]
    .map((y, i): Section => {
      const t = y / leader[1];
      const bend = (tall ? 0.12 : arch ? 0.28 : 0.18) * Math.sin(Math.PI * t);
      return [leader[0] * t * t + bend * Math.sin(10.6 * t - 0.87),
        y, leader[2] * t + bend * Math.cos(10.6 * t - 0.87),
        0.012 + 0.110 * (1 - t) + 0.089 * Math.exp(-i * 1.3)];
    });
  const branches: Branch[] = [{ order: 0, parent: -1, knots: spine }];
  // Order the banks from sheltered wrists to exposed terminal shoots.
  const interior: Lump[] = [], mantle = [...banks], tips: Lump[] = [];
  function fork(parent: number, at: number, radius: number, ...path: Section[]) {
    const base = branches[parent]!;
    const [x, y, z] = base.knots[at]!;
    return branches.push({ order: base.order + 1, parent, knots: [[x, y, z, radius], ...path] }) - 1;
  }
  for (let i = 0; i < 6; i++) {
    const at = 4 + i;
    const [bx, by, bz, br] = spine[at]!;
    const end = tip(banks[i]!, 0.008);
    const [x, y, z] = end;
    const curve = (t: number, radius: number): Section => {
      const arc = Math.sin(t * Math.PI);
      const bow = arc * (i % 2 ? -0.21 : 0.16);
      // Rise quickly out of a fork, then flatten as the bough spreads.
      // The last twig turns up again, except under the weight of blossoms.
      const elbow = tall ? -0.025 : arch ? 0.14 : 0.055 + 0.052 * Math.sin(i * 4);
      return [bx + (x - bx) * t - z * bow,
        by + (y - by) * t + arc * elbow + (arch ? 0 : 0.064 * Math.sin(t * Math.PI * 2)),
        bz + (z - bz) * t + x * bow, radius];
    };
    const wrist = curve(0.81, 0.019);
    const limb = fork(0, at, br * 0.77, curve(0.24, br * 0.64), curve(0.52, br * 0.49), wrist, end);
    interior.push(tuft(curve(0.69, 0), 0.62, 0.31));
    fans.forEach((fan, k) => {
      if (FAN_PARENT[k] !== i) return;
      const [fx, fy, fz] = tip(fan, 0);
      const sign = k % 2 ? -1 : 1;
      const elbow = branches[limb]!.knots[2]!;
      const bud: Section = [fx * 0.86, fy - 0.075, fz * 0.86, 0.013];
      const side = fork(limb, 2, elbow[3] * 0.75,
        [(elbow[0] + fx) * 0.48 - sign * fz * 0.09, (elbow[1] + fy) * 0.5 - 0.06, (elbow[2] + fz) * 0.48 + sign * fx * 0.09, 0.016], bud);
      const shoot = fork(side, 2, 0.011, tip(fan, 0.006));
      const twig: Section = [fx - sign * fz * 0.17, fy + (arch ? -0.09 : 0.12), fz + sign * fx * 0.17, 0.002];
      fork(shoot, 1, 0.005, twig);
      mantle.push(fan);
      tips.push(tuft(twig, fan[3] * 0.79, fan[4] * 1.08));
    });
  }
  for (const low of [shape([-0.76, -0.06, -0.49, 0.46, 0.20]), shape([0.70, 0.10, 0.68, 0.51, 0.23])]) {
    const end = tip(low, 0.005);
    fork(0, low[0] < 0 ? 3 : 4, 0.042, [low[0] * 0.58, end[1] - 0.15, low[2] * 0.51, 0.023], end);
    mantle.push(low);
  }
  const leaves = [...interior, ...mantle, ...tips];
  const layers = leaves.map((_, i) => i < interior.length ? 0 : i < interior.length + mantle.length ? 1 : 2);
  return { banks, leaves, layers, branches };
}
