import * as THREE from 'three';
import { smoothstep } from '@/world/math/noise';
import type { Wilderness } from '@/world/wilderness/generator';
import { WATER_LEVEL } from '@/world/wilderness/water-level';

export type SandTerrain = Pick<Wilderness, 'climate' | 'terrainHeightAt' | 'townAt'>;

// The field wraps exactly four times per 512 m rendering-origin shift. All
// visible samples, including the up/down-slope probes, fit within half a tile.
export const SAND_GRID = 32;
export const SAND_STEP = 4;
export const SAND_SPAN = SAND_GRID * SAND_STEP;

export function sandLift(speed: number, wet: number, precipitation: number, snow: number): number {
  const moisture = Math.max(wet, precipitation, snow);
  const wind = 0.58 * smoothstep(0.4, 2.6, speed) + 0.42 * smoothstep(2.6, 7.5, speed);
  return wind * (1 - smoothstep(0.01, 0.24, moisture));
}

/** RG16F, terrain height and loose sand. The ordinary landscape's cached
 * terrain sampler includes channels and lakes without triggering road surveys. */
export class SandField {
  readonly cells = new Uint16Array(SAND_GRID * SAND_GRID * 2);
  readonly texture = new THREE.DataTexture(this.cells, SAND_GRID, SAND_GRID, THREE.RGFormat, THREE.HalfFloatType);
  private left = Infinity;
  private top = Infinity;
  private source?: SandTerrain;

  constructor() {
    this.texture.wrapS = this.texture.wrapT = THREE.RepeatWrapping;
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter;
    this.texture.needsUpdate = true;
  }

  /** Refill only exposed strips. Anchoring slots to world cells keeps both
   * interpolation and the paths through hollows stationary as the eye moves. */
  update(terrain: SandTerrain, x: number, z: number): void {
    const left = Math.floor(x / SAND_STEP) - SAND_GRID / 2 + 1;
    const top = Math.floor(z / SAND_STEP) - SAND_GRID / 2 + 1;
    if (this.source === terrain && left === this.left && top === this.top) return;
    for (let j = top; j < top + SAND_GRID; j++) {
      for (let i = left; i < left + SAND_GRID; i++) {
        if (terrain === this.source && i >= this.left && i < this.left + SAND_GRID &&
            j >= this.top && j < this.top + SAND_GRID) continue;
        const px = i * SAND_STEP, pz = j * SAND_STEP;
        const h = terrain.terrainHeightAt(px, pz);
        const c = terrain.climate(px, pz);
        const loose = smoothstep(0.52, 0.9, c.aridity ?? 0) * (1 - (c.beachCover ?? 0)) *
          smoothstep(0.8, 2.8, h - WATER_LEVEL);
        const slot = 2 * ((i & (SAND_GRID - 1)) + SAND_GRID * (j & (SAND_GRID - 1)));
        this.cells[slot] = THREE.DataUtils.toHalfFloat(h);
        this.cells[slot + 1] = THREE.DataUtils.toHalfFloat(loose && !terrain.townAt(px, pz, 6) ? loose : 0);
      }
    }
    this.source = terrain;
    this.left = left;
    this.top = top;
    this.texture.needsUpdate = true;
  }
}

export const sandFieldGLSL = /* glsl */ `
uniform sampler2D uSandField;
uniform float uSandLift;
vec2 sandAt(vec2 p) {
  return textureLod(uSandField, (p + ${(SAND_STEP / 2).toFixed(1)}) / ${SAND_SPAN.toFixed(1)}, 0.0).rg;
}`;
