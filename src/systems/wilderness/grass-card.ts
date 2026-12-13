import * as THREE from 'three';

/** A small deterministic random sequence, so every run builds the same tuft. */
function sequence(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** The first ten arching blades are identical in both meshes. Near the eye, short
 * offshoots spread around the same root, following the slope in the instance matrix. */
export function makeBladeClump(close = false): THREE.BufferGeometry {
  const rand = sequence(0x30a9);
  // Give arching outer leaves an extra bend and use fewer joints on upright inner leaves.
  const stations = [
    [0, 0.83],
    [0, 0.43, 0.83],
    [0, 0.31, 0.6, 0.83],
  ] as const;
  const pos: number[] = [],
    normals: number[] = [],
    uv: number[] = [],
    bladePhases: number[] = [],
    indices: number[] = [];
  // Group the short blades into loose rosettes. Curved outer blades
  // overlap the next clump and taller leaves catch a band of sunlight.
  for (let i = 0; i < (close ? 37 : 10); i++) {
    const fine = i >= 10;
    const angle = i * 2.4 + rand() * 0.7;
    const dx = Math.cos(angle),
      dz = Math.sin(angle);
    const form = fine ? (i % 5 === 2 ? 0 : 1) : i === 9 ? 1 : i % 3;
    // Reserve short strips for upright shoots. Every arched blade gets
    // a joint at its shoulder and a final row at 83% for edge filtering.
    const openness = fine ? rand() * (form ? 0.72 : 0.19) : (form + rand()) / 3;
    const root = fine ? 0.09 + 0.36 * Math.sqrt(rand()) : 0.034 + 0.105 * openness;
    const height = fine ? 0.24 + rand() * 0.33 : 0.36 + rand() * 0.34;
    const reach = fine ? 0.063 + openness * 0.26 : 0.09 + openness * 0.39;
    const width = fine ? 0.011 + rand() * 0.012 : 0.018 + rand() * 0.019;
    const curl = (rand() - 0.5) * (fine ? 0.09 : 0.15);
    const twist = (rand() - 0.5) * 1.7;
    const fold = fine ? 0.46 : 0.62;
    const sweep = curl * 0.56;
    const first = pos.length / 3;
    const point = (t: number, breadth: number, side: number) => {
      const along = root + reach * t * (0.4 + 0.6 * t);
      const roll = twist * t;
      const lateral = curl * t * t + sweep * Math.sin(t * Math.PI) + side * width * breadth * Math.cos(roll);
      const y = height * t * (1.42 - (0.40 + 0.43 * openness) * t);
      pos.push(
        dx * along - dz * lateral,
        y + side * width * breadth * Math.sin(roll),
        dz * along + dx * lateral,
      );
      // Tilt the two edges away from a soft midrib. This keeps both faces readable at grazing angles.
      const rim = side * fold * breadth - 0.4 * Math.sin(roll);
      const nx = (0.4 - 0.22 * t) * dx - dz * rim;
      const nz = (0.4 - 0.22 * t) * dz + dx * rim;
      const length = Math.hypot(nx, 1, nz);
      normals.push(nx / length, 1 / length, nz / length);
      uv.push((side + 1) / 2, t);
    };
    const rows = stations[form]!;
    for (const t of rows) {
      const breadth = 0.41 * (1 - t) + 0.95 * Math.sin(Math.PI * t) ** 1.07;
      point(t, breadth, -1);
      point(t, breadth, 1);
    }
    point(1, 0, 0);
    // An extra whole turn preserves the flutter phase and marks blades that fade first.
    const phase = ((angle / (2 * Math.PI)) % 1) + (fine ? 1 : 0);
    for (let v = first; v < pos.length / 3; v++) bladePhases.push(phase);
    for (let row = 0; row + 1 < rows.length; row++) {
      const a = first + 2 * row;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const tip = first + 2 * rows.length;
    indices.push(tip - 2, tip - 1, tip);
  }
  // Two bowed seed stems share the same triangle budget as the offshoots.
  // The same phase runs through stem and head, so a gust never separates them.
  if (close) {
    for (const side of [-1, 1]) {
      const start = pos.length / 3;
      const phase = side === 1 ? 2.24 : 2.76;
      const height = side === 1 ? 0.77 : 0.61;
      const node = (t: number, edge: number) => {
        pos.push(side * (0.038 + 0.19 * t * t) - edge * 0.48, t * height, 0.065 + 0.095 * t + edge);
        normals.push(0, 1, 0);
        uv.push(edge === 0 ? 0.5 : edge < 0 ? 0 : 1, t);
        bladePhases.push(phase);
      };
      for (const [t, w] of [
        [0, 0.004],
        [0.43, 0.004],
        [0.73, 0.004],
        [0.84, 0.019],
        [0.935, 0.012],
      ] as const) {
        node(t, -w);
        node(t, w);
      }
      node(1, 0);
      for (let a = start; a < start + 8; a += 2) indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      indices.push(start + 8, start + 9, start + 10);
    }
  }
  const count = pos.length / 3;
  const geo = new THREE.BufferGeometry();
  geo.setIndex(indices);
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aBladePhase', new THREE.Float32BufferAttribute(bladePhases, 1));
  geo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(count), 1));
  geo.setAttribute('aSurface', new THREE.BufferAttribute(new Float32Array(count).fill(-1), 1));
  return geo;
}

/** A square card standing on the middle of its foot, one unit tall: a painted plant from the
 * plant atlas (the ink material's `plants`), which turns it to face the eye. */
export function makePlantCard(): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setIndex([0, 1, 2, 1, 3, 2]);
  geo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, -0.5, 1, 0, 0.5, 1, 0], 3),
  );
  geo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
  geo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(4), 1));
  geo.setAttribute('aSurface', new THREE.BufferAttribute(new Float32Array(4).fill(-1), 1));
  return geo;
}
