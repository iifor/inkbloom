import { Vector2, Vector4 } from 'three';
import { smoothstep } from '@/world/math/noise';

export const MAX_SNOW_PRINTS = 28;
const LIFE = 26;

/** One local player's temporary relief in the snow. Store doubles in world
 * space and subtract the render origin before sending any positions to GLSL. */
export class SnowTrail {
  private readonly steps = Array.from({ length: MAX_SNOW_PRINTS }, () => ({
    x: 0, y: 0, z: 0, sin: 0, cos: 0, born: -Infinity, pressure: 0,
  }));
  private head = 0;
  readonly soles = this.steps.map(() => new Vector4());
  readonly bounds = new Vector4();
  count = 0;

  clear(): void {
    for (const s of this.steps) s.born = -Infinity;
    this.count = this.head = 0;
  }

  press(x: number, y: number, z: number, yaw: number, pressure: number, time: number): void {
    const s = this.steps[this.head]!;
    this.head = (this.head + 1) % MAX_SNOW_PRINTS;
    s.x = x; s.y = y; s.z = z;
    s.sin = -Math.sin(yaw); s.cos = -Math.cos(yaw);
    s.born = time;
    s.pressure = pressure;
  }

  update(eye: { x: number; y: number; z: number }, origin: Vector2, time: number): void {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    this.count = 0;
    for (const s of this.steps) {
      const age = time - s.born;
      if (age > LIFE || (s.x - eye.x) ** 2 + (s.z - eye.z) ** 2 + (s.y - eye.y) ** 2 > 16 ** 2) continue;
      const x = s.x - origin.x, z = s.z - origin.y;
      const strength = s.pressure * (1 - smoothstep(6, LIFE, age));
      if (strength < 0.01) continue;
      this.soles[this.count++]!.set(x, z, s.sin * strength, s.cos * strength);
      x0 = Math.min(x0, x); z0 = Math.min(z0, z);
      x1 = Math.max(x1, x); z1 = Math.max(z1, z);
    }
    if (this.count) this.bounds.set(x0 - 0.26, z0 - 0.26, x1 + 0.26, z1 + 0.26);
  }
}
