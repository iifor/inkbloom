import * as THREE from 'three';
import { TUNING } from '@/content/tuning';
import type { PlanetGeography } from '@/world/planet/geography';

const STEP = TUNING.world.cellSize;
const SIZE = 129;
const HALF = (SIZE - 1) / 2;
const SNAP = 16 * STEP;

/** Near shore, the breakers need the same four-metre samples as the beach
 * mesh. Keep a half-float strip around the eye, reusing overlapping rows.
 * The continental survey still covers all distant water. */
export class SurfSurvey {
  private readonly data = new Uint16Array(SIZE * SIZE);
  private readonly spare = new Uint16Array(SIZE * SIZE);
  private planet?: PlanetGeography;
  readonly grid = new THREE.Vector4();
  readonly texture = Object.assign(new THREE.DataTexture(this.data, SIZE, SIZE, THREE.RedFormat, THREE.HalfFloatType), {
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
  });

  update(planet: PlanetGeography, eyeX: number, eyeZ: number, distance: number): void {
    if (Math.abs(distance) > 620) {
      this.grid.z = 0;
      return;
    }
    const x = Math.round(eyeX / SNAP) * SNAP, z = Math.round(eyeZ / SNAP) * SNAP;
    const previous = this.planet === planet && this.grid.z > 0;
    const dx = (x - this.grid.x) / STEP, dz = (z - this.grid.y) / STEP;
    if (previous && !dx && !dz) return;

    for (let j = 0; j < SIZE; j++) {
      const row = j * SIZE, old = j + dz;
      const pz = z + (j - HALF) * STEP;
      const reuse = previous && old >= 0 && old < SIZE && Math.abs(dx) < SIZE;
      const start = reuse ? Math.max(0, -dx) : 0;
      const end = reuse ? Math.min(SIZE, SIZE - dx) : 0;
      if (reuse) {
        const from = old * SIZE + dx;
        this.spare.set(this.data.subarray(from + start, from + end), row + start);
      }
      for (let i = 0; i < SIZE; i++) {
        if (i >= start && i < end) continue;
        const shore = planet.shore(x + (i - HALF) * STEP, pz);
        this.spare[row + i] = THREE.DataUtils.toHalfFloat(shore);
      }
    }
    this.data.set(this.spare);
    this.planet = planet;
    this.grid.set(x, z, 1 / (SIZE * STEP), (HALF - 9) * STEP);
    this.texture.needsUpdate = true;
  }
}
