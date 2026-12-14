import * as T from 'three';
import { color, type ColorKey, PALETTE } from '@/content/palette';
import type { HeroClass } from '@/content/player-model-roster';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';

type Knot = [x: number, y: number, width: number];
const identity = new T.Matrix4();
const studio = PALETTE.map(({ rgb: [r, g, b] }) => new T.Color().setRGB(r, g, b, T.SRGBColorSpace));

// Fold a coloured strip along its centre. A second pair of rails gives the ink
// wash a narrow, continuous border that stays visible from behind the player.
class Ornament extends GeometryBuilder {
  private add(shape: T.BufferGeometry, tint: ColorKey) {
    this.meshSmooth(shape, identity, color(tint), ALWAYS_COLOR);
    shape.dispose();
  }

  bead(x: number, y: number, w: number, h: number, tint: ColorKey, z = 0) {
    this.add(new T.OctahedronGeometry(1).scale(w, h, w).translate(x, y, z), tint);
  }

  band(y: number, r: number, h: number, tint: ColorKey) {
    this.add(new T.CylinderGeometry(r, r, h, 12).translate(0, y, 0), tint);
  }

  halo(y: number, r: number) {
    this.add(new T.TorusGeometry(r, 0.009, 6, 32).translate(0, y, 0), 'yellow');
  }

  plume(knots: Knot[], light: ColorKey, shade: ColorKey, edge: ColorKey, depth: number, z = 0) {
    const paints = [edge, light, shade, edge];
    for (const side of [1, -1]) {
      const rows = knots.map(([x, y, w]) => [-1, -0.71, 0, 0.71, 1].map(s =>
        new T.Vector3(x + side * w * s, y, z + side * Math.min(w, depth) * (1 - Math.abs(s) ** 2))));
      for (let i = 1; i < rows.length; i++) {
        const low = rows[i - 1]!, high = rows[i]!;
        for (let j = 0; j < 4; j++) {
          const a = low[j]!, b = low[j + 1]!, c = high[j + 1]!, d = high[j]!;
          const n = new T.Triangle(a, b, c).getNormal(new T.Vector3());
          this.quad(a, b, c, d, n, color(paints[j]!), ALWAYS_COLOR);
        }
      }
    }
  }
}

function crescent(g: Ornament, twin: boolean) {
  if (twin) {
    g.plume([[0, 0.08, 0.02], [0, 0.15, 0.048], [0.009, 0.24, 0.038], [0.043, 0.36, 0.031],
      [0.098, 0.455, 0.001]], 'purple', 'blue', 'snow', 0.014);
  } else {
    g.plume([[0, 0.09, 0.033], [0, 0.21, 0.05], [0, 0.3, 0.035], [0, 0.79, 0.029],
      [0, 0.947, 0.001]], 'water', 'teal', 'snow', 0.016);
    for (const z of [-0.016, 0.016]) {
      g.plume([[0, 0.16, 0.014], [0, 0.27, 0.005], [0, 0.71, 0.001]], 'cream', 'sky', 'cream', 0.002, z);
    }
  }
  for (const s of [-1, 1]) {
    const w = twin ? 0.09 : 0.144;
    g.plume([[0, 0.066, 0.008], [s * w * 0.42, 0.106, w * 0.49],
      [s * w * 0.74, 0.135, w * 0.22], [s * w, 0.198, 0.001]], 'yellow', 'orange', 'cream', 0.019);
  }
  g.bead(0, 0.12, 0.05, 0.079, 'yellow');
  for (const z of [-0.037, 0.037]) g.bead(0, 0.12, 0.027, 0.048, twin ? 'pink' : 'teal', z);
  g.bead(0, -0.097, 0.025, 0.04, 'yellow');
  g.plume([[-0.058, twin ? -0.22 : -0.29, 0.001], [-0.031, -0.172, 0.015], [-0.035, -0.14, 0.013],
    [0, -0.093, 0.004]], 'pink', 'red', 'red', 0.004);
}

function phoenix(g: Ornament) {
  for (const s of [-1, 1]) {
    const mirror = (knots: Knot[]): Knot[] => s > 0 ? knots : knots.slice().reverse().map(([x, y, w]) => [x, -y, w]);
    g.plume(mirror([[0, 0.056, 0.015], [0.025, 0.16, 0.034], [0.021, 0.277, 0.04],
      [-0.035, 0.41, 0.03], [-0.14, 0.54, 0.019], [-0.17, 0.61, 0.012], [-0.14, 0.685, 0.001]]),
      'teal', 'forest', 'yellow', 0.019);
    for (let i = 0; i < 3; i++) {
      const x = 0.025 - i * 0.017, y = 0.148 + i * 0.067;
      g.plume(mirror([[x, y, 0.009], [x + 0.035, y + 0.067, 0.03], [x + 0.052, y + 0.132, 0.014],
        [x + 0.041, y + 0.183, 0.001]]), i === 1 ? 'water' : 'sprout', 'teal', 'cream', 0.012);
    }
    g.bead(0.034, 0.174 * s, 0.041, 0.072, 'yellow');
    for (const z of [-0.028, 0.028]) g.bead(0.034, 0.174 * s, 0.021, 0.043, 'teal', z);
    g.bead(-0.17, 0.61 * s, 0.022, 0.033, 'yellow');
  }
}

function lotus(g: Ornament) {
  g.band(0.044, 0.018, 1.19, 'purple');
  for (const y of [-0.515, -0.463, 0.515, 0.57]) g.band(y, 0.023, 0.022, 'yellow');
  g.bead(0, -0.55, 0.029, 0.065, 'yellow');
  g.halo(0.813, 0.142);
  g.bead(0, 0.813, 0.067, 0.111, 'pink');
  for (const s of [-1, 1]) {
    g.bead(0, 0.813, 0.035, 0.056, 'cream', s * 0.05);
    g.plume([[0, 0.55, 0.009], [s * 0.035, 0.653, 0.045], [s * 0.097, 0.721, 0.038],
      [s * 0.13, 0.829, 0.001]], 'pink', 'purple', 'yellow', 0.023);
    g.plume([[0, 0.618, 0.007], [s * 0.09, 0.674, 0.048], [s * 0.158, 0.714, 0.028],
      [s * 0.204, 0.805, 0.001]], 'yellow', 'orange', 'cream', 0.017);
    g.plume([[s * 0.085, 0.23 + s * 0.055, 0.001], [s * 0.055, 0.4, 0.021],
      [s * 0.064, 0.508, 0.022], [0, 0.61, 0.008]], 'red', 'pink', 'yellow', 0.005);
    g.bead(s * 0.14, 0.864, 0.021, 0.045, 'yellow');
  }
  g.bead(0, 0.954, 0.034, 0.069, 'yellow');
}

// G-buffer passes need the same palette data as the ornament. A LineBasicMaterial
// would appear only in the studio, and would be a single pixel at every scale.
export function chordGeometry(): T.BufferGeometry {
  const g = new GeometryBuilder();
  const strand = new T.CylinderGeometry(0.0056, 0.0066, 1, 6, 1, true).translate(0, 0.5, 0);
  g.meshSmooth(strand, identity, color('cream'), ALWAYS_COLOR);
  strand.dispose();
  return forStudio(g.build());
}

export function heroGeometry(id: HeroClass): T.BufferGeometry {
  const g = new Ornament();
  g.band(0, 0.019, 0.16, 'charcoal');
  for (const y of [-0.076, 0.076]) g.band(y, 0.023, 0.024, 'yellow');
  if (id === 'mage') lotus(g);
  else if (id === 'archer') phoenix(g);
  else crescent(g, id === 'assassin');

  return forStudio(g.build());
}

// One indexed mesh in both renderers. The studio reads linear vertex colours.
function forStudio(geometry: T.BufferGeometry): T.BufferGeometry {
  const palette = geometry.getAttribute('aColor');
  const rgb = new Float32Array(3 * palette.count);
  for (let i = 0; i < palette.count; i++) studio[palette.getX(i)]!.toArray(rgb, i * 3);
  geometry.setAttribute('color', new T.BufferAttribute(rgb, 3));
  return geometry;
}
