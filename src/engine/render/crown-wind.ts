/** Shared by camera and sunlight passes. A zero attribute (wood, distant
 * trees and other geometry) never enters the animation path. */
export const crownWindGLSL = /* glsl */ `
attribute float aCrownFlex;
float crownLayer() {
  return floor((aCrownFlex - 1.0) * 0.5);
}
vec2 crownOffset(vec2 wind, float time) {
  #ifdef USE_INSTANCING
    // Each spray's two rows share the layer. Its root stays pinned.
    if (aCrownFlex > 0.0 && mod(aCrownFlex, 2.0) == 0.0 && dot(wind, wind) > 0.0) {
      float layer = crownLayer();
      vec2 air = wind / (3.0 + length(wind));
      // Chunk-local coordinates keep the wave stable across origin shifts.
      float tree = dot(instanceMatrix[3].xz, vec2(0.29, 0.17)) + instanceMatrix[0].z;
      float shoot = dot(position, vec3(2.1, 3.5, -1.7));
      float swell = sin(time * 1.46 + tree - 0.31 * layer);
      float pulse = sin(time * 2.73 + tree + shoot);
      float flutter = sin(time * 5.7 + shoot * 2.4 + tree);
      float reach = 0.021 + 0.034 * layer;
      return reach * (air * (0.41 + 0.73 * swell + 0.27 * pulse)
             + vec2(-air.y, air.x) * (0.22 * pulse + 0.10 * layer * flutter));
    }
  #endif
  return vec2(0.0);
}
`;
