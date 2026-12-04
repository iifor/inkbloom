// Regional landforms before water and settlements. Several scales have distinct jobs:
// warped regions choose plains/foothills, a stretched ridge field connects mountains,
// and small noise only supplies the surface detail appropriate to that region.
import { FifoCache } from '../fifo-cache';
import { hashAt } from '../math/hash';
import { createNoise2D, fbm, smoothstep } from '../math/noise';

export interface LandformSample {
  height: number;
  mountain: number;
}

export interface LandformsSampler {
  (x: number, z: number): LandformSample;
  heightAt(x: number, z: number): number;
  mountainAt(x: number, z: number): number;
}

const TILE_KEY_BIAS = 0x200000;
const TILE_KEY_STRIDE = 0x400000;

export function createLandforms(seed: number): LandformsSampler {
  const noise = (salt: string) => createNoise2D(hashAt(seed, `landform-${salt}`));
  const warpX = noise('warp-x'),
    warpZ = noise('warp-z'),
    region = noise('region');
  const ridge = noise('ridge'),
    base = noise('base'),
    detail = noise('detail');
  const sampleHeightAndMountain = (x: number, z: number, out: Float64Array, offset: number): void => {
    const u = x + 210 * warpX(x / 1900, z / 1900);
    const v = z + 210 * warpZ(x / 1900, z / 1900);
    const province = fbm(region, u / 2300, v / 2300, 2);
    const mountain = smoothstep(-0.02, 0.42, province);
    const foothill = smoothstep(-0.3, 0.12, province);
    // Elongated, softly warped ridges instead of isolated bumps of equal size.
    const mountainLift =
      mountain > 0
        ? mountain * (14 + 78 * (1 - Math.abs(fbm(ridge, (u + v * 0.32) / 680, (v - u * 0.2) / 1300, 3))) ** 2.4)
        : 0;
    const plain = 4.5 + 3 * fbm(base, u / 1200, v / 1200, 2);
    const rolling = fbm(detail, u / 210, v / 210, 3);
    out[offset] = plain + foothill * 6 + mountainLift + rolling * (0.9 + foothill * 3 + mountain * 3);
    out[offset + 1] = mountain;
  };
  const scratch = new Float64Array(2);
  // Height, biome and mesh-normal queries revisit the same 4 m corners. Keep exact
  // double-precision values in bounded tiles; arbitrary positions are never quantized.
  const tiles = new FifoCache<number, Float64Array>(128);
  let lastTx = NaN,
    lastTz = NaN;
  let lastTile: Float64Array | undefined;
  let resultTile: Float64Array = scratch;
  let resultOffset = 0;

  const resolve = (x: number, z: number): void => {
    const ix = x * 0.25,
      iz = z * 0.25;
    if (!Number.isInteger(ix) || !Number.isInteger(iz)) {
      sampleHeightAndMountain(x, z, scratch, 0);
      resultTile = scratch;
      resultOffset = 0;
      return;
    }
    const tx = Math.floor(ix / 32),
      tz = Math.floor(iz / 32);
    let tile = tx === lastTx && tz === lastTz ? lastTile : undefined;
    if (!tile) {
      const key = (tx + TILE_KEY_BIAS) * TILE_KEY_STRIDE + (tz + TILE_KEY_BIAS);
      tile = tiles.get(key);
      if (!tile) {
        tile = new Float64Array(32 * 32 * 2).fill(NaN);
        tiles.set(key, tile);
      }
      lastTx = tx;
      lastTz = tz;
      lastTile = tile;
    }
    const i = ((iz - tz * 32) * 32 + ix - tx * 32) * 2;
    if (Number.isNaN(tile[i])) sampleHeightAndMountain(x, z, tile, i);
    resultTile = tile;
    resultOffset = i;
  };

  const fn = ((x: number, z: number): LandformSample => {
    resolve(x, z);
    return { height: resultTile[resultOffset]!, mountain: resultTile[resultOffset + 1]! };
  }) as LandformsSampler;
  fn.heightAt = (x: number, z: number): number => {
    resolve(x, z);
    return resultTile[resultOffset]!;
  };
  fn.mountainAt = (x: number, z: number): number => {
    resolve(x, z);
    return resultTile[resultOffset + 1]!;
  };
  return fn;
}
