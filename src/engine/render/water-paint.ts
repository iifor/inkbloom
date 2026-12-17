// Water in the paint pass (paint-shader.ts): the rivers' current, read from a small table
// around the player, the rings a swimmer or a fish leaves, and the surface itself: the sky
// and whatever stands on the far bank mirrored in slow ripples that drift downstream, glints,
// the sun's web of light on the bed in the shallows, and foam along the shore.
import * as THREE from 'three';
import { waveFieldGLSL } from './water-spectrum';
import { MAX_COLORS } from '@/content/palette';
import { CURRENT_STEP } from '@/world/wilderness/water-current';
import { WATER_LEVEL } from '@/world/wilderness/water-level';
import { BANK_CREST_PHASE, BANK_LAP_RATE } from '@/world/wilderness/water-waves';

export const RIVER_SAMPLES = 129;
const FLOW_CYCLE = 3.2;

/** Same surface on the streamed seabed and on the horizon beyond it. */
export const oceanGLSL = /* glsl */ `
// Distance increases toward land. The fronts slow down in the shallows,
// bunch up on points and arrive at different times along each bay.
const float surfRate = 1.41;
float breakerPhase(vec2 q, float shore) {
  float fold = vnoise(q * 0.09375 + vec2(11.7, -0.052 * uTime));
  float sets = vnoise(q * 0.03125 - vec2(0.036, 0.072) * uTime);
  float shoaling = 0.17 * clamp(shore, -10.0, 5.0);
  return shore * 0.235 + shoaling - uTime * surfRate + 1.53 * fold + 4.1 * sets;
}

vec3 oceanPaint(vec3 water, vec2 p, vec3 view, float footprint, float shore) {
  // Only the surplus blue of the open sea is washed towards grey teal; the green of the
  // shallows and the warm water of a low sun are already the right paint.
  float surplus = smoothstep(0.0, 0.16, water.b - water.g) * (1.0 - uNight);
  water = mix(water, dot(water, vec3(0.3, 0.59, 0.11)) * vec3(0.66, 1.13, 1.23), 0.72 * surplus);
  if (footprint > 25.0) return water;
  vec2 q = waterCoord(p);
  float wind = smoothstep(0.25, 7.8, length(uWind));
  float offshore = smoothstep(0.0, 55.0, -shore);
  float farFade = 1.0 - smoothstep(2.5, 22.0, footprint);
  float chopFade = 1.0 - smoothstep(0.29, 2.35, footprint);
  float groups = vnoise(q * 0.03125 - vec2(0.036, 0.072) * uTime);
  float spread = vnoise(q * 0.03125 + vec2(34.7, 6.9 - 0.048 * uTime));
  vec2 bend = vec2(groups, spread) - 0.5;
  // Broad sets propagate independently of the local wind. Vary their
  // energy over tens of metres so troughs separate groups of crests.
  vec4 swell = oceanField(p + bend * 14.0, uTime, footprint);
  float setStrength = mix(0.52, 1.12, smoothstep(0.18, 0.82, spread * 0.62 + groups * 0.38));
  vec4 chop = vec4(0.0);
  float flecks = 0.5, froth = 0.5, spray = 0.5;
  vec2 ripple = vec2(0.0);
  if (chopFade > 0.0) {
    vec2 eddy = vec2(vnoise(q * 0.15625 - vec2(0.17, 0.12) * uTime),
                      vnoise(q * 0.09375 + vec2(5.2, -0.15 * uTime))) - 0.5;
    chop = windField(p + bend * 6.0 + eddy * 2.25, uTime, footprint) * chopFade;
    float detail = 1.0 - smoothstep(0.07, 0.60, footprint);
    if (detail > 0.0) {
      flecks = vnoise(q * vec2(0.375, 0.625) - vec2(0.43, 0.68) * uTime);
      vec2 windDir = uWind / max(length(uWind), 0.25);
      // Short crosswind curls break up the leading lip of a whitecap.
      // Never multiply the changing wind direction by elapsed game time.
      vec2 curls = mat2(1.125, 0.6875, -0.4375, 2.3125) * q + eddy * 2.4
                 + vec2(flecks, 1.5 * flecks) - vec2(0.45, 1.80) * uTime;
      froth = mix(0.5, vnoise(curls), 1.0 - smoothstep(0.055, 0.22, footprint));
      float nearDetail = 1.0 - smoothstep(0.025, 0.105, footprint);
      if (nearDetail > 0.0)
        spray = mix(0.5, vnoise(curls * 2.0 + 1.6 * froth), nearDetail);
      ripple = pondField(p + eddy + windDir * (flecks - 0.5) * 0.66, uTime, windDir, footprint)
             * (detail * wind);
    }
  }
  float strength = mix(0.44, 1.0, offshore) * farFade * setStrength;
  vec2 slope = (0.23 * swell.xy + (0.044 + 0.117 * wind) * chop.xy + 0.18 * ripple
             + vec2(froth - 0.5, spray - 0.5) * (0.09 * wind)) * strength;
  vec3 normal = normalize(vec3(-slope.x, 1.0, -slope.y));
  vec3 refl = reflect(view, normal);
  float face = dot(slope, view.xz);
  float height = (swell.z + chop.z * wind * 0.42) * strength;
  float shade = clamp(0.86 * face + 0.105 * height + (groups - 0.5) * 0.115 * farFade, -0.17, 0.19);
  vec3 col = water * (1.0 + shade);
  vec3 sky = mix(uHorizon, uZenith, smoothstep(0.04, 0.76, refl.y));
  float gleam = smoothstep(0.027, 0.16, face + 0.055 * height);
  col = mix(col, sky, gleam * 0.21 * farFade);
  float sun = max(0.0, dot(refl, uSun));
  float glint = pow(sun, 88.0) * 0.18 + pow(sun, 410.0) * 0.55;
  col += uSunColor * glint * farFade * (1.0 - uNight) * (1.0 - uOvercast * 0.85);

  // A whitecap needs a steep crest and wind. A lone long wave only
  // changes the sky reflection. Filter small caps out before aliasing.
  // Break the combined crest. Thresholding each train separately leaves
  // a bright cross at every intersection, even where the waves cancel.
  float steep = 0.66 * chop.z + 0.70 * swell.z + 0.10 * length(chop.xy)
              + 0.22 * (flecks - 0.5);
  float lace = smoothstep(0.32, 0.78, 0.43 * flecks + 0.22 * groups + 0.35 * froth
                         + dot(ripple, vec2(0.57, 0.76)));
  float edge = 0.28 * (froth - 0.5) + 0.21 * (spray - 0.5);
  float fringe = smoothstep(0.28, 0.64, spray + 0.5 * (froth - 0.5));
  float foam = smoothstep(0.51, 0.66, steep + edge) * lace * strength * wind * chopFade;
  foam *= 0.16 + 0.84 * fringe;
  float surf = (1.0 - smoothstep(9.0, 38.0, -shore)) * (1.0 - smoothstep(0.12, 1.2, footprint));
  if (surf > 0.0) {
    float phase = breakerPhase(q, shore) + 0.63 * (flecks - 0.5) + 0.24 * chop.z;
    float crest = cos(phase);
    float shoal = smoothstep(0.25, 0.72, spread * 0.6 + 0.4 * groups + 0.12 * swell.z);
    float roll = smoothstep(0.78, 0.995, crest + 0.19 * (froth - 0.5)) * (0.09 + 0.78 * lace);
    float wash = smoothstep(0.50, 0.97, cos(phase + 0.93)) * lace * 0.3;
    float front = surf * mix(0.16, 1.0, shoal) * (0.64 + 0.36 * wind);
    vec3 turquoise = mix(vec3(0.30, 0.81, 0.78), vec3(0.08, 0.30, 0.41), uNight);
    col = mix(col, turquoise, surf * (0.12 + 0.075 * crest));
    foam = max(foam, front * (roll + wash) * (0.48 + 0.52 * fringe));
  }
  vec3 whitecap = mix(vec3(0.95, 0.99, 0.98), vec3(0.39, 0.59, 0.74), uNight);
  return mix(col, whitecap, min(0.91, foam) * (1.0 - uOvercast * 0.32));
}`;

// Compute each origin step in double precision. Reducing after a float32
// multiplication loses phase across thousands of steps on a large chart.
function bankAngle(p: string, x: number, z: number): string {
  const step = (k: number) => ((512 * k) % (2 * Math.PI)).toFixed(10);
  return `(dot(${p}, vec2(${x}, ${z})) + dot(uOrigin / 512.0, vec2(${step(x)}, ${step(z)})))`;
}

/** The current's functions: riverFlow and currentRipple. */
export const riverGLSL = /* glsl */ `
${waveFieldGLSL}
/** The surface velocity in xy, and the blend between still and flowing ripples in z. */
vec3 riverFlow(vec2 p) {
  vec2 cell = (p - uRiverGrid.xy) / uRiverGrid.z;
  vec2 edge = min(cell, vec2(uRiverGrid.w - 1.0) - cell);
  float margin = min(edge.x, edge.y);
  if (!uWildWater || margin <= 0.0) return vec3(0.0);
  vec2 velocity = texture2D(uRivers, (cell + 0.5) / uRiverGrid.w).rg * smoothstep(0.0, 8.0, margin);
  return vec3(velocity, smoothstep(0.018, 0.46, length(velocity)));
}
/** Short crests cross the channel and advect along it. Foam breaks into separate patches. */
vec2 currentRipple(vec2 q) {
  float bend = vnoise(q * vec2(0.4375, 0.3125));
  float ripple = vnoise(vec2(q.x * 0.46875, q.y * 1.40625 + bend * 0.7));
  float detail = vnoise(q * vec2(1.4375, 2.5) + 15.7);
  float whitecap = smoothstep(0.56, 0.76, ripple) * smoothstep(0.27, 0.62, bend * 0.55 + detail * 0.45);
  return vec2(mix(ripple, detail, 0.28), whitecap);
}
// Foam stretches into wider, slower wisps as it drifts downstream.
float capTrail(vec2 q) {
  float curl = vnoise(q * vec2(0.625, 0.34375)) - 0.5;
  vec2 samplePos = vec2(q.x * 0.875 + curl, q.y * 1.5 - 0.55);
  float wisps = vnoise(samplePos);
  float gaps = vnoise(samplePos * 2.25 + 18.4);
  return smoothstep(0.56, 0.79, wisps) * smoothstep(0.30, 0.66, gaps);
}
// Short detached surface streaks, spaced apart so the eye can track their movement.
float currentStreak(vec2 q) {
  float bend = vnoise(q * vec2(0.34375, 0.1875));
  float lane = vnoise(q * vec2(0.75, 0.15625) + vec2(bend * 1.2, 0.0));
  float gap = vnoise(q * vec2(0.46875, 0.8125) + 23.7);
  float ribbon = 1.0 - smoothstep(0.009, 0.072, abs(lane - 0.57));
  return ribbon * smoothstep(0.33, 0.68, gap) * smoothstep(0.13, 0.53, bend);
}
// Restore the world-space phase used by the splash audio, reducing each
// 512 m origin step before multiplying to retain precision on distant charts.
float bankPhase(vec2 p) {
  return fract(uTime * ${BANK_LAP_RATE} + 0.22 * sin(${bankAngle('p', 0.48, 0.31)}) +
    0.15 * sin(${bankAngle('p', -0.27, 0.64)}) + 0.12 * sin(${bankAngle('p', 0.93, -0.76)}));
}
// A narrow boundary between the two nearest Voronoi cells becomes the last foam threads.
float foamThreads(vec2 p, float age) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  vec2 nearest = vec2(9.0);
  for (int y=-1; y<=1; y++) {
    for (int x=-1; x<=1; x++) {
      vec2 offset = vec2(float(x), float(y));
      vec2 d = offset + hash22(cell + offset) - f;
      float distance2 = dot(d, d);
      if (distance2 < nearest.x) nearest = vec2(distance2, nearest.x);
      else nearest.y = min(nearest.y, distance2);
    }
  }
  float edge = nearest.y - nearest.x;
  return 1.0 - smoothstep(mix(0.65, 0.048, age), mix(0.92, 0.11, age), edge);
}`;

/** What the water throws back and what the sun throws through it: bankPaint, a quick painting
 * of something seen in the water's mirror, and sunWeb, the web of light on a shallow bed. */
export const mirrorGLSL = /* glsl */ `
vec3 naturalWaterTint(float clear, float sediment) {
  vec3 clean = mix(vec3(0.22, 0.52, 0.53), vec3(0.62, 0.86, 0.75), clear);
  vec3 ochre = mix(vec3(0.50, 0.49, 0.36), vec3(0.72, 0.65, 0.46), clear);
  return mix(clean, ochre, sediment * 0.54);
}
// Soften blue skylight while keeping warm reflections at sunrise and dusk.
vec3 naturalWaterSky(vec3 sky) {
  float blueCast = smoothstep(0.0, 0.24, sky.b - sky.r);
  float gray = dot(sky, vec3(0.2126, 0.7152, 0.0722));
  return mix(sky, vec3(gray) * vec3(0.90, 1.04, 0.99), blueCast * 0.5);
}
/** The loading picture's wash of grey teal, at the brightness the light and ripples gave it:
 * deep jade in the troughs, celadon across the open water, cream where it catches the sky. */
vec3 tealWash(vec3 c) {
  float light = dot(c, vec3(0.3, 0.59, 0.11));
  vec3 wash = mix(vec3(0.25, 0.49, 0.51), vec3(0.45, 0.67, 0.64), smoothstep(0.28, 0.56, light));
  wash = mix(wash, vec3(0.70, 0.84, 0.78), smoothstep(0.54, 0.78, light));
  wash = mix(wash, vec3(0.97, 0.97, 0.89), smoothstep(0.78, 0.97, light));
  return wash * light / dot(wash, vec3(0.3, 0.59, 0.11));
}
/** The colour of what the G-buffer holds at one pixel, painted quickly (its pigment in the
 * season's colour, in sun or in shade): enough for a reflection broken up by ripples. */
vec3 bankPaint(vec4 sampleData, vec3 at) {
  bool prop = paintedProp(sampleData);
  bool authored = prop || texturedFigure(sampleData);
  vec4 g = unpackSurface(sampleData);
  float code = g.g < 0.0 ? float(uGrass) : g.g;
  if (code >= ${MAX_COLORS}.0) code = mod(floor(code), ${MAX_COLORS}.0) + 0.9;
  int i = indexOf(code);
  vec3 pigment = seasonal(authored ? authoredAlbedo(sampleData) : uColors[i], uSeasonKind[i], at.xz);
  float inSun = smoothstep(0.0, 0.15, g.r * 2.0 - 1.0);
  vec3 c = pigment * mix(uShade * vec3(0.8, 0.8, 0.95), uSunColor, inSun);
  return mix(domainWash(c), c, prop || g.g < 0.0 ? domainInfluence(at) * uDomainMix : domainOf(code));
}
/** The sun's light gathered by the ripples into a moving web on what lies under shallow water:
 * two webs sliding across each other, brightest where their threads cross. */
float sunWeb(vec2 p) {
  vec2 a = p * 3.1 + vec2(uTime * 0.21, uTime * 0.13);
  vec2 b = p * 2.3 + vec2(-uTime * 0.17, uTime * 0.23) + 9.3;
  float wa = 1.0 - smoothstep(0.0, 0.07, abs(vnoise(a + (vnoise(b * 0.7) - 0.5) * 0.8) - 0.5));
  float wb = 1.0 - smoothstep(0.0, 0.07, abs(vnoise(b) - 0.5));
  return max(wa, wb) * 0.6 + wa * wb * 0.9;
}`;

export const wakeGLSL = /* glsl */ `
// A slow sculling pulse launches a broken crest and a smaller trailing one.
// Use local metres so the fine rings survive far from the planet chart origin.
vec3 treadWaves(vec2 p, float age, float time) {
  float r = length(p);
  float flutter = sin(9.0*p.x + 2.1*time) * cos(7.0*p.y - 1.6*time);
  float radius = r + 0.036*flutter + 0.027*sin(5.0*p.y + 3.0*p.x + time);
  float phase = radius * 1.93 - time * 1.34;
  float edge = fract(phase + 0.5) - 0.5;
  float crest = 1.0 - smoothstep(0.014, 0.105, abs(edge));
  float echo = 1.0 - smoothstep(0.0, 0.072, abs(edge + 0.23));
  float trough = 1.0 - smoothstep(0.015, 0.16, abs(edge - 0.12));
  float pulse = smoothstep(0.18, 0.34, r) * (1.0 - smoothstep(0.42, 1.48, r));
  pulse *= smoothstep(0.0, 0.23, time - max(0.0, r-0.32)*1.44) * (1.0 - smoothstep(0.07, 0.6, age));
  pulse *= 0.18 + 0.55*smoothstep(-0.42, 0.56, flutter + 0.28*sin(17.0*p.x - 11.0*p.y + time));
  return vec3(crest + 0.34*echo, 0.82*trough, crest*0.51) * pulse;
}

vec3 wakeAt(vec2 surface) {
  vec2 uv = (surface - uWakeBounds.xy) / uWakeBounds.z;
  if (!uHasWakes || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec3(0.0);
  vec2 edge = min(uv, 1.0 - uv);
  return texture2D(uWakeField, uv).rgb * smoothstep(0.0, 0.06, min(edge.x, edge.y));
}`;

/** The water's surface, inlined into the paint pass's main(): it works on that pass's locals
 * (s, wpos, rd, col, light, lit, sat, fish) and changes col. */
/** Metres from the eye within which a figure is the swimmer's own arms (see swim-arms.ts). */
export const OWN_ARMS = 1.2;

/** Overlapping circular wave packets, as in Unity's RainRipples. Their radial slopes perturb
 * the reflection normal; a separate crest mask keeps the rings visible under overcast skies. */
export const rainRingsGLSL = /* glsl */ `
vec3 rainRings(vec2 p, vec2 current, float density) {
  const float cellSize = 0.9;
  const float waveNumber = 46.0;
  const float windowRate = 3.14159265 / 0.34;
  vec2 cell = floor(p / cellSize);
  vec2 drift = current * (0.12 / max(1.0, length(current) * 0.5));
  vec2 slope = vec2(0.0);
  float crests = 0.0;
  // The maximum radius plus drift is smaller than one cell. Include neighbors so rings
  // cross cell boundaries instead of getting cut off.
  for (int z = -1; z <= 1; z++) {
    for (int x = -1; x <= 1; x++) {
      vec2 id = cell + vec2(float(x), float(z));
      vec2 seed = hash22(id);
      float period = mix(1.3, 2.1, seed.x);
      float phase = uTime / period + seed.y;
      float age = fract(phase) * period;
      if (age >= 1.1) continue;
      vec2 event = id + floor(phase) * vec2(1.73, 2.41);
      float drop = 1.0 - smoothstep(density - 0.1, density, hash21(event + 7.8));
      if (drop <= 0.0) continue;
      vec2 center = (id + mix(vec2(0.1), vec2(0.9), hash22(event + 4.0))) * cellSize;
      vec2 delta = p - center - drift * age;
      float r = length(delta);
      float edge = r - age * mix(0.32, 0.5, seed.y);
      if (edge < -0.27 || edge > 0.07) continue;
      float windowPhase = (edge + 0.27) * windowRate;
      float window = sin(windowPhase);
      float carrier = edge * waveNumber;
      float fade = drop * smoothstep(0.01, 0.14, age) * (1.0 - smoothstep(0.38, 1.1, age));
      // Differentiate the windowed sine along the radius to get the surface slope.
      float waveSlope = cos(carrier) * window * window + (2.0 * windowRate / waveNumber) * sin(carrier) * window * cos(windowPhase);
      slope -= (delta / max(r, 0.03)) * waveSlope * fade;
      crests += max(0.0, sin(carrier)) * window * window * fade;
    }
  }
  return vec3(clamp(slope, -1.0, 1.0), min(1.0, crests));
}`;

export const waterGLSL = /* glsl */ `
    float washReach = 0.0, sinceCrest = 0.0;
#ifdef PAINT_WATER
    vec3 eye = uInvView[3].xyz;
    float bankRange = 0.0;
    float tide = 0.0;
    float bankStrength = 0.0;
    float lapPhase = 0.0;
    float runup = 0.0;
    // Sample the same swash under a boot as on the adjacent sand.
    bool tidalFigure = figure && uOpenSea > 0.0 && d < 42.0 && abs(meanDepth) < swashHeight &&
                       localShore(wpos.xz, distantShore) < 4.0;
    if (uWildWater && ((ground || boulder) && !figure || tidalFigure) && !fish && abs(meanDepth) < swashHeight &&
        d < 110.0 && eye.y > ${WATER_LEVEL}) {
      float bankSpeed = length(riverFlow(wpos.xz).xy);
      // The last shallow pixels can fall between current samples. Look just downslope.
      float bankSlope = length(wn.xz);
      if (!figure && bankSpeed < 0.24 && bankSlope > 0.04) {
        vec2 downslope = wn.xz / bankSlope;
        float nearbySpeed = length(riverFlow(wpos.xz + downslope * 2.3).xy);
        bankSpeed = max(bankSpeed, nearbySpeed * smoothstep(0.04, 0.18, bankSlope) * 0.64);
      }
      float coast = uOpenSea > 0.0 ? localShore(wpos.xz, distantShore) : 100.0;
      tide = (1.0 - smoothstep(1.8, 4.0, coast)) * (1.0 - smoothstep(0.05, 0.35, bankSpeed));
      float windLap = 0.23 + 0.22 * smoothstep(0.0, 6.0, length(uWind));
      bankStrength = max(smoothstep(0.025, 0.24, bankSpeed), mix(windLap, 0.55, tide));
      bankRange = (1.0 - smoothstep(72.0, 110.0, d)) * smoothstep(0.0, 0.5, eye.y - ${WATER_LEVEL});
      float bankNoise = vnoise(waterCoord(lpos.xz) * 0.46875);
      float shortWave = sin(${bankAngle('lpos.xz', 1.37, -1.04)} + uTime * 5.5 + bankNoise * 3.0);
      lapPhase = bankPhase(lpos.xz);
      float angle = (lapPhase - ${BANK_CREST_PHASE}) * 6.2831853;
      float tideAge = 0.0;
      float crest = (cos(angle) + 0.25 * cos(2.0 * angle) + 0.20 * shortWave * bankStrength) / 1.45;
      sinceCrest = fract(lapPhase - ${BANK_CREST_PHASE}) / ${BANK_LAP_RATE};
      if (tide > 0.0) {
        float surfAngle = breakerPhase(waterCoord(lpos.xz), coast);
        // Seconds since this part of the travelling breaker crossed the sand.
        if (tide > 0.5) sinceCrest = fract(-surfAngle / 6.2831853) * (6.2831853 / surfRate);
        tideAge = fract(-surfAngle / 6.2831853 + ${BANK_CREST_PHASE} - 0.61);
        // A steep advancing face and a longer retreat, with a residual film.
        float swash = 0.78 * cos(surfAngle) + 0.22 * cos(2.0 * surfAngle);
        crest = mix(crest, 0.18 + 0.82 * swash, tide);
      }
      // A few centimetres already carry the water far across a flat tidal shelf.
      float reach = 0.03 + 0.17 * smoothstep(0.025, 0.24, bankSpeed) + 0.13 * smoothstep(0.24, 0.95, bankSpeed);
      reach += (0.018 + 0.028 * windLap) * (1.0 - tide) * (1.0 - smoothstep(0.0, 0.24, bankSpeed));
      reach = mix(reach, 0.046 + 0.24 * windLap, tide);
      runup = reach * mix(0.65, 1.0, bankNoise) * bankRange;
      // Wetness follows the reach and timing of the last crest, on both sides of the mean level.
      float wetReach = 1.0 - smoothstep(runup * 0.42, runup + 0.001, -meanDepth);
      float age = fract(lapPhase - 0.61);
      float wetness = wetReach * mix(smoothstep(0.0, 0.14, age) * (1.0 - smoothstep(0.28, 0.98, age)),
        smoothstep(0.0, 0.14, tideAge) * (1.0 - smoothstep(0.28, 0.98, tideAge)), tide);
      wetness *= (figure ? 0.0 : bankStrength) * bankRange * (1.0 - smoothstep(0.06, 0.35, meanDepth));
      float sheen = pow(max(0.0, dot(reflect(rd, vec3(0.0, 1.0, 0.0)), uSun)), 36.0);
      col = col * (1.0 - wetness * 0.23) + uSunColor * sheen * wetness * 0.17 * (1.0 - uNight);
      washReach = 1.0 - smoothstep(runup * 0.85, runup + 0.012, -meanDepth);
      runup *= crest * (1.0 - smoothstep(0.26, swashHeight, abs(meanDepth)));
    }
#endif
    // Dry sand and wet shores both carry footprints. Only surf washes them away.
    if (ground && uSoleCount > 0 && snowLayer < 0.5 && uWildWater) {
      col = footPrints(col, lpos.xz, d, true, washReach, sinceCrest);
    }
#ifdef PAINT_WATER
    // The rendered waterline moves where this wave height intersects the terrain.
    float waterDepth = meanDepth + runup;
    bool submerged = uWildWater && waterDepth > 0.0;
    // The deep-sea base replaces this entire layer on fully offshore terrain.
    bool openBed = submerged && ground && !fish && !figure && uOpenSea >= 1.0 &&
                   (waterDepth >= 26.0 || (d >= 240.0 && waterDepth >= 2.5));
    if (!openBed && (indexOf(s.g) == uWater || submerged)) {
      // water mirrors the painted sky, more so at a glancing angle; slow ripple bands drift
      // across it and the sun glints off their crests
      float surfaceY = submerged ? ${WATER_LEVEL} + runup : wpos.y;
      float t = clamp((eye.y - surfaceY) / max(0.001, eye.y - wpos.y), 0.0, 1.0);
      vec2 rp = submerged ? mix(eye.xz, wpos.xz, t) : wpos.xz;
      vec2 lrp = submerged ? mix(uInvViewLocal[3].xz, lpos.xz, t) : lpos.xz;
      // still water ripples in place; in a river the ripples stretch along the current and are
      // carried downstream: two copies drifting half a cycle apart, each faded out as it
      // starts over (the two-phase flow technique)
      // Measure detail at the water plane, not the bed behind it. A river
      // viewed almost edge-on should hold a reflection, not sparkling noise.
      float distanceToWater = length(lrp - uInvViewLocal[3].xz);
      float pixel = length(vec3(lrp - uInvViewLocal[3].xz, eye.y - surfaceY)) / (uRes.y * max(0.04, -rd.y));
      float detailRange = (1.0 - smoothstep(0.066, 0.27, pixel)) * (1.0 - smoothstep(100.0, 230.0, distanceToWater));
      vec2 wp = waterCoord(lrp);
      // Wind roughens patches of open water independently of the current.
      vec2 airAt = windAtLocal(lrp);
      float still = vnoise(wp * 0.65625 + vec2(uTime * 0.06, 0.0));
      if (detailRange > 0.0) still = mix(still, vnoise(wp * 2.3125 - uTime * 0.09), 0.4 * detailRange);
      // A spring is a raised water mesh with its own level. Constrain the
      // response to that material so a painted prop never picks up a wake.
      vec2 fromSpring = lrp - (uWarm.xy - uOrigin);
      bool springPool = !submerged && uWildWater && uWarm.z > 0.0 &&
                        length(fromSpring) < uWarm.z + 0.25;
      vec3 flow = springPool ? vec3(0.0) : riverFlow(rp);
      float speed = length(flow.xy);
      // Slow inland drift advects rain and wakes without raising whitecaps.
      // Blend continuously into channel waves at the inlet and leave the sea alone.
      float atShore = submerged && uOpenSea > 0.0 ? localShore(rp, distantShore) : 100.0;
      float pond = submerged && eye.y > surfaceY
        ? smoothstep(0.0, 12.0, atShore) * (1.0 - smoothstep(0.365, 0.76, speed)) : 0.0;
      // Ocean waves are composited after the seabed. Do not paint river
      // crests underneath them as well, especially on a shallow shelf.
      float marine = 1.0 - smoothstep(0.0, 7.0, atShore);
      float riverWaves = (1.0 - pond) * (1.0 - marine);
      float breeze = smoothstep(0.12, 4.8, length(uWind));
      float exposure = smoothstep(0.025, 0.82, waterDepth);
      // Pond slopes can still reflect wind beyond the capillary detail range.
      bool pondWaves = pond > 0.0 && breeze > 0.0 && exposure > 0.0 && pixel < 0.81 && !fish && !figure;
      float windBand = detailRange > 0.0 || pondWaves ? windFront(airAt, uWind) : 0.0;
      float gust = windBand * detailRange;
      float currentDetail = flow.z * (1.0 - pond);
      float rapids = smoothstep(0.68, 2.3, speed);
      float sediment = 0.0;
      if (submerged && speed > 0.07 && pond < 1.0) {
        // Stable in world space, with broad stretches that stay clear between silty reaches.
        float siltReach = smoothstep(0.52, 0.74, vnoise(wp * 0.03125 + vec2(43.4, 17.2)));
        sediment = siltReach * smoothstep(0.07, 0.31, speed) * mix(1.0, 0.45, rapids) * (1.0 - pond);
      }
      vec2 along = speed > 0.001 ? flow.xy / speed : vec2(0.0, 1.0);
      vec2 across = vec2(along.y, -along.x);
      float ph0 = fract(uTime / ${FLOW_CYCLE.toFixed(1)} + vnoise(wp * 0.0625) * 0.45);
      float ph1 = fract(ph0 + 0.5);
      float swap = smoothstep(0.0, 0.5, abs(ph0 - 0.5));
      vec2 drift0 = flow.xy * ph0 * ${FLOW_CYCLE.toFixed(1)};
      vec2 drift1 = flow.xy * ph1 * ${FLOW_CYCLE.toFixed(1)};
      // Keep the noise in local origin space so turns in the current do not tear its phase.
      vec2 p0 = wp - drift0;
      vec2 p1 = wp - drift1 + 19.2;
      vec2 flowing = vec2(still, 0.0);
      float streak = 0.0;
      float foamTrail = 0.0;
      if (currentDetail > 0.0 && detailRange > 0.0) {
        // Both phases share the distortion, so rolling over cannot jump the foam.
        vec2 warp = (vec2(vnoise(wp * 0.90625 - flow.xy * sin(uTime * 0.5) * 0.4),
          vnoise(wp * 0.84375 + across * cos(uTime * 0.61) + 12.6)) - 0.5) * 0.66;
        p0 += warp;
        p1 += warp;
        float orientation = smoothstep(0.35, 0.88, abs(along.x));
        if (orientation < 1.0) {
          flowing = mix(currentRipple(p0), currentRipple(p1), swap);
          streak = mix(currentStreak(p0), currentStreak(p1), swap);
        }
        if (orientation > 0.0) {
          flowing = mix(flowing, mix(currentRipple(p0.yx), currentRipple(p1.yx), swap), orientation);
          streak = mix(streak, mix(currentStreak(p0.yx), currentStreak(p1.yx), swap), orientation);
        }
        if (rapids > 0.0 && waterDepth > 0.01 && eye.y > surfaceY && !fish && !figure && d < 130.0) {
          vec2 trail0 = p0 + drift0 * 0.22;
          vec2 trail1 = p1 + drift1 * 0.22;
          if (orientation < 1.0) foamTrail = mix(capTrail(trail0), capTrail(trail1), swap);
          if (orientation > 0.0)
            foamTrail = mix(foamTrail, mix(capTrail(trail0.yx), capTrail(trail1.yx), swap), orientation);
        }
        // A finer layer slips downstream faster with a little cross-stream shear.
        if (rapids > 0.0 && !uCheapPaint) {
          vec2 shear = across * 0.31;
          float lace = mix(vnoise((p0 - (drift0 * 0.35 + shear * ph0)) * 4.6875),
                           vnoise((p1 - (drift1 * 0.35 + shear * ph1)) * 4.6875), swap);
          flowing.y *= mix(0.52, 1.0, smoothstep(0.28, 0.76, lace));
        }
      }
      float rip = mix(still, flowing.x, currentDetail * detailRange);
      // Fine broken highlights: short lateral strokes on the leading edge of
      // longer ripples. The two flow phases carry the strokes downstream.
      float sparkle = 0.0;
      if (detailRange > 0.0 && !fish && !figure && riverWaves > 0.0) {
        vec2 scale = mix(vec2(1.5, 6.625), vec2(6.625, 1.5), smoothstep(0.35, 0.88, abs(along.x)));
        vec2 flutter = vec2(0.0, (still - 0.5) * 1.6 - uTime * 0.44);
        float ridge = mix(vnoise(p0 * scale + flutter), vnoise(p1 * scale + flutter), swap);
        float fragment = smoothstep(0.46, 0.73, rip + 0.15 * streak);
        sparkle = smoothstep(0.71, 0.91, ridge) * fragment * detailRange * (1.0 - smoothstep(0.025, 0.11, pixel));
        sparkle *= riverWaves;
        rip += (ridge - 0.5) * 0.21 * detailRange;
      }
      vec3 wakes = (submerged || springPool) ? wakeAt(lrp) : vec3(0.0);
      float treadAge = uTime - uTread.z;
      vec2 offsetTread = lrp - uTread.xy;
      if (submerged && eye.y > surfaceY && treadAge < 0.6 && dot(offsetTread, offsetTread) < 2.25) {
        vec3 rings = treadWaves(offsetTread, treadAge, uTime - uTread.w);
        wakes = max(wakes, rings);
      }
      vec3 rainRipples = vec3(0.0);
      if (uRainfall > 0.01 && eye.y > surfaceY && !fish) {
        float range = 1.0 - smoothstep(9.0, 30.0, length(vec3(rp - eye.xz, surfaceY - eye.y)));
        if (range > 0.0) {
          float strength = smoothstep(0.01, 0.28, uRainfall) * range;
          rainRipples = rainRings(lrp, flow.xy * flow.z, mix(0.25, 0.98, uRainfall)) * strength;
        }
      }
      vec2 slopeDir = mix(vec2(0.6, 0.48), along + across * 0.23, flow.z);
      vec2 surfaceSlope = (rip - 0.5) * slopeDir * mix(0.069, 0.19, rapids) * mix(0.32, 1.0, detailRange);
      float capillary = sin(dot(airAt, vec2(2.0, 5.0)) * (6.2831853 / 3.0) + 3.6 * still);
      surfaceSlope += uWind / (3.0 + length(uWind)) * (capillary * (0.009 + 0.035 * gust) * detailRange);
      // Shelter affects the background, never an impact at the surface.
      surfaceSlope *= riverWaves + 0.42 * marine;
      surfaceSlope += rainRipples.xy * 0.14 + (wakes.x + wakes.z - wakes.y) * vec2(0.05, -0.08);
      float roughness = 0.0;
      vec2 pondSlope = vec2(0.0);
      vec4 wave = vec4(0.0);
      float energy = 0.0;
      if (submerged && eye.y > surfaceY && !fish && !figure && pixel < 3.7 && (pondWaves || riverWaves > 0.0)) {
        vec2 packet = vec2(vnoise(wp * 0.09375 - vec2(0.032, 0.075) * uTime),
                           vnoise(wp * 0.15625 + vec2(0.055 * uTime, 8.7))) - 0.5;
        float patchWind = vnoise(wp * 0.03125 - vec2(0.029, 0.016) * uTime);
        if (pondWaves) {
          // Alternating wind lanes and sheltered patches, fading into the shallows.
          float fetch = mix(0.19, 0.78, smoothstep(0.26, 0.78, patchWind + packet.x * 0.33)) + 0.46 * windBand;
          roughness = pond * breeze * exposure * fetch * (1.0 - smoothstep(0.26, 0.81, pixel));
          vec2 windDir = normalize(uWind);
          vec2 phasePoint = lrp + packet * 1.22 + windDir * ((still - 0.5) * 0.38 * detailRange);
          pondSlope = pondField(phasePoint, uTime, windDir, pixel) * (0.205 * roughness);
          surfaceSlope -= pondSlope;
        }
        if (riverWaves > 0.0) {
          wave = windField(lrp + packet * 3.25 + (rip - 0.5) * 0.44 + (patchWind - 0.5) * 5.0, uTime * 0.72, pixel);
          energy = (0.72 + 0.27 * gust + 0.42 * packet.x + 0.16 * smoothstep(0.0, 6.0, length(uWind)))
                 * (1.0 - 0.56 * flow.z) * smoothstep(0.0, 0.21, waterDepth)
                 * mix(0.40, 1.16, smoothstep(0.13, 0.72, patchWind)) * riverWaves;
          surfaceSlope -= wave.xy * energy * 0.105;
        }
      }
      vec3 surfaceNormal = normalize(vec3(surfaceSlope.x, 1.0, surfaceSlope.y));
      vec3 rdir = reflect(rd, surfaceNormal);
      vec3 reflectedHaze = horizonOf(rdir);
      float grazing = 1.0 - clamp(-rd.y, 0.0, 1.0);
      vec3 bank = vec3(0.0);
      float bankWeight = 0.0;
      // What stands on the bank is mirrored too: follow the reflected ray out over the water
      // in lengthening strides, and where it passes behind something the frame holds above
      // the waterline, paint that. (Only what is on screen can be mirrored; the rest is sky.)
      // A steep sky ray far above the water cannot reach the opposite bank.
      float mirrorRange = (1.0 - smoothstep(65.0, 145.0, distanceToWater))
                        * (1.0 - smoothstep(0.38, 0.68, rdir.y) * smoothstep(5.0, 17.0, eye.y - surfaceY));
      if (!fish && rdir.y > 0.01 && mirrorRange > 0.0 && eye.y > surfaceY - 0.01) {
        // Project the camera ray once and march in homogeneous screen space.
        // Only the direction uses uViewProj, avoiding world-space cancellation
        // at million-metre coordinates. xy and w are all the march needs.
        vec3 startClip = vec3(vUv * 2.0 - 1.0, 1.0) * (submerged ? d * t : d);
        vec3 deltaClip = (uViewProj * vec4(rdir, 0.0)).xyw;
        // Reuse the surface point instead of unprojecting each candidate.
        vec3 toSurface = worldRay * (submerged ? t : 1.0);
        float stride = uCheapPaint ? 1.15 : 0.54;
        float gone = 0.0;
        for (int k = 0; k < 10; k++) {
          if (uCheapPaint && k == 7) break;
          gone += stride;
          stride *= uCheapPaint ? 1.86 : 1.72;
          vec3 clip = startClip + deltaClip * gone;
          if (clip.z <= 0.0) break;
          vec2 suv = clip.xy / clip.z * 0.5 + 0.5;
          if (suv.x <= 0.0 || suv.x >= 1.0 || suv.y <= 0.0 || suv.y >= 1.0) break;
          float raw2 = textureLod(tDepth, suv, 0.0).x;
          if (uReversedDepth > 0.5 ? raw2 <= 0.0 : raw2 >= 0.99999) continue;
          float d2 = linDepth(raw2);
          if (d2 > clip.z - 0.05 || d2 < clip.z - (1.5 + 0.6 * gone)) continue;
          vec3 at2 = eye + (toSurface + rdir * gone) * (d2 / clip.z);
          if (at2.y < surfaceY + 0.05) continue;
          vec2 rim = min(suv, 1.0 - suv);
          bank = bankPaint(textureLod(tScene, suv, 0.0), at2);
          // paler with distance, like everything far off
          bank = mix(bank, reflectedHaze, 1.0 - exp(-(d + gone) * 0.00065));
          bankWeight = smoothstep(0.0, 0.055, min(rim.x, rim.y)) * mirrorRange;
          break;
        }
      }
      // Only misses and feathered edges need sky shading.
      vec3 reflected = bank;
      if (bankWeight < 1.0) {
        vec3 skyLight = uCheapPaint ? mix(reflectedHaze, uZenith, smoothstep(0.0, 0.72, rdir.y)) : skyPaint(rdir, reflectedHaze);
        if (!uCheapPaint && rdir.y < 0.16 && seaward < 1.0) {
          vec4 hills = farRanges(rdir, reflectedHaze);
          skyLight = mix(skyLight, hills.rgb, hills.a * (1.0 - seaward) * (1.0 - 0.5 * uNight));
        }
        reflected = mix(submerged ? naturalWaterSky(skyLight) : skyLight, bank, bankWeight);
      }
      vec3 water;
      float opacity;
      float clear = exp(-max(0.0, waterDepth) * 0.82);
      vec3 waterPigment = paletteColor(float(uWater));
      vec3 naturalTint = naturalWaterTint(clear, sediment);
      if (submerged && uOpenSea > 0.0) {
        vec3 marineTint = mix(vec3(0.26,0.61,0.61), vec3(0.15,0.38,0.52), smoothstep(2.0,20.0,waterDepth));
        naturalTint = mix(naturalTint, marineTint, uOpenSea * smoothstep(0.15,2.0,waterDepth));
      }
      if (fish) {
        // Looking down, the reflection belongs to the lake surface, independent
        // of the fish's orientation. Below the surface only the water tint remains.
        float surface = smoothstep(-0.02, 0.06, eye.y - ${WATER_LEVEL});
        vec3 tint = (submerged ? naturalTint : waterPigment) * mix(uShade, uSunColor, 0.62);
        water = mix(tint, reflected, surface * (0.12 + 0.60 * grazing * grazing));
        opacity = mix(0.16, 0.37, smoothstep(0.2, 1.4, waterDepth)) + surface * grazing * 0.16;
      } else {
        float incidence = 1.0 - clamp(dot(-rd, surfaceNormal), 0.0, 1.0);
        float fres = 0.17 + 0.78 * incidence * incidence;
        fres += 0.055 * pond * exposure * (1.0 - incidence * incidence);
        fres *= 1.0 - 0.13 * gust * (1.0 - pond);
        vec3 tint = light * (submerged ? naturalTint : waterPigment * mix(vec3(0.47, 0.74, 0.84), vec3(1.0), clear));
        water = mix(tint, reflected, fres * mix(0.77, 0.94, clear));
        // Broken, light strokes follow the existing current. Fade individual
        // crests into the broad reflection before they become subpixel specks.
        float crestLight = smoothstep(0.63, 0.84, rip) * detailRange * riverWaves;
        water += vec3(0.56, 0.92, 0.94) * crestLight * 0.11 * (0.5 + 0.5 * lit) * (1.0 - uNight) * (1.0 - uOvercast);
        float sunFacing = max(0.0, dot(rdir, uSun));
        float glint = mix(pow(sunFacing, 120.0) * smoothstep(0.52, 0.75, rip),
                          pow(sunFacing, 380.0) * 0.75, pond);
        float silver = smoothstep(0.84, 0.99, capillary) * smoothstep(0.58, 0.78, rip) * gust * riverWaves;
        water += uSunColor * (glint * mix(0.42, 0.86, rapids) + silver * 0.42) * daylight * directSun;
        float rippleShade = clamp(dot(rainRipples.xy, vec2(0.09, -0.07)), -0.1, 0.1);
        water *= 1.0 + rippleShade;
        water = mix(water, vec3(0.82, 0.9, 0.98) * mix(light, vec3(1.0), 0.45), rainRipples.z * 0.42);
        opacity = submerged ? smoothstep(0.0, 0.15, waterDepth) * mix(0.94, 0.20, clear) : 1.0;
        // seen at a glancing angle even shallow water is a mirror: the bed shows only when
        // one looks down into it
        // (only partly: a river seen from its bank is nearly all at a glancing angle, and a
        // full mirror there shows the pale horizon and nothing of the water's own colour)
        if (submerged) opacity = max(opacity, smoothstep(0.0, 0.12, waterDepth) * grazing * grazing * 0.64);
        // From a hillside the broad surface wash should read through bed shadows,
        // even beyond the local current texture where individual crests disappear.
        if (submerged && ground && eye.y > surfaceY) {
          float overlook = smoothstep(45.0, 145.0, d) * smoothstep(5.0, 28.0, eye.y - surfaceY)
                         * (1.0 - uOpenSea);
          vec3 channel = mix(vec3(0.32, 0.55, 0.52), vec3(0.62, 0.76, 0.64), clear);
          vec3 ambientWater = channel * mix(uShade, uSunColor, 0.42 * (1.0 - uNight));
          water = mix(water, mix(ambientWater, reflected, 0.24 + 0.22 * grazing), overlook * 0.78);
          opacity = max(opacity, overlook * smoothstep(0.0, 0.40, waterDepth) * 0.86);
        }
        // Unresolved slopes soften the reflection. Only the faces tilted
        // towards the viewer catch a lighter strip of sky, never a foam mask.
        if (roughness > 0.0) {
          float tilt = dot(pondSlope, rd.xz);
          water *= 1.0 + clamp(1.55 * tilt, -0.1, 0.1);
          float skyShare = 0.067 * roughness + clamp(2.6 * tilt, 0.0, 0.14);
          water = mix(water, mix(reflected, uHorizon, 0.64), skyShare);
        }
        // Separate lit shoulders, deeper troughs and narrow, broken ribbons of
        // reflected sky. Keep a cool luminance contrast after direct sun fades.
        if (energy > 0.0) {
          float face = dot(wave.xy, vec2(0.36, 0.93));
          float ribbon = smoothstep(0.28, 0.58, wave.w + 0.10 * wave.z);
          float silverEdge = ribbon * smoothstep(0.34, 0.73, rip + 0.23 * wave.z);
          float lightSide = smoothstep(0.11, 0.64, face + wave.z * 0.18);
          vec3 skylight = mix(vec3(0.58, 0.88, 0.94), vec3(0.23, 0.49, 0.69), uNight);
          water *= 1.0 + energy * clamp(0.15 * face + 0.085 * wave.z, -0.17, 0.18);
          water = mix(water, skylight, energy * (0.19 * lightSide + 0.13 * silverEdge + 0.066 * wave.w)
                    * (1.0 - 0.28 * uOvercast));
          vec3 pearl = mix(vec3(0.87, 0.98, 0.98), vec3(0.40, 0.69, 0.88), uNight);
          water = mix(water, pearl, silverEdge * energy * 0.42 * (1.0 - 0.39 * uOvercast));
        }
        if (submerged && eye.y > surfaceY && !figure) {
          // Wet pigment settles unevenly: broad pale blooms, and a darker line where the
          // wash dried a little way in from the bank. Mirrored trees keep their own colours.
          float bloom = vnoise(wp * 0.0625 + 4.7) * 0.6 + vnoise(wp * 0.21875 + 0.5 * still) * 0.4;
          float settled = smoothstep(0.10, 0.24, waterDepth + 0.14 * (bloom - 0.5))
                        * (1.0 - smoothstep(0.24, 0.62, waterDepth + 0.14 * (bloom - 0.5)));
          water *= 1.0 + (0.34 * (bloom - 0.5) - 0.13 * settled * (1.0 - tide)) * (1.0 - 0.6 * bankWeight);
          float washed = daylight * (1.0 - 0.62 * bankWeight) * (1.0 - 0.35 * marine) * (1.0 - 0.6 * sediment);
          water = mix(water, tealWash(water) * 1.07, washed * 0.80);
        }
        // A thin sheet still reads as water when seen from above, even over sand.
        float wash = bankRange * (1.0 - smoothstep(0.18, 0.45, abs(meanDepth)));
        if (tide > 0.0) opacity = max(opacity, tide * smoothstep(0.0, 0.027, waterDepth) * 0.53);
        opacity = max(opacity, wash * smoothstep(0.0, 0.055, waterDepth) * mix(0.17, 0.46, bankStrength));
        // the swimmer's own arms lie only just under the surface, yet should read as under it
        if (figure && d < ${OWN_ARMS.toFixed(1)}) opacity = max(opacity, 0.4 * smoothstep(0.0, 0.015, waterDepth));
        if (figure && submerged && eye.y > surfaceY) {
          // Red and orange fabric lose contrast first as the optical path
          // through the water grows. Keep the silhouette visible below the knee.
          float path = waterDepth / max(0.44, -rd.y);
          col *= exp(-marine * vec3(1.7, 0.56, 0.31) * min(path, 2.0));
          float coverWater = smoothstep(0.0, 0.038, waterDepth) * (0.30 + 0.58 * smoothstep(0.0, 0.91, path));
          opacity = max(opacity, mix(0.74 * smoothstep(0.0, 0.42, waterDepth), coverWater, marine));
        }
      }
      opacity += (1.0 - opacity) * sediment * smoothstep(0.08, 0.85, waterDepth) * 0.19;
      // the sun's web of light on the bed, where the water is shallow enough to see it
      if (submerged && !fish) {
        float shallow = smoothstep(0.03, 0.25, waterDepth) * (1.0 - smoothstep(0.7, 2.2, waterDepth));
        // (a close thing: from across the river the web is finer than a brush could draw)
        shallow *= (1.0 - smoothstep(7.0, 24.0, d)) * (1.0 - 0.45 * sediment);
        if (shallow > 0.0 && lit > 0.0 && uNight < 1.0)
          col += col * uSunColor * sunWeb(lpos.xz) * shallow * lit * 0.48 * (1.0 - uNight) * (1.0 - uOvercast);
      }
      if (!fish || eye.y > ${WATER_LEVEL})
        water += (vec3(0.45, 0.58, 0.5) * wakes.x - vec3(0.12, 0.16, 0.15) * wakes.y) * mix(0.4, 1.0, lit);
      col = mix(col, mix(domainWash(water), water, sat), opacity);
      // At ankle depth the clear water lets almost all of the bed show
      // through. Keep a broken sunlit crest visible above that transparent layer.
      if ((springPool || (submerged && ground && !figure && !fish)) && eye.y > surfaceY &&
          max(wakes.x, wakes.y) > 0.01) {
        float coverage = springPool ? 1.0 : smoothstep(0.0, 0.055, waterDepth);
        float shoulder = smoothstep(0.09, 0.48, wakes.x - wakes.y * 0.41);
        float hollow = smoothstep(0.06, 0.43, wakes.y - 0.60 * wakes.x);
        float clearBed = springPool ? 0.27 : mix(0.61, 0.22, opacity);
        contactRing = vec3(shoulder * coverage * clearBed * (0.70 + 0.30 * lit),
                           hollow * coverage * (springPool ? 0.055 : 0.16), sat);
      }
      if (submerged && ground && eye.y > surfaceY) {
        // Keep narrow flecks crisp. Water already has its own softened layers.
        paintAlpha = 0.90;
        float rim = (1.0 - smoothstep(0.0, 0.115, waterDepth)) * smoothstep(0.0, 0.028, waterDepth);
        float seam = rim * (1.0 - tide) * smoothstep(0.32, 0.68, rip + 0.15 * streak) * detailRange * 0.44;
        seam *= mix(1.0, 0.24 * breeze, pond);
        if (tide > 0.0) {
          float broken = vnoise(wp * 1.625 + 0.52 * still - uTime * 0.16);
          float film = vnoise(wp * 5.125 + 1.4 * broken - uTime * 0.63);
          float lip = smoothstep(0.001, 0.010, waterDepth) * (1.0 - smoothstep(0.015, 0.066, waterDepth));
          float fleck = smoothstep(0.30, 0.72, mix(broken, film, 0.37));
          seam += tide * lip * mix(0.13, 0.86, fleck) * bankRange;
        }
        vec3 sunTip = mix(vec3(0.75, 0.94, 0.98), uSunColor, 0.45);
        float flecks = sparkle * smoothstep(0.015, 0.21, waterDepth) * (0.26 + 0.51 * lit) * (1.0 - uOvercast);
        sunTip = mix(sunTip, vec3(0.41, 0.68, 0.86), uNight);
        float twinkle = mix(flecks * 0.78, sparkle * 0.36 * smoothstep(0.05, 0.32, waterDepth), uNight);
        col = mix(col, mix(domainWash(sunTip), sunTip, sat), min(0.90, twinkle + seam));
      }
      if (submerged && eye.y > surfaceY && wakes.z > 0.01) {
        float coverage = smoothstep(0.0, 0.09, waterDepth);
        float lace = vnoise(lrp * 13.0 - flow.xy * sin(uTime) * 0.6 + uTime * 0.85);
        float froth = smoothstep(0.06, 0.86, wakes.z + 0.32 * (lace - 0.5)) * coverage;
        froth *= 0.3 + 0.48 * smoothstep(0.27, 0.65, lace);
        vec3 foam = vec3(0.82, 0.94, 0.93) * (0.72 + 0.28 * lit) * (1.0 - uNight * 0.53);
        col = mix(col, mix(domainWash(foam), foam, sat), froth);
      }
      // Composite the moving surface detail over the bed, where transparency would hide it.
      if (!fish && !figure && eye.y > surfaceY && currentDetail > 0.0) {
        float detail = currentDetail * smoothstep(0.01, 0.18, waterDepth) * detailRange;
        vec3 crest = mix(vec3(0.66, 0.74, 0.71), vec3(0.89, 0.97, 0.99), rapids);
        crest *= mix(light, vec3(1.0), 0.38) * (1.0 - 0.47 * uNight);
        col *= 1.0 - detail * (1.0 - smoothstep(0.2, 0.46, flowing.x)) * 0.13;
        col = mix(col, mix(domainWash(crest), crest, sat), detail * streak * mix(0.48, 0.79, rapids));
        float breaker = flowing.y * (0.18 + 0.82 * rapids);
        float foam = foamTrail * rapids;
        if (foam > 0.025 && detail > 0.0 && d < 38.0) {
          float threads = mix(foamThreads(p0 * 5.0, ph0), foamThreads(p1 * 5.0, ph1), swap);
          foam *= mix(0.45, 1.0, threads);
        }
        vec3 whiteWater = vec3(0.92, 0.98, 1.0) * mix(light, vec3(1.0), 0.53) * (1.0 - 0.42 * uNight);
        col = mix(col, mix(domainWash(whiteWater), whiteWater, sat), detail * min(0.96, breaker * 0.95 + foam * 0.63));
      }
      // Broken foam rides the advancing edge and frays as the water retreats.
      if (submerged && bankRange > 0.0 && bankStrength > 0.0 && eye.y > surfaceY && waterDepth < 0.34) {
        float crest = smoothstep(0.0, 0.026, waterDepth) * (1.0 - smoothstep(0.05, 0.16, waterDepth));
        float wash = smoothstep(0.26, 0.57, lapPhase) * (1.0 - smoothstep(0.76, 0.98, lapPhase));
        float laced = mix(vnoise(p0 * 1.375), vnoise(p1 * 1.375), swap);
        float groups = vnoise(wp * 0.53125);
        float lace = smoothstep(0.23, 0.63, laced * 0.52 + groups * 0.48);
        float retreat = smoothstep(0.67, 0.98, lapPhase);
        float foamDepth = mix(0.065, 0.23, retreat) + (laced - 0.5) * 0.1;
        float backwash = (1.0 - smoothstep(0.02, 0.095, abs(waterDepth - foamDepth))) *
          smoothstep(0.60, 0.77, lapPhase) * (1.0 - smoothstep(0.82, 1.0, lapPhase));
        if (backwash * lace * bankRange * bankStrength > 0.035 && d < 32.0)
          backwash *= foamThreads(lpos.xz * 6.0 + vec2(laced), retreat);
        float foamAmount = min(0.87, crest * wash + backwash * 0.58) * lace * bankRange * bankStrength * (1.0 - tide);
        foamAmount *= 0.55 + 0.45 * smoothstep(0.28, 0.72, laced);
        vec3 foam = vec3(0.95, 0.97, 0.98) * mix(light, vec3(1.0), 0.47);
        col = mix(col, mix(domainWash(foam), foam, sat), foamAmount * (1.0 - 0.44 * uNight));
      }
    }
    // Contact line on arms and on the parts of a third-person figure
    // actually intersected by the moving water surface.
    if (uWildWater && figure && (d < ${OWN_ARMS.toFixed(1)} || tidalFigure)) {
      float width = tidalFigure ? clamp(d / uRes.y * 2.1, 0.009, 0.033) : 0.007;
      float meniscus = 1.0 - smoothstep(0.002, width, abs(waterDepth));
      col = mix(col, vec3(0.94, 0.97, 1.0) * mix(light, vec3(1.0), 0.5), meniscus * 0.45 * (1.0 - 0.6 * uNight));
    }
#else
    const bool submerged = false;
#endif
`;

/** The surface velocity field around the player, as a texture for the paint pass. */
export class RiverTable {
  private readonly data = new Uint16Array(RIVER_SAMPLES * RIVER_SAMPLES * 2);
  private readonly scratch = new Uint16Array(this.data.length);
  readonly grid = new THREE.Vector4(0, 0, CURRENT_STEP, RIVER_SAMPLES);
  private published = false;
  private pending: { x: number; z: number; steps: Generator<void, boolean> } | null = null;
  readonly texture = Object.assign(
    new THREE.DataTexture(this.data, RIVER_SAMPLES, RIVER_SAMPLES, THREE.RGFormat, THREE.HalfFloatType),
    { magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter },
  );

  /** Keep the last complete field visible while preparing a new one. */
  request(x0: number, z0: number, at: (x: number, z: number) => { x: number; z: number }): void {
    if (this.pending?.x === x0 && this.pending.z === z0) return;
    this.pending?.steps.return(false);
    this.pending = null;
    if (this.published && this.grid.x === x0 && this.grid.y === z0) return;
    this.pending = { x: x0, z: z0, steps: this.sample(x0, z0, at) };
  }

  update(budgetMs: number): void {
    const job = this.pending;
    if (!job || budgetMs <= 0) return;
    const until = performance.now() + budgetMs;
    do {
      const next = job.steps.next();
      if (next.done) {
        // Two stretches of still water can have the same RG16F field. Advance
        // its world origin even when no texels need to be sent to the GPU.
        if (next.value) {
          this.data.set(this.scratch);
          this.texture.needsUpdate = true;
        }
        this.grid.set(job.x, job.z, CURRENT_STEP, RIVER_SAMPLES);
        this.published = true;
        this.pending = null;
        return;
      }
    } while (performance.now() < until);
  }

  get ready(): boolean {
    return this.pending === null;
  }

  private *sample(
    x0: number,
    z0: number,
    at: (x: number, z: number) => { x: number; z: number },
  ): Generator<void, boolean> {
    // Only the current job may write the staging buffer. Cancellation closes
    // its generator, and every new job overwrites all rows before publication.
    const next = this.scratch;
    let changed = !this.published;
    const dx = (x0 - this.grid.x) / CURRENT_STEP;
    const dz = (z0 - this.grid.y) / CURRENT_STEP;
    const reuse = this.published && Number.isInteger(dx) && Number.isInteger(dz);
    const left = Math.max(0, -dx);
    const right = Math.min(RIVER_SAMPLES, RIVER_SAMPLES - dx);
    for (let row = 0; row < RIVER_SAMPLES; row++) {
      const oldZ = row + dz;
      const overlap = reuse && oldZ >= 0 && oldZ < RIVER_SAMPLES && left < right;
      for (let column = 0; column < RIVER_SAMPLES; column++) {
        const i = (row * RIVER_SAMPLES + column) * 2;
        if (overlap && column === left) {
          const old = (oldZ * RIVER_SAMPLES + left + dx) * 2;
          next.set(this.data.subarray(old, old + (right - left) * 2), i);
          column = right - 1;
        } else {
          const v = at(x0 + column * CURRENT_STEP, z0 + row * CURRENT_STEP);
          next[i] = THREE.DataUtils.toHalfFloat(v.x);
          next[i + 1] = THREE.DataUtils.toHalfFloat(v.z);
        }
        if (column % 32 === 31) yield;
      }
      // Compare the packed row inside the streaming budget, including any
      // samples copied from a different position in the previous grid.
      if (!changed) {
        const end = (row + 1) * RIVER_SAMPLES * 2;
        for (let i = row * RIVER_SAMPLES * 2; i < end; i++) {
          if (next[i] !== this.data[i]) {
            changed = true;
            break;
          }
        }
      }
      yield;
    }
    return changed;
  }

  dispose(): void {
    this.pending?.steps.return(false);
    this.pending = null;
    this.texture.dispose();
  }
}
