import { MAX_SNOW_PRINTS } from './snow-trail';

export const snowPaintGLSL = /* glsl */ `
uniform vec4 uSoles[${MAX_SNOW_PRINTS}];
uniform vec2 uSoleSurface[${MAX_SNOW_PRINTS}];
uniform int uSoleCount;
uniform vec4 uSoleBounds;

// A compressed heel and a wider forefoot, with displaced snow along the lip.
// Evaluate the shape on the actual ground so prints wrap over sloping terrain.
vec3 footPrints(vec3 colour, vec2 p, float d, bool sand, float washReach, float sinceCrest) {
  if (uSoleCount == 0 || d > 15.0 || any(lessThan(p, uSoleBounds.xy)) ||
      any(greaterThan(p, uSoleBounds.zw))) return colour;
  float pressed = 0.0, rim = 0.0, damp = 0.0;
  for (int i = 0; i < ${MAX_SNOW_PRINTS}; i++) {
    if (i >= uSoleCount) break;
    vec4 stepAt = uSoles[i];
    vec2 delta = p - stepAt.xy;
    if (dot(delta, delta) > 0.065) continue;
    vec2 surface = uSoleSurface[i];
    if (sand != (surface.x >= 0.0)) continue;
    float strength = length(stepAt.zw);
    vec2 forward = stepAt.zw / max(strength, 0.001);
    vec2 q = vec2(dot(delta, vec2(-forward.y, forward.x)), dot(delta, forward));
    vec2 toe = (q - vec2(0.0, 0.058)) / vec2(0.068, 0.106);
    vec2 heel = (q + vec2(0.0, 0.086)) / vec2(0.054, 0.066);
    vec2 arch = (q + vec2(0.0, 0.013)) / vec2(0.044, 0.087);
    float shape = min(min(length(toe), length(heel)), 0.30 + 0.70 * length(arch));
    float grit = vnoise(delta * 60.0) - 0.5;
    float edge = shape + 0.12 * grit;
    if (sand) {
      // Water only weakens prints which predate the passing crest.
      float cleared = smoothstep(-0.08, 0.05, surface.y - sinceCrest);
      strength *= 1.0 - washReach * cleared;
      edge += (1.0 - surface.x) * (0.16 * grit - 0.08);
      damp = max(damp, surface.x);
    }
    float depth = 1.0 - smoothstep(0.49, 1.13, edge);
    float roll = (1.0 - smoothstep(0.0, 0.42, abs(edge - 1.16)));
    float light = dot(delta, uSun.xz) * 3.4;
    pressed = max(pressed, strength * depth * (1.0 + light));
    rim = max(rim, strength * roll * (1.0 - light));
  }
  if (sand) {
    vec3 hollow = mix(vec3(0.26, 0.34, 0.38), vec3(0.41, 0.42, 0.37), damp);
    return colour * (1.0 - hollow * pressed + vec3(1.0, 0.85, 0.60) * rim * mix(0.14, 0.09, damp));
  }
  return colour * (1.0 - vec3(0.34, 0.27, 0.14) * pressed + rim * 0.095);
}

// Keep the sun-facing planes below the bloom knee. Blue sky in the hollows,
// warm light on the crests and gentle windswept ridges replace soil pigments.
vec3 snowSurface(vec3 p, vec3 n, float d, float sun, float ao, float grain, float brush) {
  vec2 q = p.xz + mod(uOrigin, 4096.0);
  float banks = vnoise(q * 0.125) - 0.5;
  float fleecy = vnoise(q * 0.5 + banks) - 0.5;
  float roll = dot(n, uSun) + banks * 0.065 + fleecy * 0.025;
  float facing = smoothstep(-0.35, 1.06, roll);
  // Snow keeps the sky's cool light in its hollows while walls and paths warm.
  vec3 shade = uShade * vec3(0.86, 0.98, 1.1);
  vec3 light = uSunColor * vec3(0.788, 0.860, 0.985);
  vec3 c = mix(shade, light, sun * (0.22 + 0.78 * facing));
  c *= 1.0 + banks * 0.070 + fleecy * 0.033 + 0.056 * brush;
  if (d < 20.0 && !uCheapPaint) {
    float fade = (1.0 - smoothstep(4.0, 20.0, d)) * smoothstep(0.09, 0.38, abs(dot(n, normalize(uInvViewLocal[3].xyz - p))));
    float ridge = vnoise(q * vec2(0.75, 3.0) + banks * 4.0 + fleecy);
    c *= 1.0 + fade * ((ridge - 0.5) * 0.055 + (grain - 0.5) * 0.021);
    float ice = smoothstep(0.955, 1.0, vnoise(q * 39.0));
    c += vec3(0.17, 0.19, 0.20) * ice * fade * facing * sun * (1.0 - uNight);
  }
  return c * mix(0.33, 1.0, ao);
}`;
