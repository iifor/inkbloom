import * as THREE from 'three';
import { color, type ColorKey } from '@/content/palette';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';

// Build in local space so ornaments stay aligned far from the world origin.
// Only the moving parts get a separate draw, shared across all nearby gates.
export function gateway(well: boolean, variant: number, tint: ColorKey) {
  let g = new GeometryBuilder();
  function put(shape: THREE.BufferGeometry, x: number, y: number, z: number, c: ColorKey, theta = 0) {
    g.mesh(shape, new THREE.Matrix4().makeRotationZ(theta).setPosition(x, y, z), color(c), ALWAYS_COLOR);
    shape.dispose();
  }
  const gem = (x: number, y: number, z: number, w: number, h: number, c: ColorKey, a = 0) =>
    put(new THREE.OctahedronGeometry(1).scale(w, h, w), x, y, z, c, a);
  const stone = (x: number, y: number, z: number, w: number, h: number, d: number, c: ColorKey, a = 0) =>
    put(new THREE.DodecahedronGeometry(1).scale(w, h, d), x, y, z, c, a);
  const slab = (x: number, y: number, z: number, w: number, h: number, d: number, c: ColorKey, a = 0) =>
    put(new THREE.BoxGeometry(w, h, d), x, y, z, c, a);
  const post = (x: number, y: number, z: number, r: number, b: number, h: number, c: ColorKey, a = 0) =>
    put(new THREE.CylinderGeometry(r, b, h, 10), x, y, z, c, a);
  if (variant === -1) {
    put(new THREE.TorusGeometry(0.29, 0.023, 6, 32), 0, 1.66, 0, 'yellow');
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      gem(
        0.163 * Math.sin(a),
        1.66 + 0.163 * Math.cos(a),
        0,
        0.047,
        i % 2 ? 0.065 : 0.155,
        i % 2 ? 'cream' : 'yellow',
        -a,
      );
    }
    gem(0, 1.66, 0, 0.09, 0.09, 'teal');
    return { frame: g.build() };
  }
  const r = well ? 0.48 : 1.38,
    y = well ? 1.54 : 1.66;
  function grotto() {
    for (const side of [-1, 1]) {
      stone(side * 1.92, 0.39, 0, 0.8, 1.32, 0.88, 'slateTile', -0.11 * side);
      stone(side * 2.15, 1.36, -0.21, 0.7, 1.46, 0.66, 'charcoal', 0.12 * side);
      for (let i = 1; i <= 5; i++) {
        const a = i * 0.33;
        stone(
          side * Math.sin(a) * 1.92,
          1.6 + Math.cos(a) * 1.92,
          -0.12,
          0.69,
          0.59 + 0.12 * Math.cos(7 * i + side),
          0.65,
          i % 2 ? 'slateTile' : 'rock',
          -side * a,
        );
      }
      for (let i = 0; i < 4; i++) {
        const a = i * 0.34 + 0.14;
        stone(
          side * Math.sin(a) * 2.31,
          1.61 + Math.cos(a) * 2.28,
          -0.11,
          0.63,
          0.23,
          0.62,
          'cedar',
          -side * a,
        );
        gem(
          side * (1.36 + 0.21 * i),
          0.32,
          0.48,
          0.135,
          0.39 + 0.27 * Math.sin(i + 1),
          'sky',
          -side * 0.16 * i,
        );
      }
    }
    stone(0, 3.63, -0.05, 0.74, 0.67, 0.74, 'charcoal');
    stone(-0.06, 4.08, -0.06, 0.69, 0.25, 0.64, 'cedar');
    for (const side of [-1, 1]) {
      gem(0, 3.56, 0.65 * side, 0.23, 0.42, 'yellow');
      gem(0, 3.56, 0.76 * side, 0.15, 0.29, 'teal');
    }
    // A narrow fall down the rock face, with a shelf and a collecting pool.
    stone(-1.71, 3.02, 0.43, 0.71, 0.22, 0.59, 'slateTile');
    stone(-1.71, 0.05, 0.83, 0.92, 0.54, 0.72, 'rock');
    stone(-1.71, 0.43, 0.84, 0.77, 0.16, 0.63, 'water');
    for (let i = 0; i < 7; i++) {
      const x = -2.045 + i * 0.11,
        z = 0.93 + 0.07 * Math.sin(i * 0.49);
      post(x, 1.78, z, 0.074, 0.105, 2.58, i % 3 === 0 ? 'sky' : 'water', 0.016);
      stone(x, 0.56 + 0.04 * Math.sin(i * 4), z, 0.165, 0.09, 0.19, i % 2 ? 'cream' : 'sky');
    }
  }
  function court() {
    for (const side of [-1, 1]) {
      const x = side * 1.7;
      slab(x, 0.03, 0, 0.82, 1.12, 0.82, 'slateTile');
      post(x, 1.77, 0, 0.19, 0.25, 2.56, 'red');
      for (const h of [0.54, 0.75, 2.66, 3.14]) post(x, h, 0, 0.285, 0.29, 0.115, 'yellow');
      slab(x, 2.99, 0, 1.04, 0.18, 0.52, 'red');
      slab(x - side * 0.33, 2.87, 0, 0.74, 0.115, 0.31, 'bark', 0.78 * side);
      slab(side * 1.99, 3.67, 0, 1.14, 0.19, 0.84, 'slateTile', side * 0.26);
      post(side * 2.14, 3.32, 0, 0.025, 0.025, 0.54, 'bark');
      post(side * 2.14, 2.97, 0, 0.155, 0.155, 0.35, 'orange');
      for (const h of [2.77, 3.17]) post(side * 2.14, h, 0, 0.13, 0.13, 0.06, 'bark');
      gem(side * 2.14, 2.58, 0, 0.045, 0.18, 'red');
      for (let i = 0; i < 10; i++) {
        const k = Math.max(0, i - 6);
        put(
          new THREE.CylinderGeometry(0.063, 0.063, 0.93, 6).rotateX(Math.PI / 2),
          side * (0.13 + i * 0.25),
          3.67 + k * 0.065,
          0,
          'slateTile',
        );
      }
    }
    slab(0, 3.31, 0, 4.04, 0.3, 0.58, 'bark');
    slab(0, 3.55, 0, 3.6, 0.17, 0.85, 'slateTile');
    slab(0, 3.31, 0, 0.5, 0.5, 0.72, 'red', Math.PI / 4);
    slab(0, 3.31, 0, 0.34, 0.34, 0.77, 'yellow', Math.PI / 4);
    gem(0, 3.31, 0, 0.14, 0.16, 'orange');
  }
  function pond() {
    // Bend the petals outwards from their common base, then fan them in two whorls.
    function lotus(x: number, h: number, z: number, s: number) {
      for (let i = 0; i < 13; i++) {
        const inner = i >= 8;
        const a = inner ? ((i - 8) * Math.PI * 2) / 5 + 0.41 : (i * Math.PI) / 4;
        const petal = new THREE.SphereGeometry(1, 7, 6);
        const p = petal.getAttribute('position');
        for (let j = 0; j < p.count; j++) {
          const t = (p.getY(j) + 1) * 0.5;
          p.setXYZ(
            j,
            p.getX(j) * (0.33 - 0.12 * t),
            t * (inner ? 0.82 : 0.54),
            p.getZ(j) * 0.097 + (0.14 + t * 0.84 - t * t * 0.18) * (inner ? 0.55 : 1),
          );
        }
        put(petal.rotateY(a).scale(s, s, s), x, h, z, inner ? 'cream' : i % 2 ? 'pink' : 'purple');
      }
      post(x, h + 0.32 * s, z, 0.17 * s, 0.07 * s, 0.6 * s, 'yellow');
    }
    for (const side of [-1, 1]) {
      const x = side * 1.65;
      stone(x, -0.09, 0, 0.68, 0.91, 0.77, 'slateTile');
      for (let i = 0; i < 5; i++) {
        const a = side * (0.22 + 0.26 * i);
        put(
          new THREE.SphereGeometry(1, 7, 4).scale(0.51, 0.07, 0.32),
          side * (1.08 + i * 0.27),
          0.39 + 0.12 * Math.sin(i * 2),
          0.5 * Math.cos(i * 3),
          i % 2 ? 'teal' : 'cedar',
          a * 0.24,
        );
        const h = 1.33 + 0.61 * Math.sin(i * 2.5 + side);
        post(x + 0.14 * side * i, h * 0.5 - 0.13, -0.31, 0.018, 0.04, h + 0.47, 'teal', -side * 0.1);
        gem(x + 0.14 * side * i + 0.05 * h * side, h + 0.13, -0.31, 0.08, 0.16, 'pink');
      }
      lotus(x, 0.64, 0.16, 0.94);
    }
    lotus(0, 0.01, 0.21, 1.48);
    for (let i = 0; i < 9; i++) {
      const a = (i - 4) * 0.27;
      gem(
        1.46 * Math.sin(a),
        y + 1.46 * Math.cos(a),
        0,
        0.06,
        i === 4 ? 0.31 : 0.125,
        i % 2 ? 'yellow' : 'pink',
        -a,
      );
    }
  }
  if (!well) {
    if (variant === 0) grotto();
    else if (variant === 1) court();
    else pond();
  }
  put(new THREE.TorusGeometry(r, well ? 0.038 : 0.058, 6, 48), 0, y, 0, tint);
  put(new THREE.TorusGeometry(r * 0.82, 0.022, 5, 44), 0, y, 0, 'yellow');
  const frame = g.build();
  g = new GeometryBuilder();
  gem(0, 0, 0, 0.16 * r, 0.405 * r, tint);
  for (const side of [-1, 1]) gem(0, 0, side * 0.142 * r, 0.066 * r, 0.183 * r, 'cream');
  for (let i = 0; i < 12; i++) {
    const a = (Math.PI * i) / 6;
    gem(
      0.91 * r * Math.sin(a),
      0.91 * r * Math.cos(a),
      0,
      0.032 * r,
      (i % 3 ? 0.047 : 0.11) * r,
      i % 3 ? 'cream' : 'yellow',
      -a,
    );
  }
  const seal = g.build();
  if (well || variant !== 0) return { frame, seal, y };
  g = new GeometryBuilder();
  // Repeat the streaks every 60 cm; the top lip and pool hide the ends.
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 5; i++) {
      gem(
        -1.99 + i * 0.14,
        0.98 + 0.6 * j + 0.065 * ((i * 7) % 5),
        1.067 + 0.06 * Math.sin(i * 0.6),
        0.018,
        0.083 + 0.03 * (i % 3),
        'cream',
      );
    }
  return { frame, seal, y, foam: g.build() };
}
