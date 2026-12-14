import { Vector4, type Vector3 } from 'three';
import { smoothstep } from '@/world/math/noise';

export const MEADOW_CONTACTS = 6;
const RECOVER = 1.48;

/** A grounded plant stays bent briefly and springs back past its rest pose. */
export function bendAt(age: number): number {
  if (age < 0 || age >= RECOVER) return 0;
  const press = smoothstep(0, 0.085, age) * (1 - smoothstep(0.28, 1.04, age));
  const rebound = smoothstep(0.78, 1.12, age) * (1 - smoothstep(1.12, RECOVER, age));
  return press - 0.13 * rebound;
}

export class MeadowMotion {
  private readonly steps = Array.from({ length: MEADOW_CONTACTS }, () => ({
    x: 0, y: 0, z: 0, at: -Infinity, force: 0,
  }));
  private next = 0;
  readonly presses = { value: this.steps.map(() => new Vector4()) };
  readonly size = { value: 0 };

  press(x: number, y: number, z: number, time: number, force: number): void {
    const step = this.steps[this.next]!;
    step.x = x; step.y = y; step.z = z; step.at = time; step.force = force;
    this.next = (this.next + 1) % MEADOW_CONTACTS;
  }

  update(p: Vector3, time: number): void {
    let count = 0;
    for (const step of this.steps) {
      const strength = step.force * bendAt(time - step.at);
      if (Math.abs(strength) < 0.001) continue;
      const dx = step.x - p.x, dz = step.z - p.z;
      if (dx * dx + dz * dz > 49) continue;
      this.presses.value[count++]!.set(dx, step.y - p.y, dz, strength);
    }
    this.size.value = count;
  }

  clear(): void {
    this.size.value = 0;
    for (const step of this.steps) step.at = -Infinity;
  }
}
