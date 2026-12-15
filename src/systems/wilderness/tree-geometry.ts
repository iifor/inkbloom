import { growTree, type Habit } from './tree-growth';
import { sprayU } from '@/engine/render/crown-sprays';
// Closed, smooth foliage volumes. Their silhouettes also go into the sun's depth pass.
// The live wilderness instances the same indexed templates throughout the streamed world.
import * as THREE from 'three';
import { color } from '@/content/palette';
import { GeometryBuilder, TREE_FOLIAGE } from '@/engine/render/geometry-builder';
import { WATER_LEVEL } from '@/world/wilderness/water-level';
import type { Tree } from '@/world/wilderness/chunk';

const TAU = Math.PI * 2;

class TreeMesh {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly indices: number[] = [];

  point(x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
    const index = this.positions.length / 3;
    this.positions.push(x, y, z);
    const length = Math.hypot(nx, ny, nz);
    this.normals.push(nx / length, ny / length, nz / length);
    return index;
  }

  join(lower: number[], upper: number[]): void {
    for (let i = 0; i < lower.length; i++) {
      const j = (i + 1) % lower.length;
      this.indices.push(lower[i]!, upper[i]!, lower[j]!, lower[j]!, upper[i]!, upper[j]!);
    }
  }

  cap(ring: number[], pole: number, top: boolean): void {
    for (let i = 0; i < ring.length; i++) {
      const next = ring[(i + 1) % ring.length]!;
      this.indices.push(pole, top ? next : ring[i]!, top ? ring[i]! : next);
    }
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    g.setIndex(this.indices);
    return g;
  }
}

/** A spray at the edge of a bough. The slender folded leaves share its light and cast real shadows. */
function cedarSprig(
  mesh: TreeMesh,
  x: number,
  y: number,
  z: number,
  angle: number,
  size: number,
): void {
  const dx = Math.cos(angle),
    dz = Math.sin(angle);
  const point = (along: number, side: number, lift: number, ny: number) =>
    mesh.point(
      x + size * (dx * along - dz * side),
      y + size * lift,
      z + size * (dz * along + dx * side),
      dx,
      ny,
      dz,
    );
  const triangle = (a: number, b: number, c: number) => mesh.indices.push(a, b, c, a, c, b);
  const end = point(1, 0, -0.32, 0.3);
  triangle(point(0, -0.03, 0, 0.4), point(0, 0.03, 0, 0.4), end);
  // Four pairs of needles attach to the same drooping shoot, with shorter tips near the bud.
  for (let i = 0; i < 4; i++) {
    const t = i * 0.21;
    for (const side of [-1, 1]) {
      const reach = t + (1 - t) * 0.42;
      const spread = side * (0.34 - 0.23 * t);
      triangle(
        point(t, 0, -0.32 * t, 0.42),
        point(t + 0.14, spread * 0.2, -0.32 * t + 0.025, 0.88),
        point(reach, spread, -0.32 * reach - 0.13, 0.31),
      );
    }
  }
}

/** A bank of foliage: centre x, y, z, then width (x and z) and height. */
type Lump = readonly [x: number, y: number, z: number, width: number, height: number];

/**
 * Foliage lumps, closed and smooth. Their normals are bent towards the direction out from
 * `centre` (normal transfer, by `transfer`): light then falls on the crown as one soft volume,
 * lit on the sun's side and shaded on the other, with only a little variation from lump to
 * lump, the way a painted tree reads; each lump's own normals alone make a cluster of balls.
 */
/** How finely foliage is built: near by, from a field away (a great tree), or far off. */
type Detail = 'mid' | 'far' | 'remote' | 'fan';
const RINGS: Record<Detail, { sides: number; latitudes: readonly number[] }> = {
  mid: { sides: 8, latitudes: [-0.72, -0.04, 0.73] },
  far: { sides: 7, latitudes: [-0.55, 0.59] },
  remote: { sides: 5, latitudes: [-0.52, 0.56] },
  fan: { sides: 4, latitudes: [-0.12] },
};

function foliage(
  mesh: TreeMesh,
  lumps: readonly Lump[],
  detail: Detail,
  centre: readonly [number, number, number],
  transfer: number,
  layered: boolean,
): void {
  const [cx, cy, cz] = centre;
  /** A point on a lump with its own normal (nx, ny, nz), bent towards the crown's. */
  const point = (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => {
    const own = Math.hypot(nx, ny, nz) || 1;
    const ox = x - cx;
    const oy = y - cy;
    const oz = z - cz;
    const out = Math.hypot(ox, oy, oz) || 1;
    return mesh.point(
      x,
      y,
      z,
      (nx / own) * (1 - transfer) + (ox / out) * transfer,
      (ny / own) * (1 - transfer) + (oy / out) * transfer,
      (nz / own) * (1 - transfer) + (oz / out) * transfer,
    );
  };
  lumps.forEach(([x, y, z, width, height], k) => {
    const bottom = point(x, y - height, z, 0, -1, 0);
    let previous: number[] = [];
    const { sides, latitudes } = RINGS[detail];
    for (const latitude of latitudes) {
      const ring: number[] = [];
      for (let i = 0; i < sides; i++) {
        const a = (TAU * i) / sides + k * 1.7 + 0.12 * Math.sin(latitude * 2 + k);
        const nx = Math.cos(a) * Math.cos(latitude),
          nz = Math.sin(a) * Math.cos(latitude);
        const scallop =
          1 +
          0.094 * Math.cos(5 * a + k - latitude) +
          0.066 * Math.sin(3 * a + latitude * 3) +
          0.036 * Math.sin(9 * a + 5 * latitude + k);
        // A sloping shelf of overlapping lobes, flatter underneath and
        // swept towards the twig above. Vary the shoulders between tiers.
        const ny = Math.sin(latitude);
        const lobe = layered ? Math.sin(3 * a + k * 1.45 + ny * 0.72) : 0;
        // Four-corner fans cannot resolve nine lobes. Keep their outline
        // close to the supporting branch instead of aliasing into long spikes.
        const coarse = detail === 'fan' || detail === 'remote';
        const shoulder = layered ? (1 + (coarse ? 0.06 : 0.14) * lobe - 0.13 * ny) : 1;
        const radius = (coarse ? 1 + 0.36 * (scallop - 1) : scallop) * shoulder;
        const lean = layered ? 0.18 * ny : 0;
        ring.push(
          point(
            x + width * (nx * radius + lean * Math.cos(k)),
            y + height * (ny + (0.13 * Math.sin(4 * a + k) + 0.24 * lobe) * Math.cos(latitude) * (coarse ? 0.52 : 1)),
            z + width * (nz * radius + lean * Math.sin(k)),
            nx,
            ny + 0.12 * Math.cos(5 * a + k) + (layered ? 0.52 * ny + 0.23 * lobe : 0),
            nz,
          ),
        );
      }
      if (previous.length) mesh.join(previous, ring);
      else mesh.cap(ring, bottom, false);
      previous = ring;
    }
    mesh.cap(previous, point(x, y + height, z, 0, 1, 0), true);
  });
}

/** How far foliage normals bend towards the whole crown's (see foliage). */
const NORMAL_TRANSFER = 0.6;


// A convex fold along the midrib keeps each painted bough readable from
// below and from the side. Place it in the tree, never facing the camera.
function crownFringe(banks: readonly Lump[], count: number, aspect: number, profile = 0, layers?: readonly number[]) {
  const mesh = new TreeMesh();
  const uv: number[] = [];
  const flex: number[] = [];
  banks.forEach(([x, y, z, r, h], i) => {
    const layer = layers?.[i] ?? 1;
    // Dense inner fans tuck into the fork. Terminal sprays are fewer,
    // narrower and biased towards the outward direction of their shoot.
    const density = layer === 1 || profile === 2 ? count : 6;
    const heading = Math.atan2(z, x);
    for (let j = 0; j < density; j++) {
      const phase = i * 7.3 + j * 3.78;
      // Interleave three whorls. Each tier spans a full turn so a
      // side view never collapses an entire tuft into a single plane.
      const tier = j % 3;
      const spoke = Math.floor(j / 3) * TAU / Math.ceil((density - tier) / 3);
      const azimuth = spoke + tier * 1.14 + i * 0.83;
      const angle = heading + azimuth - (layer === 2 ? 0.62 * Math.sin(azimuth) : 0) + 0.19 * Math.sin(phase);
      const dx = Math.cos(angle), dz = Math.sin(angle);
      // Wrap a high cap and two staggered skirts around each fork. Offset
      // the feet as well as the tips so the cards don't all intersect at
      // the centre of a visible star. The low skirt droops outwards.
      const tile = (i + 3 * j) % 4;
      const lift = [0.94, 0.56, -0.78][tier]! + 0.22 * Math.cos(phase * 0.83);
      const rootHeight = [0.02, -0.41, 0.23][tier]!;
      const rootRadius = [-0.17, 0.12, 0.26][tier]!;
      const breadth = r * (0.97 - 0.092 * layer + 0.13 * Math.cos(phase));
      const reach = (tier === 0 ? 0.74 : tier === 1 ? 0.91 : 0.96) + 0.16 * Math.cos(phase)
        + (layer === 2 ? 0.18 : 0);
      const flat = tier === 1 || j >= 3;
      const sides = flat ? [-1, 1] : [-1, 0, 1];
      const twist = 0.32 * Math.sin(phase + 1.17);
      const start = mesh.positions.length / 3;
      for (const t of [0, 1]) {
        for (const side of sides) {
          const across = t === 0 ? side * 0.46 : side;
          const edge = Math.abs(across);
          const radius = r * ((1 - t) * rootRadius + t * reach - 0.19 * edge);
          const lateral = across * breadth * Math.cos(twist) + t * 0.21 * r * Math.cos(phase);
          const up = h * (t * lift + (1 - t) * rootHeight) +
              aspect * (breadth * (across * Math.sin(twist) - 0.11 * edge) + r * lift * t * 0.13);
          const bias = 0.56;
          const surface = 0.36 + 0.39 * t;
          mesh.point(x + dx * radius - dz * lateral, y + up, z + dz * radius + dx * lateral,
            dx * surface + bias * x - dz * across * 0.45,
            0.15 + (t * lift + (1 - t) * rootHeight) * 0.68 + 0.22 * t - 0.14 * edge,
            dz * surface + bias * z + dx * across * 0.45);
          // 1..6 encode layer and whether this vertex is free to flutter.
          flex.push(1 + 2 * layer + t);
          uv.push(sprayU(tile, profile, across), (Math.floor(tile / 2) + 1 - t) / 2);
        }
      }
      const stride = sides.length;
      for (let k = start; k < start + stride - 1; k++) {
        const next = k + stride;
        mesh.indices.push(k, k + 1, next, k + 1, next + 1, next,
          k, next, k + 1, k + 1, next, next + 1);
      }
    }
  });
  const geometry = mesh.geometry();
  geometry.setAttribute('crownFlex', new THREE.Uint8BufferAttribute(flex, 1));
  geometry.setAttribute('crownUv', new THREE.Float32BufferAttribute(uv, 2));
  return geometry;
}

function deciduous(habit: Habit) {
  const growth = growTree(habit);
  const mesh = new TreeMesh();
  // Keep the lower forks and side shoots in silhouette as the painted leaves
  // give way to solid clumps. Each smaller fan costs only eight triangles.
  const mantle = growth.leaves.filter((_, i) => growth.layers[i] === 1);
  const tips = mantle.slice(growth.banks.length);
  // Approximate the outer reach of the painted shoots, not just the
  // volume at their base. Keep room for sky between the separate forks.
  const banks = growth.banks.map(([x,y,z,r,h]): Lump => [0.94*x,y,0.94*z,1.16*r,1.23*h]);
  foliage(mesh, banks, 'remote', [0, 0.89, 0], 0.51, true);
  foliage(mesh, tips, 'fan', [0, 0.89, 0], 0.42, true);
  const profile = { oak: 0, maple: 1, spire: 3, blossom: 3 }[habit];
  return {
    crown: crownFringe(growth.leaves, 9, 1, profile, growth.layers),
    far: mesh.geometry(),
    wood: treeWood(false, growth),
    farWood: treeWood(true, growth),
  };
}

/**
 * A great old tree's crown, in tree heights (y) and crown radii (x, z): a low, wide ring of
 * lumps over the spreading limbs, a smaller ring above, two on top. Flattened banks of leaves
 * with sky between them, the way a camphor tree stands over a field.
 */
const GREAT: readonly Lump[] = [
  ...Array.from({ length: 7 }, (_, i): Lump => {
    const a = (TAU * i) / 7 + 0.3 + 0.17 * Math.sin(i * 2.8);
    const r = 0.7 + 0.12 * Math.sin(i * 2.3);
    return [
      r * Math.cos(a),
      0.56 + 0.076 * Math.sin(i * 1.7),
      r * Math.sin(a),
      0.38 + 0.06 * Math.cos(i),
      0.14 + 0.022 * Math.sin(i),
    ];
  }),
  ...Array.from({ length: 5 }, (_, i): Lump => {
    const a = (TAU * i) / 5 + 0.9;
    return [0.4 * Math.cos(a), 0.75 + 0.03 * Math.sin(i * 2.1), 0.4 * Math.sin(a), 0.34, 0.15];
  }),
  // a rounded top: the dome of the crown
  [-0.08, 0.9, 0.06, 0.3, 0.14],
  [0.14, 0.94, -0.1, 0.24, 0.12],
];

function greatCrown(): THREE.BufferGeometry {
  const mesh = new TreeMesh();
  // a great tree is seen across a whole field: even far off it keeps a rounded outline
  foliage(mesh, GREAT, 'mid', [0, 0.62, 0], 0.53, true);
  return mesh.geometry();
}

// Outline of a cedar spray in branch coordinates (reach, breadth). Three unequal tips
// let the sky show between neighbouring sprays even from directly under the tree.
const SPRAY = [
  [0.03, 0],
  [0.22, -0.32],
  [0.53, -0.53],
  [0.83, -0.51],
  [0.72, -0.27],
  [0.99, -0.24],
  [0.91, -0.09],
  [1.14, 0.05],
  [0.82, 0.17],
  [0.92, 0.38],
  [0.65, 0.33],
  [0.65, 0.53],
  [0.37, 0.44],
  [0.16, 0.23],
] as const;
// Clip each sharp corner to a pair of rounded shoulders, keeping the notches between tips.
const sprayRim = SPRAY.flatMap(([x, z], i) => {
  const [ex, ez] = SPRAY[(i + 1) % SPRAY.length]!;
  return [
    [x * 0.88 + ex * 0.12, z * 0.88 + ez * 0.12],
    [x * 0.15 + ex * 0.85, z * 0.15 + ez * 0.85],
  ] as const;
});

function cedarCrown(distant: boolean): THREE.BufferGeometry {
  const mesh = new TreeMesh();
  const tiers = [
    [0.35, 1.16, 7],
    [0.95, 1.02, 6],
    [1.55, 0.91, 6],
    [2.1, 0.73, 5],
    [2.59, 0.54, 4],
    [2.99, 0.37, 3],
    [3.28, 0.2, 3],
  ] as const;
  tiers.forEach(([y, spread, count], tier) => {
    const outer: number[] = [];
    for (let b = 0; b < count; b++) {
      const phase = b * 7.13 + tier * 2.19;
      const angle = (b / count) * TAU + tier * 2.38 + 0.13 * Math.sin(phase);
      const dx = Math.cos(angle),
        dz = Math.sin(angle);
      // Older lower branches grow out beyond the upper whorls.
      const reach = spread * (1.18 - 0.025 * tier + 0.19 * Math.sin(phase + 2));
      const root = y + 0.15 * Math.cos(phase);
      const lean = 0.14 * Math.sin(tier * 0.8);
      const vertex = (along: number, side: number, lift: number, nx: number, ny: number, nz: number) =>
        mesh.point(
          lean + reach * (dx * along - dz * side),
          root - spread * ((0.42 - 0.028 * tier) * along + 0.21 * Math.sin(Math.PI * along)) + lift,
          reach * (dz * along + dx * side),
          dx * nx - dz * nz,
          ny,
          dz * nx + dx * nz,
        );
      if (distant) {
        outer.push(vertex(1.21, 0, -0.02, 1, 0.1, 0), vertex(0.81, 0.36, 0.03, 0.8, 0.18, 0.4));
        continue;
      }
      const rim = (tier >= 3 ? SPRAY : sprayRim).map(([along, side]) =>
        vertex(
          along,
          side * 0.84,
          spread * (0.1 * along * along - Math.abs(side) * 0.4 + 0.07 * Math.sin(phase + 9 * side)),
          along - 0.32,
          0.03,
          side * 1.8,
        ),
      );
      // Retain the notches but skip the bevels and hidden inner rings up high.
      if (tier >= 3) {
        mesh.cap(rim, vertex(0.38, -0.04, 0.3 * spread + 0.025, 0.45, 1, -0.1), true);
        mesh.cap(rim, vertex(0.41, -0.02, -0.21 * spread, 0.1, -1, 0), false);
      } else {
        const shoulder = SPRAY.map(([along, side]) =>
          vertex(
            0.15 + along * 0.6,
            side * 0.64,
            spread * (0.25 - Math.abs(side) * 0.31 + 0.03 * Math.sin(phase + side * 8)),
            along * 0.67,
            0.68,
            side * 0.94,
          ),
        );
        for (let i = 0; i < shoulder.length; i++) {
          const j = (i + 1) % shoulder.length;
          mesh.indices.push(
            rim[i * 2]!,
            shoulder[i]!,
            rim[i * 2 + 1]!,
            rim[i * 2 + 1]!,
            shoulder[i]!,
            shoulder[j]!,
            rim[i * 2 + 1]!,
            shoulder[j]!,
            rim[j * 2]!,
          );
        }
        mesh.cap(shoulder, vertex(0.38, -0.04, 0.3 * spread + 0.025, 0.45, 1, -0.1), true);
        // Roll the underside in towards the branch, following the notched rim even from below.
        const underside = SPRAY.filter((_, i) => i % 2 === 0).map(([along, side]) =>
          vertex(
            0.16 + along * 0.66,
            side * 0.46,
            -spread * (0.13 + 0.1 * Math.abs(side)),
            along - 0.35,
            -0.68,
            side * 1.48,
          ),
        );
        for (let i = 0; i < underside.length; i++) {
          const k = i * 4;
          const next = underside[(i + 1) % underside.length]!;
          mesh.indices.push(
            underside[i]!,
            rim[k]!,
            rim[k + 1]!,
            underside[i]!,
            rim[k + 1]!,
            rim[k + 2]!,
            underside[i]!,
            rim[k + 2]!,
            next,
            next,
            rim[k + 2]!,
            rim[k + 3]!,
            next,
            rim[k + 3]!,
            rim[(k + 4) % rim.length]!,
          );
        }
        mesh.cap(underside, vertex(0.41, -0.02, -0.21 * spread, 0.1, -1, 0), false);
      }
      // Concentrate needles on exposed tips. High whorls are short
      // enough that one spray already spans the visible end.
      for (const i of tier >= 4 ? [7] : [2, 7, 11]) {
        const p = rim[tier >= 3 ? i : i * 2]! * 3;
        cedarSprig(
          mesh,
          mesh.positions[p]! - dx * 0.045,
          mesh.positions[p + 1]!,
          mesh.positions[p + 2]! - dz * 0.045,
          angle + 1.3 * SPRAY[i]![1],
          (0.24 + 0.05*Math.sin(phase+i)) * spread,
        );
      }
    }
    if (distant) {
      mesh.cap(outer, mesh.point(0, y + spread * 0.46, 0, 0, 1, 0), true);
      mesh.cap(outer, mesh.point(0, y - spread * 0.24, 0, 0, -1, 0), false);
    }
  });
  // Inner needles keep the sunlit sprays attached to a continuous, tapering spire.
  let inner: number[] = [];
  for (const [y, radius] of [
    [0.2, 0.32],
    [1.2, 0.37],
    [2.15, 0.27],
    [2.9, 0.19],
    [3.34, 0.08],
  ] as const) {
    const next = Array.from({ length: 7 }, (_, i) => {
      const a = (TAU * i) / 7;
      return mesh.point(
        0.035 * Math.sin(y * 2) + radius * Math.cos(a),
        y + 0.06 * Math.sin(3 * a),
        radius * Math.sin(a),
        Math.cos(a),
        0.3,
        Math.sin(a),
      );
    });
    if (inner.length) mesh.join(inner, next);
    inner = next;
  }
  mesh.cap(inner, mesh.point(0.02, 3.52, 0.02, 0, 1, 0), true);
  // A slender, slightly bent new leader above the last whorl.
  const ring = Array.from({ length: 7 }, (_, i) => {
    const a = (TAU * i) / 7;
    return mesh.point(
      -0.05 + 0.14 * Math.cos(a),
      3.19 + 0.08 * Math.sin(3 * a),
      0.14 * Math.sin(a),
      Math.cos(a),
      0.4,
      Math.sin(a),
    );
  });
  mesh.cap(ring, mesh.point(0.06, 3.57, 0.04, 0, 1, 0), true);
  mesh.cap(ring, mesh.point(-0.05, 2.91, 0, 0, -1, 0), false);
  return mesh.geometry();
}

type Section = readonly [x: number, y: number, z: number, radius: number];
/** A tapering limb through the given sections, capped at its end. */
function limbOf(mesh: TreeMesh, sections: readonly Section[], sides: number): void {
  {
    let previous: number[] = [];
    for (const [x, y, z, radius] of sections) {
      const ring = Array.from({ length: sides }, (_, i) => {
        const a = (TAU * i) / sides;
        return mesh.point(
          x + radius * Math.cos(a),
          y,
          z + radius * Math.sin(a),
          Math.cos(a),
          0.08,
          Math.sin(a),
        );
      });
      if (previous.length) mesh.join(previous, ring);
      previous = ring;
    }
    const [x, y, z] = sections[sections.length - 1]!;
    mesh.cap(previous, mesh.point(x, y, z, 0, 1, 0), true);
  }
}

// Rotate the rings with each bough. Horizontal branches and flared roots
// collapse to thin ribbons if every cross-section stays horizontal.
function bough(mesh: TreeMesh, knots: readonly Section[], sides: number): void {
  let last: number[] = [];
  const tangent = new THREE.Vector3(),
    axis = new THREE.Vector3(),
    side = new THREE.Vector3();
  const ref = new THREE.Vector3(0, 0, 1);
  knots.forEach(([x, y, z, radius], j) => {
    const a = knots[Math.max(j - 1, 0)]!,
      b = knots[Math.min(j + 1, knots.length - 1)]!;
    tangent.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
    if (!j && Math.abs(tangent.z) > 0.8) ref.set(1, 0, 0);
    axis.crossVectors(tangent, ref).normalize();
    side.crossVectors(axis, tangent).normalize();
    ref.copy(side);
    const ring = Array.from({ length: sides }, (_, i) => {
      const angle = (TAU * i) / sides;
      const n = axis.clone().multiplyScalar(Math.cos(angle)).addScaledVector(side, Math.sin(angle));
      return mesh.point(x + radius * n.x, y + radius * n.y, z + radius * n.z, n.x, n.y, n.z);
    });
    if (j) mesh.join(last, ring);
    last = ring;
  });
}

function roots(mesh: TreeMesh): void {
  for (let i = 0; i < 5; i++) {
    const x = Math.cos(i * 2.47),
      z = Math.sin(i * 2.47);
    const reach = 0.49 + 0.13 * Math.sin(i * 3.72);
    const bend = 0.12 * Math.cos(i * 2.56);
    bough(
      mesh,
      [
        [0.046 * x, 0.18 + 0.043 * Math.cos(i*1.9), 0.046 * z, 0.087],
        [0.21 * x - bend*z*0.35, 0.071, 0.21 * z + bend*x*0.35, 0.066],
        [reach*x - bend*z, -0.048, reach*z + bend*x, 0.012],
      ],
      5,
    );
  }
}

function treeWood(distant: boolean, growth?: ReturnType<typeof growTree>): THREE.BufferGeometry {
  const mesh = new TreeMesh();
  const limb = (sections: readonly Section[], sides: number) => limbOf(mesh, sections, sides);
  if (!growth) {
    limb(
      [
        [0, 0, 0, 0.22],
        [0.02, 0.25, 0, 0.14],
        [-0.04, 0.76, 0, 0.12],
        [0.03, 1.9, -0.02, 0.073],
        [0.05, 3.2, 0.01, 0.036],
        [0.05, 4.13, 0.025, 0.009],
      ],
      distant ? 4 : 9,
    );
  } else {
    const spine = growth.branches[0]!.knots;
    // Retain actual fork sockets even on the simpler, tapering trunk.
    const joints = [0, 3, 4, 5, 6, 7, 8, 9, 13];
    limb(distant ? joints.map((i) => spine[i]!) : spine, distant ? 3 : 8);
    for (const { order, knots } of growth.branches) {
      if (!order) continue;
      if (distant) {
        if (order === 1) {
          // Only exposed lower forks need a bend. The upper elbows are
          // hidden under the denser crown once sprays give way to volumes.
          const first = knots[0]!, last = knots[knots.length - 1]!;
          const exposed = knots.length > 3 && first[1] < 0.75;
          bough(mesh, exposed ? [first, knots[2]!, last] : [first, last], 3);
        }
      } else {
        bough(mesh, knots, order === 1 ? 4 : 3);
      }
    }
  }
  if (!distant) roots(mesh);
  return mesh.geometry();
}

/** A great old tree's trunk and limbs, in the same units as its crown: a thick bole flaring
 * into roots, and spreading limbs reaching up into the low ring of foliage. */
function greatWood(distant: boolean): THREE.BufferGeometry {
  const mesh = new TreeMesh();
  limbOf(
    mesh,
    [
      [0, -0.02, 0, 0.21],
      [0, 0.02, 0, 0.15],
      [0, 0.07, 0, 0.12],
      [0.01, 0.22, 0, 0.1],
      [0.02, 0.36, 0.01, 0.085],
      [0.03, 0.47, 0, 0.05],
    ],
    distant ? 7 : 14,
  );
  for (let i = 0; i < 7; i++) {
    const [x,y,z] = GREAT[i]!;
    const up = 0.31 + 0.044 * Math.sin(i * 2.7);
    const bend = 0.14 * Math.sin(i * 4.7);
    const elbow: Section = [x*0.45-z*bend,up*0.54+y*0.46,x*bend+z*0.45,0.037];
    bough(
      mesh,
      [[0.02,up,0,0.056],elbow,[x,y,z,0.012]],
      distant ? 4 : 7,
    );
    if (!distant) {
      const [tx,ty,tz] = GREAT[7+Math.floor(i*5/7)]!;
      bough(mesh,[[elbow[0],elbow[1],elbow[2],0.026],[tx,ty,tz,0.012]],4);
      bough(mesh,[[0,0.11,0,0.083],[x*0.29,0.031,z*0.29,0.046],
        [x*0.57+z*bend,-0.015,z*0.57-x*bend,0.009]],5);
    }
  }
  return mesh.geometry();
}

/** Culms and twigs share the same nodes. Each spray of narrow leaves
 * hangs from the end of a twig rather than an independent ball of leaves. */
function bamboo(distant: boolean) {
  const wood = new TreeMesh(), leaves = new TreeMesh();
  const uv: number[] = [], flex: number[] = [];
  const clumps: Lump[] = [];
  for (let i = 0; i < (distant ? 4 : 7); i++) {
    const a = i * 2.4 + 0.4 * Math.sin(i * 2.9);
    const dx = Math.cos(a), dz = Math.sin(a);
    const base = 0.1 + 0.16 * ((i * 0.618) % 1);
    const lean = 0.35 + 0.35 * ((i * 0.382 + 0.3) % 1);
    const tall = 0.78 + 0.22 * ((i * 0.727 + 0.5) % 1);
    const node = (t: number): Section => {
      const out = base + lean * t * t;
      return [dx * out, tall * t, dz * out, 0.021 * (1 - 0.61 * t)];
    };
    const culm: Section[] = [node(0)];
    for (let k = 1; k <= 9; k++) {
      if (distant && k !== 3 && k !== 5 && k !== 7 && k !== 9) continue;
      const t = k / 9;
      const [x,y,z,r] = node(t);
      if (!distant && k < 8) culm.push([x,y-0.009,z,r*1.3]);
      culm.push([x,y,z,r]);
      if (k < 4) continue;
      const angle = a + (k % 2 ? 1 : -1) * (0.94 + 0.39 * Math.cos(i+k));
      const size = 1 + 0.23 * Math.cos(3.7 * i + k * 2.1);
      const tx = x + 0.22 * size * Math.cos(angle);
      const tz = z + 0.22 * size * Math.sin(angle);
      const ty = y + 0.047 * size;
      bough(wood, [[x,y,z,r*0.67],[tx,ty,tz,0.003]],3);
      if (distant) {
        clumps.push([tx,ty-0.022,tz,0.31*size,0.063*size]);
        continue;
      }
      for (const j of [-1,0,1,2]) {
        const yaw = angle + (j === 2 ? -0.34 : j * 1.06);
        const u = Math.cos(yaw), v = Math.sin(yaw);
        const lift = j === 0 ? 0.068 : j === 2 ? -0.124 : -0.071 + 0.036 * Math.cos(i+2*k+j);
        const b = leaves.positions.length / 3;
        const tile = (i+k+j) % 4;
        for (const end of [0,1]) {
          for (const side of [-1,1]) {
            const reach = end * size * 0.41;
            const w = side * size * (end ? 0.205 : 0.046);
            leaves.point(tx+u*reach-v*w,ty+lift*size*end+w*0.19,tz+v*reach+u*w,u,0.6+side*0.31,v);
            uv.push(sprayU(tile,2,side), (Math.floor(tile/2)+1-end)/2);
            flex.push(3+end);
          }
        }
        leaves.indices.push(b,b+1,b+2,b+1,b+3,b+2,b,b+2,b+1,b+1,b+2,b+3);
      }
    }
    limbOf(wood,culm,distant ? 3 : 5);
  }
  if (distant) foliage(leaves,clumps,'remote',[0,0.72,0],0.37,false);
  const crown = leaves.geometry();
  if (!distant) {
    crown.setAttribute('crownUv', new THREE.Float32BufferAttribute(uv,2));
    crown.setAttribute('crownFlex', new THREE.Uint8BufferAttribute(flex,1));
  }
  return { wood: wood.geometry(), leaves: crown };
}

const bamboos = { near: bamboo(false), far: bamboo(true) };

/** Beyond the far bank only the main forks and their shoulders are legible. */
function remoteTree(kind: Habit | 'willow' | 'cedar' | 'bamboo') {
  const wood = new TreeMesh();
  const leaves = new TreeMesh();
  if (kind === 'cedar') {
    limbOf(
      wood,
      [
        [0, 0, 0, 0.2],
        [0, 0.5, 0, 0.12],
      ],
      4,
    );
    // Stagger the ends of the lower whorls and lift the shoulders of the
    // leader. The low branches must still reach the width of the closer tree.
    for (const [y, radius, top] of [[0.41, 1.54, 0.94], [0.74, 1.29, 1.33],
      [1.08, 0.94, 1.60], [1.39, 0.61, 1.87]] as const) {
      const rim = Array.from({ length: 6 }, (_, i) => {
        const a = i * TAU / 6 + y * 4.6;
        const dx = Math.cos(a), dz = Math.sin(a);
        const r = radius * (1 + 0.14 * Math.sin(5 * a));
        return leaves.point(dx*r + 0.11*Math.sin(y*5), y + 0.074*Math.cos(3*a+i), dz*r, dx, 0.22, dz);
      });
      leaves.cap(rim, leaves.point(0.08, top, 0, 0, 1, 0), true);
      leaves.cap(rim, leaves.point(0, y + 0.05, 0, 0, -1, 0), false);
    }
  } else if (kind === 'bamboo') {
    limbOf(
      wood,
      [
        [0, 0, 0, 0.12],
        [0.05, 0.6, 0, 0.06],
      ],
      3,
    );
    foliage(
      leaves,
      [
        [0.45, 0.64, 0.19, 0.64, 0.14],
        [-0.44, 0.82, 0.34, 0.62, 0.12],
        [0.0, 0.92, -0.49, 0.62, 0.13],
      ],
      'far',
      [0, 0.72, 0],
      NORMAL_TRANSFER,
      false,
    );
  } else if (kind === 'willow') {
    limbOf(wood, [[0, 0, 0, 0.21], [0.07, 0.68, 0.04, 0.09]], 4);
    foliage(leaves, [
      [-0.52, 0.56, 0.26, 0.89, 0.35],
      [0.57, 0.57, -0.29, 0.92, 0.39],
      [0.03, 0.81, 0.02, 1.06, 0.26],
    ], 'remote', [0, 0.68, 0], NORMAL_TRANSFER, true);
  } else {
    // Reuse the same seven branch endpoints at every distance, including
    // the forward arch of blossom trees and the tall leader of a spire.
    const { banks, branches } = growTree(kind);
    const knots = branches[0]!.knots;
    const joint = ([x, y, z, r]: Section): Section => [x, 0.6 * y, z, r];
    limbOf(wood, [joint(knots[0]!), joint(knots[4]!), joint(knots[10]!)], 3);
    for (const [x, y, z] of banks.slice(0, 2)) {
      bough(wood, [joint(knots[4]!), [x, 0.6 + 0.4 * y, z, 0.019]], 3);
    }
    const masses = banks.map(([x, y, z, r, h]): Lump => [
      x * 0.94, 0.6 + 0.4 * y, z * 0.94, r * 1.39, h * 0.60,
    ]);
    foliage(leaves, masses, 'fan', [0, 0.94, 0], 0.53, true);
  }
  return { wood: wood.geometry(), leaves: leaves.geometry() };
}

function palmTree(distant: boolean): { wood: THREE.BufferGeometry; leaves: THREE.BufferGeometry } {
  const wood = new TreeMesh();
  const leaves = new TreeMesh();
  const segs = distant ? 4 : 6;
  // Gracefully curving palm trunk
  limbOf(
    wood,
    [
      [0, 0, 0, 0.16],
      [0.08, 0.28, 0.03, 0.13],
      [0.16, 0.58, 0.05, 0.1],
      [0.2, 0.86, 0.06, 0.075],
    ],
    segs,
  );
  // Fold the fronds along a curved midrib. Opposite rows of tapered
  // leaflets split toward their tips and merge into two fans at distance.
  const fronds = 8;
  for (let i = 0; i < fronds; i++) {
    const a = i * 2.4 + 0.25 + 0.12 * Math.sin(i * 4.5);
    const dx = Math.cos(a), dz = Math.sin(a);
    const reach = 1.63 - i * 0.074;
    const lift = 0.51 + 0.061 * i;
    const point = (t: number, side: number) => {
      const width = side * (0.016 + 0.30 * Math.sin(Math.PI * t));
      const along = t * reach + 0.78 * Math.abs(width);
      const y = 0.85 + t * (lift - 0.83 * t) - (0.32 + side*0.13*Math.sin(3*i+t*4))*Math.abs(width);
      const slope = (1.66 * t - lift) / reach;
      return leaves.point(0.2 + dx * along - dz * width, y, 0.06 + dz * along + dx * width,
        dx * slope - dz * side * 0.58, 1, dz * slope + dx * side * 0.58);
    };
    const segments = distant ? 2 : 10;
    for (let j = 0; j < segments; j++) {
      const a = j / segments, b = (j + 1) / segments;
      const start = point(a, 0), end = point(b, 0);
      for (const sign of [-1, 1]) {
        const split = distant ? 0 : a * 0.02;
        const left = point(a + split, sign), right = point(b - split, sign);
        leaves.indices.push(start, left, end, end, left, right, start, end, left, end, right, left);
      }
    }
  }
  return { wood: wood.geometry(), leaves: leaves.geometry() };
}

function willowTree(distant: boolean) {
  const wood = new TreeMesh();
  const leaves = new TreeMesh();
  limbOf(
    wood,
    [
      [0, 0, 0, 0.22],
      [-0.035, 0.16, -0.012, 0.165],
      [0.05, 0.34, 0.02, 0.134],
      [0.08, 0.48, 0.04, 0.105],
      [0.025, 0.71, 0.06, 0.054],
    ],
    distant ? 4 : 6,
  );
  // Separate arched boughs carry irregular curtains of drooping leaves.
  if (!distant) roots(wood);
  const puffs: [number, number, number, number, number][] = [
    [0.06, 0.81, 0.02, 0.72, 0.16],
    [-0.45, 0.68, 0.24, 0.66, 0.18],
    [0.53, 0.74, -0.23, 0.7, 0.19],
    [0.35, 0.63, 0.56, 0.57, 0.14],
    [-0.21, 0.68, -0.58, 0.58, 0.17],
  ];
  if (distant) foliage(leaves, puffs, 'far', [0.06, 0.65, 0.02], 0.46, true);
  // A continuous vaulted canopy over a screen of drooping shoots. The
  // upper fans and the hanging ones share a bough, atlas and shadow pass.
  const layers: number[] = puffs.map(() => 0);
  const uv: number[] = [], flex: number[] = [];
  for (let i = 0; i < 9; i++) {
    const a = (i * TAU) / 9 + 0.17,
      x = Math.cos(a),
      z = Math.sin(a);
    const r = 1.01 + 0.18 * Math.sin(i * 1.54);
    const y = 0.69 + 0.073 * Math.cos(i * 2.17);
    if (!distant)
      bough(
        wood,
        [
          [0.066, 0.4 + 0.035 * (i % 4), 0.03, 0.05],
          [x * 0.21 + 0.055, y - 0.16, z * 0.21, 0.042],
          [x * 0.47, y - 0.035, z * 0.47, 0.029],
          [x * r, y, z * r, 0.01],
        ],
        4,
      );
    if (!distant) {
      puffs.push([x * r * 0.89, y, z * r * 0.89, 0.40 + 0.08 * Math.sin(i * 2.1), 0.11]);
      layers.push(1);
    }
    // Stagger the shoulders and lengths around each bough. Each short
    // shoot gets a fresh tile, so the lanceolate leaves keep their shape
    // all the way down to the trailing tip of a metre-long curtain.
    const length = 0.54 + 0.13 * Math.sin(i * 3.67);
    for (let j = 0; j < (distant ? 1 : 7); j++) {
      const seed = i * 2.71 + j * 3.74;
      const angle = a + (distant ? 0 : 0.106 * (j - 3));
      const dx = Math.cos(angle), dz = Math.sin(angle);
      const drop = Math.min(y - 0.075, length * (0.96 + 0.24 * Math.sin(i * 1.72 + j * 2.1)));
      const reach = r + 0.12 * Math.cos(j * 2.4 + i);
      const width = 0.109 + 0.026 * Math.cos(j * 2.61 + i);
      const row = (t: number, side: number, v: number, tag: number) => {
        const arch = 1 - (1 - t) ** 3;
        const out = reach * (0.79 + 0.43 * arch) + 0.044 * Math.sin(seed + t * 4.9);
        const twist = 0.95 * Math.sin(seed + t * 1.7);
        const curl = side * Math.cos(twist) + 0.092 * Math.sin(4.4 * t + j * 1.9) * t;
        const radius = out + side * Math.sin(twist);
        if (!distant) {
          const tile = (i + 3 * j) % 4;
          uv.push(sprayU(tile, 2, Math.sign(side)), (Math.floor(tile / 2) + 1 - v) / 2);
          flex.push(tag);
        }
        return leaves.point(
          dx * radius - dz * curl + t * t * 0.072,
          y + 0.028 * Math.cos(seed) - drop * t * (0.69 + 0.31 * t),
          dz * radius + dx * curl,
          dx - dz * side * 2.4,
          0.74 - 0.93 * t + 0.18 * Math.sin(seed),
          dz + dx * side * 2.4,
        );
      };
      const sheet = (left: number, right: number, l: number, h: number) => {
        leaves.indices.push(left, right, l, right, h, l, l, right, left, l, h, right);
      };
      if (distant) {
        const l = row(0.56, -0.079, 0, 0), h = row(0.56, 0.079, 0, 0);
        sheet(row(0, -0.13, 0, 0), row(0, 0.13, 0, 0), l, h);
        sheet(l, h, row(0.94, -0.008, 0, 0), row(0.94, 0.008, 0, 0));
        continue;
      }
      for (let k = 0; k < 3; k++) {
        const start = k * 0.29, end = start + 0.42;
        const w = width * (1.07 - 0.19 * k);
        const fixed = k === 0 ? 1 : 2 * k, free = 2 * (k + 1);
        sheet(row(start, -w, 0, fixed), row(start, w, 0, fixed),
          row(end, -w, 1, free), row(end, w, 1, free));
      }
    }
  }
  const curtains = leaves.geometry();
  if (!distant) {
    curtains.setAttribute('crownUv', new THREE.Float32BufferAttribute(uv, 2));
    curtains.setAttribute('crownFlex', new THREE.Uint8BufferAttribute(flex, 1));
  }
  return {
    wood: wood.geometry(),
    leaves: curtains,
    fringe: distant ? undefined : crownFringe(puffs, 10, 0.18, 2, layers),
  };
}

const palms = { near: palmTree(false), far: palmTree(true) };
const willows = { near: willowTree(false), far: willowTree(true) };

const remote = {
  oak: remoteTree('oak'),
  maple: remoteTree('maple'),
  blossom: remoteTree('blossom'),
  cedar: remoteTree('cedar'),
  bamboo: remoteTree('bamboo'),
  palm: palms.far,
  willow: remoteTree('willow'),
  spire: remoteTree('spire'),
};

/** A tree far off: the few-triangle version of appendTree (a great tree keeps its far look). */
export function appendRemoteTree(
  g: GeometryBuilder,
  palette: number,
  transform: THREE.Matrix4,
  kind: Tree['kind'] = undefined,
): void {
  if (kind === 'great') return appendTree(g, palette, transform, true, kind);
  const t =
    kind === 'bamboo'
      ? remote.bamboo
      : kind === 'palm'
        ? remote.palm
        : kind === 'willow'
          ? remote.willow
          : palette === color('cedar')
            ? remote.cedar
            : remote[treeHabit(palette, kind)];
  g.meshSmooth(t.wood, transform, kind === 'bamboo' ? color('green') : color('bark'));
  g.meshSmooth(t.leaves, transform, palette, TREE_FOLIAGE);
}

const great = {
  fringe: crownFringe(GREAT, 14, 0.14),
  crown: greatCrown(),
  wood: greatWood(false),
  farWood: greatWood(true),
};
const cedar = {
  crown: cedarCrown(false),
  far: cedarCrown(true),
  wood: treeWood(false),
  farWood: treeWood(true),
};
const deciduousTrees = new Map<Habit, ReturnType<typeof deciduous>>();
function treeHabit(palette: number, kind: Tree['kind']): Habit {
  return kind === 'blossom' ? 'blossom' : isUpright(palette) ? 'spire'
    : palette === color('red') || palette === color('orange') ? 'maple' : 'oak';
}
function deciduousTree(palette: number, kind: Tree['kind']) {
  const habit = treeHabit(palette, kind);
  let tree = deciduousTrees.get(habit);
  if (!tree) deciduousTrees.set(habit, tree = deciduous(habit));
  return tree;
}
const roll = (x: number, z: number) =>
  THREE.MathUtils.euclideanModulo(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453, 1);
const up = new THREE.Vector3(0, 1, 0),
  rotation = new THREE.Quaternion();
const position = new THREE.Vector3(),
  scale = new THREE.Vector3();

export function treePalette(t: Tree): number {
  // Specialized tree kinds and autumn maple/ginkgo colours keep their own hue.
  if (t.kind) return t.color;
  if (t.color === color('red') || t.color === color('orange') || t.color === color('yellow')) return t.color;
  return roll(t.x, t.z) < (t.color === color('canopy') ? 0.4 : 0.12) ? color('cedar') : t.color;
}

function isUpright(palette: number): boolean {
  return palette === color('canopy') || palette === color('yellow');
}

export function treeMatrix(t: Tree, palette = treePalette(t)): THREE.Matrix4 {
  rotation.setFromAxisAngle(up, TAU * roll(t.z, t.x));
  position.set(t.x, t.y, t.z);
  const width = t.crown * (0.9 + 0.23 * roll(t.z + 1, t.x));
  // Keep the saved trunk positions, collision and landmark heights intact.
  const variable = !t.kind || t.kind === 'blossom' || t.kind === 'willow';
  const height = variable ? t.height * (0.93 + 0.53 * roll(t.x + 2, t.z)) : t.height;
  const spread = variable ? width * (0.9 + 0.36 * roll(t.x, t.z + 3)) : width;
  const fan = t.kind === 'willow' ? 1.34 : 1;
  scale.set(width * fan, height, spread * fan);
  if (variable) {
    // Continuous stands across chunk edges. Tighten crowns along water to
    // leave sightlines between trunks. Reserve broad shelves for a few
    // mature trees, with smaller, more slender neighbours around them.
    const stand = 0.5 + 0.25 * Math.sin(0.091 * t.x + 0.047 * t.z)
                      + 0.25 * Math.cos(0.14 * t.z - 0.056 * t.x);
    const mature = THREE.MathUtils.smoothstep(roll(t.x - 14, t.z + 7), 0.56, 0.99);
    const bank = 1 - THREE.MathUtils.smoothstep(t.y, WATER_LEVEL + 0.35, WATER_LEVEL + 2.4);
    const breadth = 0.78 + 0.27 * stand + 0.38 * mature - 0.12 * bank;
    scale.x *= breadth;
    scale.z *= breadth * (0.82 + 0.29 * roll(t.x + 7, t.z - 2));
    scale.y *= 0.93 + 0.27 * stand + 0.29 * mature + 0.10 * bank;
    // Tall, narrow specimens need lateral growth. Apply it to all three
    // detail tiers, leaving broad specimens and special landmarks alone.
    if (!t.kind && palette !== color('cedar')) {
      const slender = THREE.MathUtils.smoothstep(scale.y / Math.sqrt(scale.x * scale.z), 2.55, 4.15);
      scale.x *= 1 + 0.22 * slender;
      scale.z *= 1 + 0.22 * slender;
      scale.y *= 1 - 0.105 * slender;
    }
  }
  return new THREE.Matrix4().compose(position, rotation, scale);
}

// An asymmetric coppice in the tree's own coordinates. The buried lower
// ring anchors it on sloping ground. Its heading follows the instance, so
// the open side changes from trunk to trunk without another draw call.
function coppice(bank: boolean) {
  const shade = new TreeMesh(), tips = new TreeMesh();
  const h = bank ? 0.105 : 0.128;
  foliage(shade, [
    [0.29, h * 0.5, -0.14, 0.32, h],
    [0.43, h * 0.34, 0.12, 0.23, h * 0.72],
    [0.04, h * 0.27, -0.35, 0.24, h * 0.75],
  ], 'remote', [0.22, 0, -0.12], 0.34, false);
  // Staggered fans of folded blades, with the tallest leaves at the heart.
  for (let i = 0; i < 15; i++) {
    const a = i * 2.4, dx = Math.cos(a), dz = Math.sin(a);
    const x = i < 9 ? 0.29 : 0.05, z = i < 9 ? -0.14 : -0.32;
    const rise = h * (i < 9 ? 1.95 : 1.36) * (1 + 0.22 * Math.cos(i * 3.6));
    const reach = (bank ? 0.31 : 0.24) + 0.08 * Math.sin(i * 7);
    const blade = (t: number, side: number, lift: number) =>
      tips.point(x + dx * reach * t - dz * side, rise * lift, z + dz * reach * t + dx * side,
        dx - dz * side * 9, 2.8, dz + dx * side * 9);
    const w = bank ? 0.038 : 0.063;
    const root = blade(0, 0, 0.19), left = blade(0.51, -w, 0.84);
    const right = blade(0.53, w, 0.91), tip = blade(1, 0, 1);
    tips.indices.push(root, right, left, left, right, tip, root, left, right, left, tip, right);
  }
  return { shade: shade.geometry(), tips: tips.geometry() };
}

const understory = coppice(false), sedge = coppice(true);

export function appendTree(
  g: GeometryBuilder,
  palette: number,
  transform: THREE.Matrix4,
  distant: boolean,
  kind: Tree['kind'] = undefined,
): void {
  if (!distant && (kind === 'willow' || (!kind && (palette === color('canopy') || palette === color('leaf'))))) {
    const clump = kind === 'willow' || palette === color('leaf') ? sedge : understory;
    g.meshSmooth(clump.shade, transform, color('forest'), TREE_FOLIAGE);
    g.meshSmooth(clump.tips, transform, color('leaf'), TREE_FOLIAGE);
  }
  if (kind === 'bamboo') {
    const clump = distant ? bamboos.far : bamboos.near;
    g.meshSmooth(clump.wood, transform, color('green'));
    g.meshSmooth(clump.leaves, transform, palette, TREE_FOLIAGE);
    return;
  }
  if (kind === 'palm') {
    const p = distant ? palms.far : palms.near;
    g.meshSmooth(p.wood, transform, color('bark'));
    g.meshSmooth(p.leaves, transform, palette, TREE_FOLIAGE);
    return;
  }
  if (kind === 'willow') {
    const w = distant ? willows.far : willows.near;
    g.meshSmooth(w.wood, transform, color('bark'));
    g.meshSmooth(w.leaves, transform, palette, TREE_FOLIAGE);
    if (w.fringe) g.meshSmooth(w.fringe, transform, palette, TREE_FOLIAGE);
    return;
  }
  if (kind === 'great') {
    // drawn whole in its own units: heights up, crown radii across
    g.meshSmooth(distant ? great.farWood : great.wood, transform, color('bark'));
    g.meshSmooth(great.crown, transform, palette, TREE_FOLIAGE);
    if (!distant) g.meshSmooth(great.fringe, transform, palette, TREE_FOLIAGE);
    return;
  }
  const evergreen = palette === color('cedar');
  const tree = evergreen ? cedar : deciduousTree(palette, kind);
  const trunkTop = evergreen ? 0.45 : 0.6;
  const wood = new THREE.Matrix4().makeScale(1, trunkTop, 1).premultiply(transform);
  const leaves = new THREE.Matrix4().makeScale(1, 0.4, 1).setPosition(0, trunkTop, 0).premultiply(transform);
  g.meshSmooth(distant ? tree.farWood : tree.wood, wood, color('bark'));
  g.meshSmooth(distant ? tree.far : tree.crown, leaves, palette, TREE_FOLIAGE);
}
