import { hashAt } from '../math/hash';
import { createNoise2D, lerp, smoothstep } from '../math/noise';
import { CHARTS, chartAt, PlanetSurface } from './surface';

/** Lobes in projected planet radii. Overlapping lobes make peninsulas; detached
 * ones are actual islands, with navigable water between them. */
type Lobe = readonly [east: number, south: number, width: number, length: number, angle: number];
export const CONTINENTS = [
  {
    name: '洄禾',
    landscape: '河谷与平原',
    moisture: 0.14,
    relief: 1,
    population: 0.92,
    lobes: [
      [-0.12, 0.1, 0.67, 0.47, -0.3],
      [0.27, -0.2, 0.37, 0.43, 0.4],
      [-0.44, -0.28, 0.22, 0.36, -0.6],
      [0.55, 0.31, 0.16, 0.1, 0.45],
    ],
  },
  {
    name: '枕岚',
    landscape: '山脉与高地',
    moisture: -0.03,
    relief: 1.8,
    population: 0.48,
    lobes: [
      [-0.13, -0.04, 0.46, 0.7, -0.58],
      [0.31, 0.13, 0.37, 0.36, 0.2],
      [-0.44, 0.37, 0.21, 0.23, 0.8],
    ],
  },
  {
    name: '落灯',
    landscape: '群岛与海峡',
    moisture: 0.32,
    relief: 0.78,
    population: 0.72,
    lobes: [
      [-0.3, -0.24, 0.36, 0.22, 0.65],
      [0.12, 0.13, 0.29, 0.18, 0.75],
      [0.39, 0.44, 0.19, 0.13, -0.3],
      [0.45, -0.27, 0.15, 0.22, -0.5],
      [-0.39, 0.28, 0.17, 0.13, 0.4],
      [-0.07, 0.52, 0.11, 0.08, 0.1],
      [0.12, -0.48, 0.14, 0.09, -0.2],
    ],
  },
  {
    name: '赭泉',
    landscape: '旱原与河岸绿洲',
    moisture: -0.32,
    relief: 1.14,
    population: 0.55,
    lobes: [
      [0.03, 0.02, 0.68, 0.48, -0.31],
      [-0.24, -0.31, 0.34, 0.31, 0.35],
      [0.41, 0.38, 0.2, 0.27, -0.7],
    ],
  },
] as const satisfies ReadonlyArray<{
  name: string;
  landscape: string;
  moisture: number;
  relief: number;
  population: number;
  lobes: readonly Lobe[];
}>;

/** Label positions are in open water within each ocean's geographic extent. */
export const OCEANS = {
  east: { name: '初照', direction: { x: 0.82, y: 0.14, z: Math.sqrt(1 - 0.82 ** 2 - 0.14 ** 2) } },
  south: { name: '沉碧', direction: { x: 0.25, y: -0.83, z: Math.sqrt(1 - 0.25 ** 2 - 0.83 ** 2) } },
  west: { name: '衔霞', direction: { x: -0.63, y: 0.48, z: -Math.sqrt(1 - 0.63 ** 2 - 0.48 ** 2) } },
} as const;

export function planetLabels(planet: PlanetGeography) {
  // The northern continent straddles the pole. Its outer foothills are also
  // visible from the equator as the globe turns.
  const labelLobes = [0, 2, 0, 0] as const;
  return [
    ...CONTINENTS.map((region, face) => {
      const chart = CHARTS[face]!,
        [x, z] = region.lobes[labelLobes[face]!]!;
      return {
        name: region.name,
        kind: 'land' as const,
        direction: planet.direction(chart.x + x * planet.radius, chart.z + z * planet.radius),
      };
    }),
    ...Object.values(OCEANS).map((ocean) => ({ ...ocean, kind: 'ocean' as const })),
  ];
}

const GRID = 512;
export class PlanetGeography extends PlanetSurface {
  private readonly warp;
  private readonly lobes;
  private lastX = NaN;
  private lastZ = NaN;
  private lastA = 0;
  private lastB = 0;
  private lastC = 0;
  private lastD = 0;
  private corners = new Map<number, number>();
  constructor(seed: number, circumference?: number) {
    super(circumference);
    this.warp = createNoise2D(hashAt(seed, 'planet-coasts'));
    this.lobes = CONTINENTS.map((region) =>
      region.lobes.map(([x, z, w, h, angle]) => ({ x, z, w, h, c: Math.cos(angle), s: Math.sin(angle) })),
    );
  }
  /** Signed coastal distance in approximate metres. All projection overlaps lie
   * in deep ocean, where streamed neighbouring charts have identical terrain. */
  coast(x: number, z: number): number {
    const face = chartAt(x, z),
      lobes = this.lobes[face];
    if (!lobes) return -50_000;
    const c = CHARTS[face]!,
      u = (x - c.x) / this.radius,
      v = (z - c.z) / this.radius;
    // The inscribed circle is wholly contained in this face even at its narrowest.
    const edge = (0.81 - Math.hypot(u, v)) * this.radius;
    if (edge < -50_000) return -50_000;
    const n = this.warp;
    const a = u + 0.095 * n(3 * u + face * 11, 3 * v) + 0.025 * n(13 * u, 13 * v + face);
    const b = v + 0.09 * n(3 * u, 3 * v + face * 13 + 5) + 0.023 * n(13 * u + 32, 13 * v);
    let score = -Infinity;
    for (const l of lobes) {
      const dx = a - l.x,
        dz = b - l.z;
      const norm = Math.hypot((dx * l.c + dz * l.s) / l.w, (dz * l.c - dx * l.s) / l.h);
      score = Math.max(score, (1 - norm) * Math.min(l.w, l.h));
    }
    let shore = Math.min(edge, (score + 0.006 * n(47 * u + face, 47 * v)) * this.radius);
    if (face === 0 && z < 0) {
      // The introductory river valley opens into a broad tidal inlet to the north.
      const run = Math.max(0, -z - 6000);
      const axis = 160 + run * 0.13 * Math.sin(run / 32000);
      shore = Math.min(shore, Math.max(z + 6000, Math.abs(x - axis) - (80 + run * 0.23)));
    }
    return Math.max(-50_000, shore);
  }
  private shoreCorner(i: number, j: number): number {
    const key = (i + 8192) * 16384 + j + 8192;
    let value = this.corners.get(key);
    if (value === undefined) {
      value = this.coast(i * GRID, j * GRID);
      if (this.corners.size >= 8192) this.corners.clear();
      this.corners.set(key, value);
    }
    return value;
  }
  /** Adjacent terrain samples share four macro samples, including either side of a chunk edge. */
  macroShore(x: number, z: number): number {
    if (!CONTINENTS[chartAt(x, z)]) return -50_000;
    const gx = x / GRID,
      gz = z / GRID,
      ix = Math.floor(gx),
      iz = Math.floor(gz);
    if (ix !== this.lastX || iz !== this.lastZ) {
      this.lastA = this.shoreCorner(ix, iz);
      this.lastB = this.shoreCorner(ix + 1, iz);
      this.lastC = this.shoreCorner(ix, iz + 1);
      this.lastD = this.shoreCorner(ix + 1, iz + 1);
      this.lastX = ix;
      this.lastZ = iz;
    }
    const ux = gx - ix;
    return lerp(lerp(this.lastA, this.lastB, ux), lerp(this.lastC, this.lastD, ux), gz - iz);
  }
  /** Resolve coves, spits and small scallops on the terrain grid. Landmarks
   * outside the coastal strip retain the original continental survey. */
  shore(x: number, z: number): number {
    const coast = this.macroShore(x, z);
    const distance = Math.abs(coast);
    if (distance >= 165) return coast;
    const bays = this.warp(x / 172 + 4.2, z / 172 - 13.8);
    const inlets = this.warp(x / 51 - 24.4, z / 51 + 3.9);
    const edge = this.warp(x / 18 + 3.7, z / 18 + 12.4);
    const detail = 19 * bays + 6.4 * inlets + 1.65 * edge;
    return coast + detail * (1 - smoothstep(32, 165, distance));
  }

  region(x: number, z: number) {
    return CONTINENTS[chartAt(x, z)];
  }
  /** The dry province extends through its river oases and fades out offshore. */
  dryClimate(x: number, z: number, shore?: number): number {
    if ((this.region(x, z)?.moisture ?? 0) >= -0.25) return 0;
    return smoothstep(-2400, 0, shore ?? this.shore(x, z));
  }
  ocean(x: number, z: number): string {
    const n = this.direction(x, z);
    if (n.y < -0.45) return OCEANS.south.name;
    return n.x > 0 ? OCEANS.east.name : OCEANS.west.name;
  }
  /** Sand cover at the back of the beach, with a locally varying transition into meadow. */
  beachCover(x: number, z: number, shore = this.shore(x, z)): number {
    if (shore <= 90) return 1;
    if (shore >= 240) return 0;
    const width = 165 + 45 * this.warp(x / 960, z / 960);
    return 1 - smoothstep(width - 30, width + 30, shore);
  }
  /** The steepest part of the beach is the face washed by each wave. */
  beachRise(shore: number): number {
    return Math.min(shore * 0.014, 2.3) + 0.36 * (1 - Math.exp(-shore / 9)) * (1 - smoothstep(15, 78, shore));
  }

  /** Shallow wading zone followed by a gently shelving seabed. */
  coastalHeight(shore: number, inland: number, sea: number): number {
    if (shore >= 450) return inland;
    if (shore <= -2400) return sea - 48;
    if (shore < 0) {
      const offshore = -shore;
      const shallows = 1.52 * (1 - Math.exp(-offshore / 16.5));
      const shelf = 3.48 * smoothstep(85, 390, offshore);
      return sea - shallows - shelf - 43 * smoothstep(260, 2400, offshore);
    }
    return lerp(sea + this.beachRise(shore), inland, smoothstep(110, 450, shore));
  }
}
