import * as THREE from 'three';
import { color } from '@/content/palette';
import { ALWAYS_COLOR } from '@/engine/render/geometry-builder';
import { FISH_SPECIES, type FishKind, type FishSpecies } from '@/content/fish';

type Point = readonly [number, number, number];
type Ray = readonly [Point, Point];

// +X is the nose, Y is up. The transverse half-width, back and belly ordinates
// are thousandths of the unscaled mesh. Keep X in the tail shader's coordinate space.
const stations = [-470, -390, -305, -218, -110, 0, 112, 202, 279, 348, 410, 446] as const;
type Row = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];
type Profile = {
  width: Row;
  back: Row;
  belly: Row;
  // X of lobe tips and fork, height, lower-to-upper lobe ratio.
  fork: [number, number, number, number];
  // Dorsal insertion, trailing end, peak height above back, sweep.
  dorsal: [number, number, number, number];
};
const profiles: Record<FishKind, Profile> = {
  minnow: {
    width: [14, 26, 42, 58, 73, 83, 92, 91, 83, 68, 41, 19],
    back: [40, 51, 66, 91, 118, 132, 137, 128, 106, 81, 50, 24],
    belly: [-24, -32, -52, -75, -103, -121, -126, -115, -94, -72, -39, -9],
    fork: [-632, -540, 163, 0.97],
    dorsal: [62, -120, 85, 66],
  },
  crucian: {
    width: [14, 28, 46, 64, 84, 102, 108, 97, 81, 64, 39, 19],
    back: [38, 51, 74, 107, 141, 159, 162, 146, 112, 76, 35, 13],
    belly: [-22, -36, -65, -89, -110, -124, -132, -125, -102, -79, -54, -32],
    fork: [-632, -563, 144, 0.9],
    dorsal: [108, -279, 68, 54],
  },
  carp: {
    width: [16, 31, 49, 67, 86, 99, 105, 97, 82, 68, 44, 25],
    back: [46, 67, 88, 114, 144, 160, 161, 142, 113, 69, 16, -13],
    belly: [-22, -38, -63, -86, -111, -129, -136, -131, -116, -91, -69, -55],
    fork: [-657, -562, 146, 0.98],
    dorsal: [109, -315, 88, 68],
  },
  trout: {
    width: [12, 26, 44, 59, 78, 92, 100, 98, 87, 69, 43, 17],
    back: [36, 55, 82, 106, 134, 147, 144, 129, 106, 78, 44, 21],
    belly: [-23, -38, -63, -88, -114, -131, -133, -118, -98, -74, -46, -23],
    fork: [-639, -598, 149, 0.94],
    dorsal: [66, -135, 82, 58],
  },
  koi: {
    width: [16, 30, 49, 66, 86, 101, 112, 109, 93, 74, 57, 29],
    back: [42, 60, 83, 107, 133, 149, 145, 127, 97, 65, 23, -3],
    belly: [-20, -36, -64, -85, -110, -124, -133, -131, -118, -95, -63, -44],
    fork: [-675, -588, 145, 0.91],
    dorsal: [112, -310, 76, 94],
  },
  mackerel: {
    width: [9, 20, 38, 58, 81, 96, 101, 93, 78, 55, 29, 12],
    back: [24, 39, 65, 96, 128, 145, 146, 133, 106, 70, 35, 11],
    belly: [-17, -30, -54, -84, -114, -134, -137, -122, -100, -70, -40, -19],
    fork: [-666, -518, 173, 0.98],
    dorsal: [154, -40, 102, 72],
  },
  seabream: {
    width: [13, 27, 46, 67, 86, 97, 105, 100, 84, 58, 34, 15],
    back: [36, 49, 84, 123, 151, 165, 165, 149, 120, 74, 25, -4],
    belly: [-24, -39, -64, -92, -121, -135, -140, -127, -107, -85, -62, -39],
    fork: [-644, -535, 146, 0.91],
    dorsal: [208, -284, 74, 53],
  },
  bluefin: {
    width: [8, 19, 38, 61, 82, 103, 110, 105, 88, 63, 33, 14],
    back: [23, 37, 64, 97, 126, 147, 153, 137, 106, 67, 31, 8],
    belly: [-14, -26, -52, -83, -115, -138, -147, -139, -110, -78, -41, -21],
    fork: [-670, -508, 181, 1],
    dorsal: [152, -72, 95, 90],
  },
};

// Leave a four-pixel border for the mip chain on both sides of every atlas tile.
export const FISH_TILE = 256;
export const FISH_MARGIN = 4;

export function fishShape(
  species: FishSpecies = FISH_SPECIES[3]!,
  atlasSlot = 0,
  atlasSlots = 1,
): THREE.BufferGeometry {
  const positions: number[] = [],
    uv: number[] = [],
    indices: number[] = [];
  const point = (x: number, y: number, z: number, u: number, v: number) => {
    positions.push(x, y * species.height, z * species.width);
    const tileU = (FISH_MARGIN + u * (FISH_TILE - 2 * FISH_MARGIN)) / FISH_TILE;
    uv.push((atlasSlot + tileU) / atlasSlots, v);
    return positions.length / 3 - 1;
  };
  const { key } = species;
  const { width, back, belly, dorsal, fork } = profiles[key];
  const fast = key === 'mackerel' || key === 'bluefin';
  // Linear interpolation mirrors the skin triangles so roots remain embedded
  // even at the needle-thin caudal peduncle of an open-water species.
  const sample = (values: Row, x: number) => {
    const i = THREE.MathUtils.clamp(
      stations.findIndex((at) => at >= x),
      1,
      stations.length - 1,
    );
    return THREE.MathUtils.mapLinear(x, stations[i - 1]!, stations[i]!, values[i - 1]!, values[i]!);
  };
  const sides = 12;
  for (let i = 0; i < stations.length; i++) {
    const x = stations[i]!,
      mid = (back[i]! + belly[i]!) / 2,
      radius = (back[i]! - belly[i]!) / 2;
    for (let j = 0; j < sides; j++) {
      const a = (j * 2 * Math.PI) / sides;
      const latitude = Math.asin(Math.sin(a)) / Math.PI + 0.5;
      point(
        x / 1000,
        (mid + radius * Math.sin(a)) / 1000,
        (width[i]! * Math.cos(a)) / 1000,
        (x + 480) / 940,
        0.02 + 0.72 * latitude,
      );
    }
  }
  const centre = (i: number) => (back[i]! + belly[i]!) / 2000;
  const tail = point(-0.482, centre(0), 0, 0, 0.38),
    nose = point(0.46, centre(stations.length - 1), 0, 1, 0.38);
  for (let j = 0; j < sides; j++) {
    const next = (j + 1) % sides;
    indices.push(tail, j, next);
    for (let i = 1; i < stations.length; i++) {
      const prev = (i - 1) * sides,
        cur = i * sides;
      indices.push(prev + j, cur + j, prev + next, prev + next, cur + j, cur + next);
    }
    const last = (stations.length - 1) * sides;
    indices.push(last + j, nose, last + next);
  }

  // Work in the same thousandths as the stations. Each strip maps along the
  // painted rays. Add a shallow fold only on the large, flexible caudal lobes.
  function membrane(rays: readonly Ray[], fold = 0) {
    const stride = fold ? 3 : 2;
    rays.forEach(([base, edge], i) => {
      const v = 0.8 + (0.18 * i) / (rays.length - 1);
      for (let j = 0; j < stride; j++) {
        const t = j / (stride - 1);
        const k = point(
          THREE.MathUtils.lerp(base[0], edge[0], t) / 1000,
          THREE.MathUtils.lerp(base[1], edge[1], t) / 1000,
          (THREE.MathUtils.lerp(base[2], edge[2], t) + (t === 0.5 ? fold * Math.cos(i * 2.1) : 0)) / 1000,
          0.02 + t * 0.96,
          v,
        );
        if (i && j) indices.push(k - stride - 1, k - stride, k - 1, k - 1, k - stride, k);
      }
    });
  }
  const [tip, notch, span, lower] = fork;
  const roots = [-0.86, -0.67, -0.48, -0.24, 0, 0.24, 0.48, 0.67, 0.86];
  const forkX = [
    notch,
    fast ? 0.73 * notch + 0.27 * tip : 0.54 * notch + 0.46 * tip,
    tip + (fast ? 65 : 21),
    tip,
    tip + (fast ? 14 : 39),
  ];
  const forkY = [0, 0.34, fast ? 0.7 : 0.77, 1, fast ? 0.83 : 0.95];
  membrane(
    roots.map((f, i): Ray => {
      const side = Math.sign(f),
        k = Math.abs(i - 4);
      const x = -469 + 40 * Math.abs(f);
      const height = span * species.tail * (side < 0 ? lower : 1);
      const wrist = centre(0) * 1000;
      return [
        [x, wrist + Math.abs(f) * (sample(side < 0 ? belly : back, x) - wrist), 0],
        [forkX[k]!, wrist + side * forkY[k]! * height, -side * k * 2],
      ];
    }),
    fast ? 2.5 : 6,
  );

  function median(row: Row, start: number, end: number, peak: number, sweep: number, shape: number[]) {
    const dir = row === back ? 1 : -1;
    membrane(
      shape.map((fraction, i): Ray => {
        const t = i / (shape.length - 1);
        const x = THREE.MathUtils.lerp(start, end, t);
        const y = sample(row, x);
        return [
          [x, y - dir * 4, 0],
          [
            x - sweep * Math.sin(t * Math.PI * 0.75) - 6,
            y + dir * peak * fraction,
            Math.sin(t * Math.PI) * 6,
          ],
        ];
      }),
    );
  }
  const [start, end, peak, sweep] = dorsal;
  const crest =
    key === 'seabream'
      ? [0.2, 0.95, 0.7, 1, 0.7, 0.98, 0.58, 0.87, 0.48, 0.7, 0.4, 0.13]
      : end < -220
        ? [0.12, 1, 0.89, 0.64, 0.46, 0.4, 0.43, 0.19]
        : [0.1, 0.83, 1, 0.86, 0.52, 0.09];
  median(back, start, end, peak * species.dorsal, sweep, crest);
  median(belly, -142, -251, fast ? 55 : 44, 54, [0.12, 1, 0.81, 0.16]);
  if (key === 'trout') median(back, -283, -335, 33, 18, [0.1, 1, 0.9, 0.25]);
  if (fast) {
    median(back, -134, -245, key === 'bluefin' ? 73 : 47, 63, [0.11, 1, 0.69, 0.18]);
    // Small finlets run along both edges of the narrowing tail wrist.
    for (const row of [back, belly]) {
      const dir = row === back ? 1 : -1;
      for (let x = -312; x > -441; x -= 43) {
        const y = sample(row, x);
        const a = point(x / 1000, (y - dir * 3) / 1000, 0, 0.07, 0.86);
        point((x - 26) / 1000, (sample(row, x - 26) - dir * 3) / 1000, 0, 0.1, 0.9);
        point((x - 32) / 1000, (y + dir * 19) / 1000, 0, 0.95, 0.88);
        indices.push(a, a + 1, a + 2);
      }
    }
  }

  for (const side of [-1, 1]) {
    // Broad, cupped paddles on the koi and a long leading ray on the bluefin.
    const reach = key === 'bluefin' ? 254 : key === 'koi' ? 213 : key === 'seabream' ? 183 : 149;
    const spread = key === 'koi' ? 114 : fast ? 54 : 84;
    const shoulder = sample(width, 162);
    membrane(
      [0.16, 0.78, 1, 0.87, 0.4].map((t, i): Ray => {
        const x = 184 - i * 13,
          y = -19 - 10 * i;
        const root = sample(width, x) * (0.91 - 0.023 * i);
        return [
          [x, y, side * root],
          [x - t * reach, y - 10 - i * 6, side * (shoulder + spread * t)],
        ];
      }),
    );
    membrane(
      [0.35, 1, 0.54].map((t, i): Ray => {
        const x = 37 - i * 20;
        return [
          [x, sample(belly, x) + 23, side * 42],
          [x - 86 * t, sample(belly, x) - 43 * t, side * (44 + 32 * t)],
        ];
      }),
    );
    if (key === 'carp' || key === 'koi') {
      // One short barbel per corner of the mouth.
      const y = centre(stations.length - 1) * 1000;
      membrane([
        [
          [436, y, side * 23],
          [398, y - 39, side * 50],
        ],
        [
          [438, y - 6, side * 21],
          [396, y - 43, side * 49],
        ],
      ]);
    }
  }
  const mesh = new THREE.BufferGeometry();
  mesh.setIndex(indices);
  mesh.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  mesh.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const count = positions.length / 3;
  mesh.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(count).fill(color('teal')), 1));
  mesh.setAttribute('aSurface', new THREE.BufferAttribute(new Float32Array(count).fill(ALWAYS_COLOR), 1));
  mesh.computeVertexNormals();
  mesh.computeBoundingSphere();
  return mesh;
}
