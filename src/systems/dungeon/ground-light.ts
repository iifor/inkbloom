import * as T from 'three';
import type { PhysicsWorld } from '@/engine/physics/world';

// One texel per 12.5 cm in local dungeon space. Red is contact shadow,
// green is lantern spill, blue is projected shade, alpha is floor height.
// The field is shared by the main view and the water reflection.
const side = 1024;
export class GroundLight {
  private readonly data = new Uint8Array(side * side * 4);
  readonly texture = new T.DataTexture(this.data, side, side);
  constructor() {
    this.texture.magFilter = this.texture.minFilter = T.LinearFilter;
  }
  private stamp(
    x: number,
    z: number,
    w: number,
    d: number,
    channel: number,
    power: number,
    softness: number,
    skew = 0,
  ) {
    const u = (x + 64) * 8,
      v = (z + 102) * 8;
    const hw = w * 8,
      hd = d * 8,
      spread = hw + Math.abs(skew) * hd;
    for (let row = Math.max(0, Math.floor(v - hd)); row < Math.min(side, v + hd); row++) {
      const dz = row + 0.5 - v;
      for (let col = Math.max(0, Math.floor(u - spread)); col < Math.min(side, u + spread); col++) {
        const dx = col + 0.5 - u - skew * dz;
        const dist =
          softness === 0 ? Math.max(Math.abs(dx / hw), Math.abs(dz / hd)) : Math.hypot(dx / hw, dz / hd);
        if (dist >= 1) continue;
        const a = softness === 0 ? 1 : Math.min(1, (1 - dist) / softness);
        const i = (row * side + col) * 4 + channel;
        this.data[i] = Math.max(this.data[i]!, Math.round(255 * power * a * a * (3 - 2 * a)));
      }
    }
  }
  spill(x: number, z: number, strength: number, radius: number) {
    this.stamp(x, z, radius, radius, 1, strength, 1);
  }
  bake(world: PhysicsWorld) {
    for (const { group, min, max } of world.query({ x: -51, y: -2, z: -93 }, { x: 51, y: 20, z: 16 })) {
      const x = (min.x + max.x) * 0.5,
        z = (min.z + max.z) * 0.5,
        w = (max.x - min.x) * 0.5,
        d = (max.z - min.z) * 0.5;
      if (group === 'path') {
        this.stamp(x, z, w, d, 3, (max.y + 0.5) / 3, 0);
        continue;
      }
      if (group === 'rail') {
        this.stamp(x, z, w + 0.31, d + 0.28, 0, 0.59, 0.89);
        continue;
      }
      const radius = group === 'echo' ? 0.55 : group === 'lamp' ? 0.76 : Math.max(w, d);
      this.stamp(x, z, radius + 0.64, radius + 0.54, 0, 0.85, 0.65);
      const length = Math.min(4.2, max.y * 0.58);
      this.stamp(
        x + 0.45 * length,
        z + 0.48 * length,
        radius + 0.35,
        length * 0.74 + 0.39,
        2,
        0.82,
        0.46,
        0.94,
      );
    }
    this.texture.needsUpdate = true;
  }
}
