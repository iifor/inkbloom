// Partly buried outcrops along the actual shoreline and on steep slopes.
// The largest stones share the terrain draw and its shadow pass.
import * as THREE from 'three';
import { color } from '@/content/palette';
import type { GeometryBuilder } from '@/engine/render/geometry-builder';
import { hashAt } from '@/world/math/hash';
import { Rng } from '@/world/math/rng';
import { heightInterpolator } from '@/world/wilderness/height-interpolator';
import { pathsOf } from '@/world/wilderness/paths';
import { WATER_LEVEL, type Wilderness } from '@/world/wilderness/generator';
import { appendBeachDrift } from './beach-drift';
import { BASALT, PEBBLE, SHORE_ROCK } from './stone-shape';

/** Reuse the one-cell halo the terrain builder already sampled. Cluster around
 * the water contour, leaving irregular open stretches between the groups. */
export function* appendBankRelief(
  g: GeometryBuilder,
  w: Wilderness,
  x0: number,
  z0: number,
  steps: number,
  step: number,
  H: (i: number, k: number) => number,
): Generator<void> {
  const yAt = heightInterpolator(step, H);
  const matrix = new THREE.Matrix4();
  const rock = color('rock');
  const paths = pathsOf(w);
  for (let k = 0; k < steps; k++) {
    for (let i = 0; i < steps; i++) {
      const a = H(i, k),
        b = H(i + 1, k),
        c = H(i, k + 1),
        d = H(i + 1, k + 1);
      const low = Math.min(a, b, c, d),
        high = Math.max(a, b, c, d);
      const shore = low < WATER_LEVEL && high >= WATER_LEVEL;
      const x = (i + 0.5) * step, z = (k + 0.5) * step;
      let beach = false;
      if (w.planet && high > WATER_LEVEL - 0.5 && low < WATER_LEVEL + 0.85) {
        const distance = w.planet.shore(x0 + x, z0 + z);
        beach = distance > -7 && distance < 27;
        if (beach && paths.edgeDistance(x0 + x, z0 + z) > 4 && !w.townAt(x0 + x, z0 + z, 5)) {
          const yaw = Math.atan2(b + d - a - c, c + d - a - b);
          appendBeachDrift(g, w.seed, x0, z0, x, z, step, yAt, yaw, distance);
        }
      }
      // Sparse exposed shelves follow the contour on steep valley walls.
      if (!shore && (low < WATER_LEVEL + 0.8 || high - low < 2.4)) continue;
      const rng = new Rng(hashAt(w.seed, 'shore-relief', x0 / step + i, z0 / step + k));
      if (!rng.chance(beach ? 0.12 : shore ? 0.54 : 0.042)) continue;
      const dx = b + d - a - c,
        dz = c + d - a - b;
      const grade = Math.hypot(dx, dz);
      if (grade < 0.04) continue;
      const nx = dx / grade,
        nz = dz / grade;
      const shift = shore ? THREE.MathUtils.clamp(((WATER_LEVEL - yAt(x, z)) * 2 * step) / grade, -2, 2) : 0;
      const cx = x + nx * shift,
        cz = z + nz * shift;
      if (paths.edgeDistance(x0 + cx, z0 + cz) < 3.4 || w.townAt(x0 + cx, z0 + cz, 5)) continue;
      const bearing = Math.atan2(nx, nz);
      const ledge = rng.range(0.58, 1.19) * (shore ? 1 : 1.45);
      const head = shore ? SHORE_ROCK : BASALT;
      const count = rng.int(3, 6);
      for (let j = 0; j < count; j++) {
        const along = j === 0 ? 0 : rng.range(-1.85, 1.85);
        const up = rng.range(-0.76, 0.64);
        const px = cx + nx * up + nz * along,
          pz = cz + nz * up - nx * along;
        const y = yAt(px, pz);
        if (y < WATER_LEVEL - 0.42) continue;
        const size = ledge * (j === 0 ? 1 : rng.range(0.14, 0.69));
        const thick = size * rng.range(0.27, 0.51);
        matrix
          .makeRotationY(bearing + rng.range(-0.56, 0.56))
          .scale(new THREE.Vector3(size, thick, size * rng.range(0.46, 0.86)));
        matrix.setPosition(x0 + px, y - thick * 0.14, z0 + pz);
        g.meshSmooth(j === 0 ? head : PEBBLE, matrix, rock);
      }
    }
    if (k % 4 === 3) yield;
  }
}
