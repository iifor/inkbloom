// The pigments of leaves and grass, taken from the loading page's painting: blue-green where a
// clump turns from the sun, sage olive across its middle, warm butter where the light lands.
// The scene's own light still decides how bright a leaf is; this decides which paint that is.
export const plantPaintGLSL = /* glsl */ `
float plantLight(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
/** One of four pigments from shade to sun, at exactly the brightness asked for. */
vec3 pigmentAt(float light, vec3 deep, vec3 middle, vec3 sunned, vec3 pale) {
  vec3 c = mix(deep, middle, smoothstep(0.30, 0.54, light));
  c = mix(c, sunned, smoothstep(0.50, 0.72, light));
  c = mix(c, pale, smoothstep(0.72, 0.92, light));
  return c * light / plantLight(c);
}
vec3 greenPigment(float light) {
  return pigmentAt(light, vec3(0.28, 0.42, 0.34), vec3(0.50, 0.57, 0.34), vec3(0.74, 0.72, 0.39), vec3(0.90, 0.83, 0.52));
}
/** A meadow gone to straw, with a little green left at the roots. */
vec3 strawPigment(float light) {
  return pigmentAt(light, vec3(0.40, 0.40, 0.30), vec3(0.66, 0.55, 0.33), vec3(0.88, 0.69, 0.38), vec3(0.95, 0.82, 0.54));
}
/** How far the year stands in autumn, 0..1. */
float autumnAt(float year) { return 1.0 - smoothstep(0.05, 0.19, abs(year - 0.625)); }
/** Maples: rosewood, terracotta, coral and peach. */
vec3 redPigment(float light) {
  return pigmentAt(light, vec3(0.52, 0.29, 0.29), vec3(0.83, 0.46, 0.33), vec3(0.95, 0.64, 0.44), vec3(0.98, 0.80, 0.60));
}
/** How green (x) and how red (y) a plant's own pigment is, so straw, blossom and gold stay. */
vec2 plantKind(vec3 base) {
  float top = max(base.r, max(base.g, base.b)) + 1e-3;
  return vec2(smoothstep(-0.10, 0.10, (base.g - base.r) / top) * smoothstep(0.02, 0.16, (base.g - base.b) / top),
              smoothstep(0.30, 0.52, (base.r - base.g) / top) * smoothstep(0.28, 0.5, (base.r - base.b) / top));
}
`;
