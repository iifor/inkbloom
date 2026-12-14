import { Vector4, type Vector2 } from 'three';
import { rainPoolGLSL } from '@/world/climate/puddles';

const LIMIT = 6;
const LIFE = 1.08;

/** Short capillary ripples on wet ground. They never enter the river wake field. */
export class PuddleRipples {
  private readonly hits = Array.from({ length: LIMIT }, () => new Vector4(0, 0, -10, 0));
  readonly values = this.hits.map(() => new Vector4());
  private next = 0;

  add(x: number, z: number, now: number, power: number): void {
    this.hits[this.next]!.set(x, z, now, power);
    this.next = (this.next + 1) % LIMIT;
  }

  clear(): void {
    for (const hit of this.hits) hit.w = 0;
  }

  update(origin: Vector2, now: number): number {
    let n = 0;
    for (const h of this.hits) {
      const age = now - h.z;
      if (h.w > 0 && age >= 0 && age < LIFE)
        this.values[n++]!.set(h.x - origin.x, h.y - origin.y, age, h.w);
    }
    return n;
  }
}

export const puddleGLSL = /* glsl */ `
${rainPoolGLSL}
uniform vec4 uPuddleHits[${LIMIT}];
uniform int uPuddleCount;

// Keep a broad heel swell, a narrow leading rim and a weaker reflected ring.
// xy tilts the reflected sky, z is the signed crest/trough contrast.
vec3 poolWaves(vec2 p) {
  vec3 wave = vec3(0.0);
  for (int i = 0; i < ${LIMIT}; ++i) {
    if (i >= uPuddleCount) break;
    vec4 h = uPuddleHits[i];
    vec2 offset = p - h.xy;
    float r2 = dot(offset, offset);
    if (r2 > 2.56) continue;
    float dist = sqrt(r2);
    float phase = dist - 0.035 - h.z * (0.84 + 0.40 * h.w);
    if (phase > 0.16 || phase < -0.42) continue;
    float width = 0.038 + 0.03 * h.z;
    vec3 bands = (phase + vec3(0.0, 0.21, 0.095)) / width;
    vec3 amp = exp(-bands * bands);
    float force = h.w * smoothstep(0.0, 0.07, h.z) * (1.0 - smoothstep(0.19, ${LIFE}, h.z));
    wave += vec3(offset / max(0.05, dist) * (amp.x - amp.z), amp.x + 0.53 * amp.y - 0.52 * amp.z) * force;
  }
  return wave;
}`;
