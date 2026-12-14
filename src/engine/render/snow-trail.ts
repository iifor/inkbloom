import { Vector2, Vector4 } from 'three';
import { smoothstep } from '@/world/math/noise';

export const MAX_SNOW_PRINTS = 28;
const LIFE = 26;

/** One shared, bounded pool for snow and sand. Subtract the render origin
 * before sending positions to GLSL, including on distant continents. */
export class FootprintTrail {
  private readonly steps = Array.from({ length: MAX_SNOW_PRINTS }, () => ({
    x: 0, y: 0, z: 0, sin: 0, cos: 0, born: -Infinity, pressure: 0, moisture: -1, erosion: 0,
  }));
  private head = 0;
  readonly soles = this.steps.map(() => new Vector4());
  // First channel is -1 for snow or 0..1 for sand moisture. Second is age.
  readonly surfaces = this.steps.map(() => new Vector2());
  readonly bounds = new Vector4();
  private lastTime = 0;
  count = 0;

  clear(): void {
    for (const s of this.steps) s.born = -Infinity;
    this.count = this.head = 0;
  }

  press(x: number, y: number, z: number, yaw: number, pressure: number, time: number, moisture = -1): void {
    const s = this.steps[this.head]!;
    this.head = (this.head + 1) % MAX_SNOW_PRINTS;
    s.x = x; s.y = y; s.z = z;
    s.sin = -Math.sin(yaw); s.cos = -Math.cos(yaw);
    s.born = time;
    s.pressure = pressure;
    s.moisture = moisture;
    s.erosion = 0;
  }

  update(eye: { x: number; y: number; z: number }, origin: Vector2, time: number, wind = 0): void {
    const elapsed = Math.max(0, time - this.lastTime);
    this.lastTime = time;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    this.count = 0;
    for (const s of this.steps) {
      const age = time - s.born;
      if (age > LIFE) continue;
      if (s.moisture >= 0) {
        // Accumulate blown sand. A lull must not restore erased footprints.
        s.erosion += Math.min(age, elapsed) * smoothstep(0.6, 7, wind) * (1 - s.moisture) * 3.6;
      }
      if ((s.x - eye.x) ** 2 + (s.z - eye.z) ** 2 + (s.y - eye.y) ** 2 > 16 ** 2) continue;
      const x = s.x - origin.x, z = s.z - origin.y;
      const fade = s.moisture < 0 ? smoothstep(6, LIFE, age)
        : smoothstep(2.4, 15 + s.moisture * 10, age + s.erosion);
      const strength = s.pressure * (1 - fade);
      if (strength < 0.01) continue;
      this.surfaces[this.count]!.set(s.moisture, age);
      this.soles[this.count++]!.set(x, z, s.sin * strength, s.cos * strength);
      x0 = Math.min(x0, x); z0 = Math.min(z0, z);
      x1 = Math.max(x1, x); z1 = Math.max(z1, z);
    }
    if (this.count) this.bounds.set(x0 - 0.26, z0 - 0.26, x1 + 0.26, z1 + 0.26);
  }
}

export { FootprintTrail as SnowTrail };
