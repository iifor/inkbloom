import type { Vector2 } from 'three';

/** Do the large subtraction before conversion to GPU floats. This is the
 * same repeating map as the camera-relative sample on grass roots. */
export function windOrigin(out: Vector2, origin: Vector2, travel: Vector2): void {
  out.set((origin.x - travel.x) % 96, (origin.y - travel.y) % 96);
}

/** Wind-map coordinates, in metres. Both axes repeat after 96 m, so the
 * field vertex path can reduce its camera offset before converting to float.
 * Two bent wave fronts trade influence as the wind changes direction. */
export const windFrontGLSL = /* glsl */ `
float windFront(vec2 metres, vec2 wind) {
  vec2 a = metres * (6.2831853 / 96.0);
  vec2 wave = sin(7.0 * a + 1.4 * sin(3.0 * a.yx + a));
  vec2 weight = wind * wind;
  return smoothstep(0.12, 0.93, dot(wave, weight) / (0.25 + weight.x + weight.y));
}`;
