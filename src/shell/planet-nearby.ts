import type { PlanetSurface } from '@/world/planet/surface';
import { WATER_LEVEL } from '@/world/wilderness/water-level';

// At walking scale the globe texture is only one texel across. Survey the same
// terrain as the player, with reusable 40 m samples as the map is panned.
const STEP = 40;
const PIXELS = 176;
const clamp = (n: number) => Math.max(0, Math.min(1, n));
export function nearbyTerrain(
  ctx: CanvasRenderingContext2D,
  planet: PlanetSurface,
  elevation: (x: number, z: number) => number,
  range: number,
) {
  const map = document.createElement('canvas');
  map.width = map.height = PIXELS;
  const paint = map.getContext('2d')!;
  const raster = paint.createImageData(PIXELS, PIXELS);
  const samples = new Map<number, number>();
  let lastLat = NaN,
    lastLon = NaN;
  function height(x: number, z: number) {
    // Packed charts fit within +/- 50,000 samples per axis.
    const key = x * 131072 + z;
    let value = samples.get(key);
    if (value === undefined) {
      value = elevation(x * STEP, z * STEP);
      samples.set(key, value);
    }
    return value;
  }
  return (diameter: number, lat: number, lon: number) => {
    if (ctx.canvas.width !== diameter) ctx.canvas.width = ctx.canvas.height = diameter;
    if (lastLat !== lat || lastLon !== lon) {
      lastLat = lat;
      lastLon = lon;
      if (samples.size > 50000) samples.clear();
      const ca = Math.cos(lat),
        sa = Math.sin(lat),
        cl = Math.cos(lon),
        sl = Math.sin(lon);
      const scale = (2 * range) / (PIXELS * planet.radius);
      const disc = ((PIXELS / 2 + 1) * scale) ** 2;
      for (let row = 0; row < PIXELS; row++) {
        const north = (PIXELS / 2 - row - 0.5) * scale;
        for (let col = 0; col < PIXELS; col++) {
          const east = (col + 0.5 - PIXELS / 2) * scale;
          if (east * east + north * north > disc) continue;
          const front = Math.sqrt(1 - north * north - east * east);
          const meridian = ca * front - sa * north;
          const p = planet.project({
            x: sl * meridian + cl * east,
            y: sa * front + ca * north,
            z: cl * meridian - sl * east,
          });
          const gx = p.x / STEP,
            gz = p.z / STEP;
          const x = Math.floor(gx),
            z = Math.floor(gz),
            u = gx - x,
            v = gz - z;
          const nw = height(x, z),
            ne = height(x + 1, z),
            sw = height(x, z + 1),
            se = height(x + 1, z + 1);
          const a = nw + u * (ne - nw),
            b = sw + u * (se - sw);
          const metres = a + v * (b - a) - WATER_LEVEL;
          const land = clamp(metres + 0.65),
            hill = clamp(metres / 95),
            deep = clamp(-metres / 15);
          const slope = (ne - nw) * (1 - v) + (se - sw) * v + b - a;
          const contour =
            metres > 6 ? Math.max(0, 1 - Math.abs(metres / 12 - Math.round(metres / 12)) * 11) : 0;
          const shade = Math.max(-19, Math.min(14, slope * 0.85)) - 12 * contour;
          const i = (row * PIXELS + col) * 4;
          raster.data[i] = (126 - 39 * deep) * (1 - land) + (185 + hill * 23 + shade) * land;
          raster.data[i + 1] = (170 - 23 * deep) * (1 - land) + (193 - hill * 13 + shade) * land;
          raster.data[i + 2] = (174 - 12 * deep) * (1 - land) + (143 - hill * 11 + shade) * land;
          raster.data[i + 3] = 255;
        }
      }
      paint.putImageData(raster, 0, 0);
    }
    ctx.clearRect(0, 0, diameter, diameter);
    ctx.drawImage(map, 0, 0, diameter, diameter);
  };
}
