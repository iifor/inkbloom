// A field stone: a rounded lump, flatter on one side, its surface dented and bulged a little,
// with smooth normals so it reads as weathered stone under the brush rather than a cut gem.
// Shared indexed templates are scaled and turned by the terrain builder.
import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

function makeBoulder(detail: 0 | 1): THREE.BufferGeometry {
  const g = mergeVertices(
    new THREE.IcosahedronGeometry(1, detail).deleteAttribute('normal').deleteAttribute('uv'),
  );
  const p = g.getAttribute('position');
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    // a few broad bulges and dents round it, the underside flattened where it sits
    const bump =
      1 +
      0.13 * Math.sin(v.x * 3.1 + v.y * 1.7) +
      0.09 * Math.sin(v.z * 4.3 - v.x * 2.2) +
      0.05 * Math.sin(v.y * 7.1 + v.z * 5.3);
    v.multiplyScalar(bump);
    if (v.y < -0.35) v.y = -0.35 + (v.y + 0.35) * 0.3;
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

/** The shared stone: about a unit across, sitting on its flat side at y ≈ -0.4. */
export const BOULDER = makeBoulder(1);

// A much smaller indexed template for shingle and the scattered foot of an outcrop.
export const PEBBLE = makeBoulder(0);

// Trace each outline from +x toward +z. The last component is the height of the
// local fracture above the cap plane. Carry less of it down each successive layer
// so the foot stays buried. Narrow edges soften corners between broad faces.
function ledge(
  outline: readonly [x: number, z: number, lift: number][],
  layers: readonly [height: number, radius: number, shiftX: number][],
): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  const n = outline.length;
  const foot = layers[0]!;
  const cap = layers[layers.length - 1]!;
  for (const [y, radius, shift] of layers) {
    const t = (y - foot[0]) / (cap[0] - foot[0]);
    for (const [x, z, lift] of outline) positions.push(shift + x * radius, y + t * lift, z * radius);
  }
  const bottom = positions.length / 3;
  const top = bottom + 1;
  const rim = bottom - n;
  positions.push(foot[2], foot[0], 0, cap[2], cap[0] + 0.04, 0);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(bottom, i, j, top, rim + j, rim + i);
    for (let row = 0; row < rim; row += n) {
      const a = row + i;
      const b = row + j;
      indices.push(a, a + n, b + n, a, b + n, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

// A leaning column with broad sides and a weather-softened shoulder.
export const BASALT = ledge(
  [
    [0.99, -0.12, -0.18],
    [0.76, 0.58, -0.12],
    [0.34, 0.92, 0.01],
    [-0.49, 0.84, 0.08],
    [-0.92, 0.42, 0.15],
    [-1, -0.19, 0.12],
    [-0.53, -0.84, 0.02],
    [0.12, -0.93, -0.08],
    [0.72, -0.67, -0.18],
  ],
  [
    [-0.5, 0.94, -0.07],
    [0.24, 0.96, -0.01],
    [0.65, 0.82, 0.075],
    [0.86, 0.55, 0.14],
  ],
);

// A softer stratum recedes beneath the projecting lip of the capstone.
export const SANDSTONE = ledge(
  [
    [1, 0.06, -0.06],
    [0.64, 0.72, -0.12],
    [0.17, 0.96, -0.08],
    [-0.74, 0.71, 0.03],
    [-0.98, 0.24, 0.11],
    [-0.86, -0.57, 0.09],
    [-0.34, -0.94, 0.03],
    [0.69, -0.75, -0.01],
  ],
  [
    [-0.5, 0.96, 0.03],
    [0.08, 1, 0.02],
    [0.36, 0.82, -0.04],
    [0.59, 0.9, -0.06],
    [0.86, 0.62, -0.09],
  ],
);

// Water wears down one long shoulder and leaves a high point off-centre.
export const SHORE_ROCK = ledge(
  [
    [1, 0.04, -0.18],
    [0.83, 0.58, -0.11],
    [0.28, 0.89, -0.04],
    [-0.35, 0.97, 0.04],
    [-0.84, 0.65, 0.08],
    [-1, 0.18, 0.11],
    [-0.91, -0.5, 0.09],
    [-0.42, -0.94, 0.01],
    [0.18, -0.89, -0.03],
    [0.76, -0.54, -0.16],
  ],
  [
    [-0.5, 0.79, 0.07],
    [0.15, 1, 0.04],
    [0.64, 0.83, -0.07],
    [0.87, 0.53, -0.19],
  ],
);

function makeSlab(): THREE.BufferGeometry {
  const g = mergeVertices(
    new THREE.BoxGeometry(1, 1, 1, 3, 5, 3).deleteAttribute('normal').deleteAttribute('uv'),
  );
  const p = g.getAttribute('position');
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    // weathered: the faces dented and bulged, the top worn round and a little narrower, the
    // corners knocked off, so it stands like an old standing stone and not a cut block
    const dent = 0.05 * Math.sin(v.x * 9.1 + v.y * 4.3) + 0.04 * Math.sin(v.z * 7.7 - v.y * 6.1);
    const top = Math.max(0, v.y - 0.15) / 0.35;
    const narrow = 1 - 0.18 * top - 0.12 * top * top;
    const corner = Math.abs(v.x) > 0.45 && Math.abs(v.z) > 0.45 ? 0.88 : 1;
    v.x *= (narrow + dent) * corner;
    v.z *= (narrow - dent) * corner;
    if (v.y > 0.45) v.y -= 0.08 * (Math.abs(v.x) + Math.abs(v.z));
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

/** A worn standing stone or block: a unit box (-0.5..0.5) with dented faces and a worn top,
 * scaled to size by its builder. */
export const SLAB = makeSlab();
