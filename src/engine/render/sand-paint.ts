import { sandFieldGLSL } from './sand-field';

/** A fixed bed with moving streamers. Use neighbouring compass directions
 * instead of rotating world UVs when the wind veers. The frequencies are
 * integral repeats of the 256-texel noise lattice over 4096 metres. */
export const sandPaintGLSL = /* glsl */ `
${sandFieldGLSL}
vec2 sandStream(vec2 p, vec2 axis, vec2 travel, float eddy, float hollow, float detail) {
  vec2 side = vec2(-axis.y, axis.x);
  float run = dot(p, axis);
  float bank = dot(p, side);
  float along = run - dot(travel, axis);
  // A wandering channel with an irregular width. The long bends hold their
  // shape while thinner strands split and rejoin around them.
  float bend = vnoise(vec2(run * 0.0625, bank * 0.0625 + 7.0)) - 0.5;
  float crosswind = bank + 11.0 * bend + 1.45 * eddy;
  float bar = vnoise(vec2(run * 0.125 + 21.0, bank * 0.0625));
  float t = fract((crosswind + 6.0) / 16.0) * 16.0 - 8.0;
  float offset = abs(t);
  float width = 0.65 + 1.55 * bar + 1.28 * hollow;
  float ribbon = 1.0 - smoothstep(0.04 * width, width, offset);
  float edge = smoothstep(0.0, 0.64 * width, offset) * (1.0 - smoothstep(width, 1.65 * width, offset));
  float current = vnoise(vec2(along * 0.125, crosswind * 0.5 + 0.28 * eddy));
  float curl = vnoise(vec2(along * 0.25 + 3.2, crosswind + 5.0)) - 0.5;
  float streak = crosswind + 0.30 * curl + 0.056 * sin(3.14159265 * along + eddy * 5.0);
  float silk = smoothstep(0.42, 0.85, vnoise(vec2(along * 0.5 + 0.33 * curl, streak * 4.0)));
  float lace = 0.0;
  if (!uCheapPaint && detail > 0.0) {
    float rake = vnoise(vec2(along * 0.75, streak * 14.0 + 2.0 * curl));
    lace = detail * (smoothstep(0.55, 0.87, rake) - 0.19);
  }
  float thread = 1.0 - smoothstep(0.0, 0.36, abs(t - 1.6 * curl - 0.5 * eddy));
  float stream = 0.10 + 0.46 * current + 0.56 * silk + 0.48 * lace;
  return vec2((0.09 + ribbon) * stream + thread * current * 0.49, edge * (0.4 + 0.6 * bar));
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
  vec2 sand = vec2(0.0);
  if (turn < 1.0) sand = (1.0 - turn) * sandStream(p, mainAxis, drift, eddy, hollow, detail);
  if (turn > 0.0) sand += turn * sandStream(p, vec2(1.0, sign(air.x * air.y)), drift, eddy, hollow, detail);
  float gust = windFront(windAtLocal(local), uWind);
  float strength = uSandLift * there.g;
  float veil = sand.x * (0.76 + 0.44 * gust) * (0.72 + 0.55 * hollow);
  // Rust-coloured shoulders separate the pale slipstream from sunlit dunes.
  base *= 1.0 - vec3(0.08, 0.155, 0.15) * sand.y * strength;
  return mix(base, vec3(1.03, 0.97, 0.81), min(0.88, veil * strength));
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
