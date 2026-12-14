import * as THREE from 'three';
import { color, type ColorKey } from '@/content/palette';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';

// Distances in metres. The last cane segment flexes under the weight of the line.
export const HOE_LENGTH = 1.34;
export const ROD_LENGTH = 2.2;
const TIP_BEND = 0.105;
export const ROD_EYE = TIP_BEND + 0.011;
export const FLOAT_EYE = 0.126;
const identity = new THREE.Matrix4();

function append(g: GeometryBuilder, shape: THREE.BufferGeometry, paint: ColorKey) {
  g.meshSmooth(shape, identity, color(paint), ALWAYS_COLOR);
  shape.dispose();
}

function finish(g: GeometryBuilder) {
  const mesh = g.build();
  mesh.setAttribute('aPane', new THREE.BufferAttribute(new Float32Array(mesh.getAttribute('position').count * 2), 2));
  return mesh;
}

// Spin a profile around the tool's local Y axis. Keep material seams crisp.
function turn(g: GeometryBuilder, paint: ColorKey, ...rings: [number, number][]) {
  append(g, new THREE.LatheGeometry(rings.map(([y, radius]) => new THREE.Vector2(radius, y)), 12), paint);
}

function binding(g: GeometryBuilder, y: number, radius: number, width: number, paint: ColorKey) {
  const a = y - width / 2, b = y + width / 2;
  turn(g, paint, [a, radius * 0.75], [a + width * 0.12, radius],
    [b - width * 0.12, radius], [b, radius * 0.75]);
}

function haft(hoe: boolean) {
  const g = new GeometryBuilder();
  const length = hoe ? HOE_LENGTH : 1.18;
  const start = -length / 2, end = length / 2;
  turn(g, 'brown', [start, 0], [start, 0.026], [start + 0.014, 0.033], [start + 0.08, 0.026],
    [start + 0.4, 0.023], [end - 0.19, 0.026], [end - 0.07, 0.033], [end + 0.044, 0.028], [end + 0.044, 0]);
  binding(g, start + 0.033, 0.035, 0.027, 'yellow');
  for (const y of hoe ? [start + 0.16, start + 0.58] : [start + 0.15]) {
    binding(g, y, 0.028, 0.148, 'cedar');
    for (const sign of [-1, 1]) {
      binding(g, y + sign * 0.07, 0.030, 0.013, 'orange');
      binding(g, y + sign * 0.05, 0.029, 0.012, 'teal');
    }
  }
  binding(g, end - 0.134, 0.034, 0.069, 'red');
  binding(g, end - 0.175, 0.032, 0.014, 'yellow');
  binding(g, end, 0.047, 0.149, 'charcoal');
  for (const side of [-1, 1]) binding(g, end + side * 0.056, 0.049, 0.012, 'orange');

  // Normalise only the length. The grip coordinates are fractions of the handle.
  return finish(g).scale(1, 1 / length, 1);
}

// Curved blade with a narrow socket, forged rib and a separate polished bevel.
// Each row is [height, half-span, half-thickness, edge recurve].
function iron(hoe: boolean) {
  const g = new GeometryBuilder();
  const rows: [number, number, number, number][] = hoe ? [
    [0.112, 0.032, 0.032, 0], [0.055, 0.038, 0.027, 0.003], [0.023, 0.081, 0.019, 0.008],
    [-0.065, 0.117, 0.011, 0.014], [-0.083, 0.122, 0.009, 0.014], [-0.1, 0.121, 0.003, 0.014],
  ] : [
    [0.095, 0.046, 0.028, 0], [0.026, 0.052, 0.038, 0], [-0.04, 0.062, 0.032, 0.004],
    [-0.1, 0.112, 0.018, 0.014], [-0.125, 0.131, 0.012, 0.02], [-0.145, 0.13, 0.003, 0.022],
  ];
  const sides = 16;
  const point = (row: number, j: number) => {
    const [y, width, thick, lift] = rows[row]!;
    const a = j * Math.PI * 2 / sides;
    const x = Math.sin(a), z = Math.cos(a);
    return new THREE.Vector3(x * width, y + lift * x * x, z * thick * (0.66 + 0.34 * z * z));
  };
  const surface = (lo: number, hi: number, paint: ColorKey) => {
    const positions: number[] = [], indices: number[] = [];
    for (let row = lo; row <= hi; row++) {
      for (let j = 0; j < sides; j++) {
        positions.push(...point(row, j).toArray());
        const current = (row - lo) * sides + j, next = (row - lo) * sides + (j + 1) % sides;
        if (row < hi) indices.push(current, current + sides, next, next, current + sides, next + sides);
        if (j > 0 && j < sides - 1) {
          if (row === 0) indices.push(0, current, next);
          if (row === rows.length - 1) indices.push(current - j, next, current);
        }
      }
    }
    const shape = new THREE.BufferGeometry();
    shape.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    shape.setIndex(indices);
    shape.computeVertexNormals();
    append(g, shape, paint);
  };
  surface(0, 1, 'charcoal');
  surface(1, 3, 'slateTile');
  surface(3, 4, 'stone');
  surface(4, 5, 'limewash');
  for (const side of [-1, 1]) {
    const rivet = new THREE.SphereGeometry(1, 8, 5).scale(0.013, 0.013, 0.007);
    append(g, rivet.translate(0, hoe ? 0.026 : -0.032, side * (hoe ? 0.021 : 0.034)), 'yellow');
  }
  const shape = finish(g);
  // The hoe pivots at y=+0.09 with its cutting edge at y=-0.10.
  if (hoe) return shape.scale(1, 5, 1);
  return shape.rotateZ(Math.PI / 2).rotateY(-Math.PI / 2);
}

function fishingRod() {
  const g = new GeometryBuilder();
  turn(g, 'brown', [-0.24, 0], [-0.24, 0.024], [-0.22, 0.03], [-0.16, 0.024], [0.5, 0.021], [0.5, 0]);
  binding(g, -0.19, 0.03, 0.043, 'yellow');
  for (const y of [0, 0.22]) {
    binding(g, y, 0.025, 0.191, 'cedar');
    for (const side of [-1, 1]) binding(g, y + side * 0.087, 0.028, 0.019, 'orange');
  }
  binding(g, 0.11, 0.025, 0.035, 'red');
  const nodes = [0.47, 0.86, 1.22, 1.54, 1.815, 2.035, ROD_LENGTH];
  const radius = (y: number) => 0.025 - y * 0.008;
  for (let i = 0; i < nodes.length - 1; i++) {
    const a = nodes[i]!, b = nodes[i + 1]!;
    turn(g, i % 2 ? 'sand' : 'orange', [a, radius(a)], [(a + b) / 2, radius((a + b) / 2) * 0.95], [b, radius(b)]);
    binding(g, a, radius(a) * 1.24, 0.042, i % 2 ? 'cedar' : 'red');
    binding(g, a + 0.02, radius(a) * 1.23, 0.011, 'yellow');
  }
  binding(g, ROD_LENGTH - 0.023, 0.011, 0.049, 'red');
  const end = new THREE.TorusGeometry(0.012, 0.004, 5, 10).rotateY(Math.PI / 2);
  append(g, end.translate(0, ROD_LENGTH, 0.011), 'yellow');
  const mesh = finish(g);
  const positions = mesh.getAttribute('position');
  const normals = mesh.getAttribute('normal');
  const n = new THREE.Vector3();
  for (let i = 0; i < positions.count; i++) {
    const t = Math.max(0, positions.getY(i) / ROD_LENGTH);
    positions.setZ(i, positions.getZ(i) + TIP_BEND * t * t);
    n.fromBufferAttribute(normals, i);
    n.y -= n.z * 2 * TIP_BEND * t / ROD_LENGTH;
    n.normalize();
    normals.setXYZ(i, n.x, n.y, n.z);
  }
  return mesh;
}

function fishingFloat() {
  const g = new GeometryBuilder();
  turn(g, 'charcoal', [-0.13, 0], [-0.13, 0.005], [-0.049, 0.008], [0.124, 0.006], [0.124, 0]);
  turn(g, 'teal', [-0.076, 0.006], [-0.052, 0.019], [-0.023, 0.033], [0, 0.035]);
  turn(g, 'cream', [0, 0.035], [0.02, 0.034]);
  turn(g, 'red', [0.02, 0.034], [0.044, 0.029], [0.062, 0.016], [0.066, 0.006]);
  binding(g, 0.09, 0.008, 0.02, 'yellow');
  turn(g, 'red', [0.1, 0.007], [0.108, 0.01], [FLOAT_EYE, 0.008], [FLOAT_EYE, 0]);
  return finish(g);
}

function fishingLine() {
  const g = new GeometryBuilder();
  const curve = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(), new THREE.Vector3(0, 0.5, -0.11), new THREE.Vector3(0, 1, 0),
  );
  append(g, new THREE.TubeGeometry(curve, 12, 0.004, 5, false), 'cream');
  return finish(g);
}

// Share the meshes' static data across villagers. Only the transforms vary per pose.
export const workGeometry = {
  farm: { handle: haft(true), head: iron(true) },
  chop: { handle: haft(false), head: iron(false) },
  fish: { handle: fishingRod(), bobber: fishingFloat(), line: fishingLine() },
};
