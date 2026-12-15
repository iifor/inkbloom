import { sandFieldGLSL } from './sand-field';

/** A fixed bed with moving streamers. Use neighbouring compass directions
 * instead of rotating world UVs when the wind veers. The frequencies are
 * integral repeats of the 256-texel noise lattice over 4096 metres. */
export const sandPaintGLSL = /* glsl */ `
${sandFieldGLSL}
float sandStream(vec2 p, vec2 axis, vec2 travel, float eddy, float hollow, float detail) {
  vec2 side = vec2(-axis.y, axis.x);
  float run = dot(p, axis);
  float bank = dot(p, side);
  float along = run - dot(travel, axis);
  // Short patches travel with the wind. Broad, fixed bends keep the grains
  // following the same terrain as the gust passes.
  float bend = vnoise(vec2(run * 0.125, bank * 0.125 + 7.0)) - 0.5;
  float crosswind = bank + 2.4 * bend + 0.65 * eddy;
  float patchNoise = vnoise(vec2(along * 0.25, crosswind * 0.5));
  float cover = smoothstep(0.46, 0.88, patchNoise + 0.09 * hollow);
  float curl = vnoise(vec2(along * 0.5 + 3.2, crosswind + 5.0)) - 0.5;
  float streak = crosswind + 0.24 * curl;
  float wisps = smoothstep(0.42, 0.89, vnoise(vec2(along * 0.75, streak * 4.0)));
  float grains = 0.0;
  if (!uCheapPaint && detail > 0.0) {
    float rake = vnoise(vec2(along * 3.0, streak * 14.0 + 2.0 * curl));
    grains = detail * (smoothstep(0.48, 0.9, rake) - 0.28);
  }
  return cover * (0.15 + 0.85 * wisps) * (1.0 + grains);
}

vec3 windblownSand(vec3 base, vec2 local, float detail) {
  vec2 p = local + mod(uOrigin, 4096.0);
  vec2 there = sandAt(local);
  // Curvature across the local slope feeds more sand to hollows than to crests.
  vec2 air = uWind / max(0.001, length(uWind));
  vec2 across = 9.0 * vec2(-air.y, air.x);
  float valley = 0.5 * (sandAt(local + across).r + sandAt(local - across).r) - there.r;
  float hollow = smoothstep(-0.55, 0.85, valley);
  vec2 drift = mod(uDrift, 4096.0);
  vec2 mainAxis = abs(air.x) > abs(air.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  float turn = smoothstep(0.18, 0.62, min(abs(air.x), abs(air.y)));
  float eddy = vnoise(p * 0.25) - 0.5;
  float sand = 0.0;
  if (turn < 1.0) sand = (1.0 - turn) * sandStream(p, mainAxis, drift, eddy, hollow, detail);
  if (turn > 0.0) sand += turn * sandStream(p, vec2(1.0, sign(air.x * air.y)), drift, eddy, hollow, detail);
  float gust = windFront(windAtLocal(local), uWind);
  float strength = uSandLift * there.g;
  // Tint the local sand so shaded ground retains its value and hue.
  float amount = min(1.0, sand * strength * (0.55 + 0.65 * gust));
  return base * (1.0 + vec3(0.23, 0.21, 0.16) * amount);
}

// Wind combs the exposed surface into asymmetric, interrupted little ridges.
// The ridges stay behind when the gust subsides. Fade before they alias.
vec3 sandBed(vec3 base, vec2 local, float detail) {
  vec2 p = local + mod(uOrigin, 4096.0);
  float broad = vnoise(p * 0.125 + 23.0);
  float eddy = vnoise(p * 0.5 + 7.0);
  float seam = vnoise(p.yx * 0.25 + 1.7);
  float phase = fract(1.5 * p.x + 1.0 * p.y + 3.5 * broad + 1.0 * eddy + 1.8 * seam);
  float ripple = sin(6.2831853 * phase) - 0.37 * sin(12.566371 * phase);
  return base * (1.0 + ripple * detail * smoothstep(0.27, 0.67, broad) * smoothstep(0.03, 0.55, seam) * 0.045);
}`;
