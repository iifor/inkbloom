// High ground in the paint pass. The land itself is a smooth height field shared with physics
// and the server, so ridges, gullies and bare faces are painted here: a relief turns the
// surface's normal, sunlight breaks over it, and snow keeps to what still lies flat enough.
//
// Positions arrive modulo RELIEF_PERIOD. Every frequency here is a whole number of noise
// lattices over that distance, so a mountain never changes as the render origin moves.
export const RELIEF_PERIOD = 65536;

export const mountainPaintGLSL = (noiseSize: number): string => /* glsl */ `
/** Value noise with its exact slope: x = value, yz = derivative. The filtered lookup in vnoise
 * moves in steps of 1/256 of a cell, which a slope would turn into a visible grid. */
vec3 slopeNoise(vec2 p) {
  vec2 i = floor(p), f = p - i;
  ivec2 lo = ivec2(mod(i, ${noiseSize}.0)), hi = ivec2(mod(i + 1.0, ${noiseSize}.0));
  float a = texelFetch(uNoise, lo, 0).r, b = texelFetch(uNoise, ivec2(hi.x, lo.y), 0).r;
  float c = texelFetch(uNoise, ivec2(lo.x, hi.y), 0).r, d = texelFetch(uNoise, hi, 0).r;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  float k = a - b - c + d;
  return vec3(a + (b - a) * u.x + (c - a) * u.y + k * u.x * u.y, du * vec2(b - a + k * u.y, c - a + k * u.x));
}
/** The same noise folded into sharp crests between broad hollows, with its slope. */
vec3 ridgeNoise(vec2 p) {
  vec3 n = slopeNoise(p);
  float side = n.x < 0.5 ? 1.0 : -1.0;
  return vec3(1.0 - abs(2.0 * n.x - 1.0), 2.0 * side * n.yz);
}
/** The painted relief at q: xy = its slope along x and z, z = how near a crest this is (0..1).
 * Fine folds leave before they shrink to a pixel. */
vec3 cragSlope(vec2 q, float d) {
  vec2 bend = vec2(vnoise(q * 0.01171875), vnoise(q * 0.01171875 + 17.3)) * 24.0;
  float fine = 1.0 - smoothstep(300.0, 900.0, d);
  vec3 a = ridgeNoise((q + bend) * 0.015625);
  vec3 b = ridgeNoise((q + bend * 0.6) * 0.04296875 + 5.1);
  vec2 slope = 30.0 * a.x * a.yz * 0.015625 + 6.5 * b.yz * 0.04296875;
  if (fine > 0.0) slope += 1.9 * fine * ridgeNoise(q * 0.109375 + 9.7).yz * 0.109375;
  return vec3(slope, a.x * 0.62 + b.x * 0.38);
}
/** Bare rock: rose and ochre ledges over plum undersides, in tilted beds laid with the brush. */
vec3 cragRock(vec3 p, vec2 q, float crest, float grain, float brush, float d) {
  float bed = p.y * 0.17 + dot(q, vec2(0.015625, -0.0078125)) + 1.7 * vnoise(q * 0.01953125 + 3.0) + 0.35 * grain;
  float ledge = vnoise(vec2(bed * 2.0, 4.5));
  float thin = vnoise(vec2(bed * 7.0, 11.5)) - 0.5;
  vec3 c = mix(vec3(0.43, 0.40, 0.54), vec3(0.75, 0.64, 0.63), smoothstep(0.22, 0.74, ledge * 0.7 + crest * 0.4));
  c *= 1.0 + thin * 0.2 * (1.0 - smoothstep(80.0, 320.0, d)) + brush * 0.5;
  return c * mix(vec3(1.0), vec3(1.08, 0.90, 0.75), uDryClimate);
}`;
