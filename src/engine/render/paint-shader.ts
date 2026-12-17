// Three full-screen draws read the same G-buffer and write disjoint pixels of the painted frame.
// The default program handles ordinary surfaces, PAINT_SKY the background, PAINT_WATER the
// water and its margins. Keep the classification and the final canvas grain shared.
import { LANTERN_BASE, MAX_COLORS, PALETTE, color } from '@/content/palette';
import { INFECTION_RADIUS } from '@/world/infection';
import { TUNING } from '@/content/tuning';
import { WARM_COAST } from '@/world/climate/temperature';
import { BANK_HEIGHT, WATER_LEVEL } from '@/world/wilderness/generator';
import { snowHabitatGLSL, wildernessInfluenceGLSL } from './ink-material';
import { LAMP_COUNT, LAMP_REACH, LIT_ROOMS } from './lamps';
import { surfaceLayer } from './painted-textures';
import { skyGLSL, skyLightingVertex } from './sky-paint';
import {
  OWN_ARMS,
  oceanGLSL,
  mirrorGLSL,
  rainRingsGLSL,
  riverGLSL,
  wakeGLSL,
  waterGLSL,
} from './water-paint';
import { mountainPaintGLSL, RELIEF_PERIOD } from './mountain-paint';
import { plantPaintGLSL } from './plant-paint';
import { snowPaintGLSL } from './snow-paint';
import { puddleGLSL } from './puddle-paint';
import { sandPaintGLSL } from './sand-paint';
import { windFrontGLSL } from './wind-front';

/** Flower seas the paint pass washes in at once (the nearest). */
export const SEA_SLOTS = 6;
/** Azimuth samples of the real shoreline around a coastal observer. */
export const SEA_DIRECTIONS = 32;
export const COAST_SAMPLES = 9;
export const COAST_STEP = 512;

/** Cells on a side of the value-noise lattice (see makeNoise); the pattern repeats this often. */
export const NOISE_SIZE = 256;
/** Brush cells across the other channel of the noise texture. */
export const DAB_COUNT = 32;
/** The brush's colours come first in the palette; walls and doors are painted in them. */
const ACCENT_COUNT = PALETTE.findIndex((c) => !c.accent);

/** A full-screen quad, for this pass and the ones after it. */
export const postVert = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

export const paintVert = /* glsl */ `
varying vec2 vUv;
${skyLightingVertex}
void main() {
  skyLighting();
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

// The scene, depth and noise textures have only level zero. Requesting it
// explicitly also avoids implicit derivatives inside divergent water/edge loops.
export const postFrag = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform vec2 uRes;
uniform float uNear;
uniform float uFar;
uniform float uReversedDepth;
uniform highp sampler2DShadow uShaftMap;
uniform mat4 uViewShadowMatrix;
uniform float uShadowOn;
uniform sampler2D uNoise;
uniform sampler2D uRivers;
uniform vec4 uRiverGrid;
uniform vec3 uColors[${MAX_COLORS}];
uniform float uSolid[${MAX_COLORS}];
uniform float uTexture[${MAX_COLORS}];
uniform mat4 uInvProj;
uniform mat4 uInvView;
uniform mat4 uInvViewLocal;
uniform vec3 uFeetLocal;
uniform vec2 uOrigin;
uniform float uPlanetBend;
uniform float uOpenSea;
uniform vec2 uCoastCentre;
uniform float uLocalShore[${COAST_SAMPLES ** 2}];
uniform vec4 uSurfGrid;
uniform sampler2D uSurfShore;
uniform sampler2D uCruiseCoast;
uniform vec3 uCruiseGrid;
uniform float uSeaHorizon[${SEA_DIRECTIONS}];
/** World to clip space, for finding where a reflected ray lands on the screen. */
uniform mat4 uViewProj;
uniform vec3 uSun;
uniform vec3 uSunColor;
uniform vec3 uShade;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform float uNight;
uniform bool uCheapPaint;
uniform int uGlass;
uniform int uWater;
uniform bool uWildWater;
uniform sampler2D uWakeField;
uniform vec3 uWakeBounds;
uniform bool uHasWakes;
uniform vec4 uTread;
uniform int uGrass;
uniform int uSand;
uniform int uRock;
uniform int uSnow;
uniform int uCedar;
uniform sampler2D uCanopyBrush;
/** Hand-painted grey tiles of brushwork, a layer for each kind of surface (painted-textures.ts):
 * 0.5 changes nothing. And the cumulus atlas the sky is painted from (sky-paint.ts). */
uniform highp sampler2DArray uSurfaces;
uniform sampler2D uClouds;
/** Painted rooms seen through lit windows at night: six columns by four rows. */
uniform sampler2D uInteriors;
/** Lit windows near by (lamps.ts): where each lamp is, and how strongly it shines (0 none). */
uniform vec4 uLamps[${LAMP_COUNT}];
uniform float uSeasonKind[${MAX_COLORS}];
uniform vec4 uMeadow[4];
uniform vec4 uLeaf[4];
uniform vec4 uLeafAlt[4];
uniform float uYear;
uniform float uStagger;
uniform float uSeaTemp;
uniform float uLapse;
uniform float uCloud;
uniform float uOvercast;
uniform float uFog;
uniform float uFlightMist;
uniform float uWet;
uniform float uFreshSnow;
uniform float uDryClimate;
uniform vec2 uDrift;
uniform vec2 uWind;
uniform vec2 uWindAtOrigin;
${windFrontGLSL}
vec2 windAtLocal(vec2 p) {
  return p + uWindAtOrigin;
}
uniform float uCloudShade;
/** How bright a rainbow is (0 none), and how much hoar frost lies on the ground. */
uniform float uRainbow;
uniform float uFrost;
/** Rain falling (not snow), 0..1: drops ring the water where they land. */
uniform float uRainfall;
/** Flower seas near by (world/wilderness/groves.ts): x, z, radius (0 for none), and the palette
 * index of their colour plus how far in bloom (0..1) times 0.9; then their edge's lobe phases. */
uniform vec4 uSeas[${SEA_SLOTS}];
uniform vec4 uSeaLobes[${SEA_SLOTS}];
/** A warm spot (a hot spring): x, z, radius; snow will not lie within a few metres of it. */
uniform vec4 uWarm;
${snowHabitatGLSL}
uniform float uSkyDomain;
uniform vec2 uInkAreas[12];
uniform float uInkAreaStrength[12];
uniform int uInkAreaCount;
uniform vec4 uWildOccupations[12];
uniform int uWildOccupationCount;
uniform float uTime;
${wildernessInfluenceGLSL}

float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 hash22(vec2 p) { return vec2(hash21(p), hash21(p + 17.31)); }
/** Value noise: random values on a unit lattice, blended with smoothstep weights. The lattice
 * is a small texture of random values, so the GPU's own bilinear filter does the four-corner
 * blend in one read (the smoothed fraction picks where between the texel centres it reads). */
float vnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return textureLod(uNoise, (i + f + 0.5) / ${NOISE_SIZE}.0, 0.0).r;
}
${sandPaintGLSL}
${snowPaintGLSL}
${mountainPaintGLSL(NOISE_SIZE)}
${plantPaintGLSL}
${puddleGLSL}
${riverGLSL}
float fbm3(vec2 p) {
  return 0.5 * vnoise(p)
       + 0.24 * vnoise(p * 2.03 + 17.1)
       + 0.1152 * vnoise(p * 4.1209 + 51.813)
       + 0.0276;
}
/** Two octaves: enough for broad shapes (cloud warping, far ridges, fields of colour). The
 * constant stands in for the dropped octaves' average, so it centres where fbm does. */
float fbm2(vec2 p) { return 0.5 * vnoise(p) + 0.24 * vnoise(p * 2.03 + 17.1) + 0.085; }
/** A painted tile at uv (one repeat a unit), as the change it makes: about -0.4..0.4, and 0
 * far off, where the tile has settled into its mid-grey. */
float tileOf(int layer, vec2 uv) { return texture(uSurfaces, vec3(uv, float(layer))).r - 0.5; }
float linDepth(float z) {
  if (uReversedDepth > 0.5) return uNear * uFar / (uNear + z * (uFar - uNear));
  float zn = z * 2.0 - 1.0;
  return 2.0 * uNear * uFar / (uFar + uNear - zn * (uFar - uNear));
}
// palette lookups index the uniform arrays directly (WebGL 2 allows it): one read, not a scan
int indexOf(float code) { return clamp(int(floor(code + 0.0005)), 0, ${MAX_COLORS} - 1); }
/** A roof tile's view normal (xy) and its tone and light, as ink-material.ts packTile wrote them. */
vec2 unpackTile(vec2 ba, out vec2 tile) {
  vec2 power = floor(log2(ba) + 0.0001);
  tile = vec2(power.x - 4.0, power.y) / 11.0;
  return (ba / vec2(1 << int(power.x), 1 << int(power.y)) - 1.0) * (1024.0 / 511.0) - 1.0;
}
vec3 paletteColor(float code) { return uColors[indexOf(code)]; }
/** target, taking most of c's lightness, so dark woods stay darker than sunny meadows. */
vec3 atLightness(vec3 target, vec3 c) {
  float l = dot(c, vec3(0.3, 0.59, 0.11)) / max(dot(target, vec3(0.3, 0.59, 0.11)), 0.01);
  return target * mix(1.0, l, 0.7);
}
float evergreen() { return max(uCoastClimate.z, 0.8 * uDryClimate); }
/** Only the two seasons bracketing the local date contribute to this pixel. */
vec3 seasonColour(vec3 c, float kind, int k, float pick) {
  vec4 key = kind < 1.5 ? uMeadow[k] : uLeaf[k];
  vec3 rgb = key.rgb;
  if (kind > 1.5) rgb = mix(rgb, uLeafAlt[k].rgb, step(1.0 - uLeafAlt[k].a, pick));
  return mix(c, atLightness(rgb, c), key.a);
}
/** A plant colour at this time of year (content/seasons.ts). Each place runs a little ahead of
 * or behind the calendar, so woods turn patch by patch; some take the season's other colour. */
vec3 seasonal(vec3 c, float kind, vec2 xz) {
  if (kind < 0.5) return c;
  float p = fract(uYear - 0.125 + (vnoise(xz * 0.03) - 0.5) * 2.0 * uStagger) * 4.0;
  int a = int(floor(p));
  int b = a == 3 ? 0 : a + 1;
  float t = smoothstep(0.0, 1.0, fract(p));
  float pick = kind > 1.5 ? vnoise(xz * 0.17 + 31.0) : 0.0;
  vec3 year = mix(seasonColour(c, kind, a, pick), seasonColour(c, kind, b, pick), t);
  // Tropical coasts and desert water keep summer's green (calendar.ts evergreenness).
  return mix(year, seasonColour(c, kind, 1, pick), evergreen());
}
/** A single bilinear read of the seamless, precomputed wet brush marks. */
float dabs(vec2 p) {
  return textureLod(uNoise, p / ${DAB_COUNT}.0, 0.0).g - 0.5;
}
float domainOf(float code) { return clamp(fract(code + 0.0005) / 0.9, 0.0, 1.0); }
// Xuanmo territory is a living landscape. Keep the original lighting and
// material grain, shifting shadow, midtone and skylight independently.
float pageHatch = 1.0;
float pageGrain = 0.0;
float pageWeight = 1.0;
const vec3 PEN = vec3(0.065, 0.085, 0.19);

vec3 domainWash(vec3 c) {
  float l = dot(c, vec3(0.30, 0.59, 0.11));
  float light = clamp(l, 0.0, 1.0);
  vec3 violet = mix(vec3(0.055, 0.052, 0.14), vec3(0.34, 0.365, 0.62), light);
  vec3 mist = mix(violet, vec3(0.66, 0.89, 0.96), light * light);
  vec3 cool = mix(mist, c * vec3(0.78, 0.97, 1.12), 0.26);
  float hatch = (0.5 - pageHatch) * pageWeight * (1.0 - light);
  return cool * (1.0 + 0.12 * pageGrain - 0.14 * hatch)
    + max(0.0, l - 1.0) * vec3(0.28, 0.64, 0.71);
}

${skyGLSL}

${wakeGLSL}

bool paintedProp(vec4 s) { return s.r <= -1.5; }
bool texturedFigure(vec4 s) { return s.b <= -16.0; }

vec3 authoredAlbedo(vec4 s) {
  if (paintedProp(s)) return vec3(mod(s.ga, 128.0), mod(s.b, 64.0)) / vec3(127.0, 127.0, 63.0);
  float red = s.g < 0.0 ? -1.0 - s.g : s.g;
  return vec3(mod(vec2(red, s.a), 256.0), floor((-16.0 - s.b) * 0.25)) / 255.0;
}

// Return ordinary shade, pigment and normal for lighting, outlines and reflections.
vec4 unpackSurface(vec4 s) {
  if (paintedProp(s)) {
    return vec4(-2.0 - s.r, floor(s.b / 64.0) + 0.9, floor(s.ga / 128.0) / 7.5 - 1.0);
  }
  if (!texturedFigure(s)) return s;
  bool skin = s.g < 0.0;
  float red = skin ? -1.0 - s.g : s.g;
  float packedBlue = -16.0 - s.b;
  vec2 low = mod(vec2(floor(packedBlue * 0.5), packedBlue), 2.0);
  vec2 n = (2.0 * floor(vec2(red, s.a) / 256.0) + low) / 7.5 - 1.0;
  return vec4(s.r, skin ? ${color('skinLight')}.9 : ${color('charcoal')}.9, n.x + 4.0, n.y);
}

${mirrorGLSL}

${rainRingsGLSL}

float localShore(vec2 surface, float fallback) {
  vec2 grid = (surface - uCoastCentre) / ${COAST_STEP.toFixed(1)} + ${((COAST_SAMPLES-1)/2).toFixed(1)};
  vec2 cell = clamp(grid, 0.0, ${(COAST_SAMPLES - 1.001).toFixed(3)});
  ivec2 index = ivec2(cell);
  int i = index.y * ${COAST_SAMPLES} + index.x;
  vec2 f = fract(cell);
  float shore = mix(mix(uLocalShore[i], uLocalShore[i+1], f.x),
                    mix(uLocalShore[i+${COAST_SAMPLES}], uLocalShore[i+${COAST_SAMPLES+1}], f.x), f.y);
  // Fade by distance from the viewer, independent of the survey's snap.
  if (uSurfGrid.z > 0.0) {
    float range = length(surface - uInvView[3].xz) / uSurfGrid.w;
    if (range < 1.0) {
      vec2 uv = (surface - uSurfGrid.xy) * uSurfGrid.z + 0.5;
      shore = mix(texture2D(uSurfShore, uv).r, shore, smoothstep(0.68, 1.0, range));
    }
  }
  float edge = max(abs(grid.x - 4.0), abs(grid.y - 4.0));
  return mix(shore, fallback, smoothstep(3.5, 4.0, edge));
}

vec3 deepSeaBase(vec3 rd, float altitude, vec3 haze) {
  float horizon = -sqrt(4.0 * max(0.0, altitude) * uPlanetBend);
  vec3 sea = uHorizon * mix(vec3(0.28, 0.54, 0.68), vec3(0.62, 0.80, 0.88),
                            smoothstep(horizon - 0.14, horizon, rd.y));
  return mix(sea, haze, uFog * 0.8);
}

${oceanGLSL}

// Integrate only the first few metres of dusty air between the eye and
// opaque surfaces. The orthographic light projection is affine, including
// camera-relative translation. One comparison per slice, no extra target.
float shaftLight(vec3 viewPosition, float reach, float jitter) {
  vec3 start = uViewShadowMatrix[3].xyz;
  // The map is centred within 2.4 m of the camera and has 56 m
  // half-extent. All five samples lie well inside its unfeathered area.
  vec3 stepRay = mat3(uViewShadowMatrix) * viewPosition * (reach / 5.0);
  vec3 at = start + stepRay * (0.35 + 0.30 * jitter);
  float light = 0.0;
  for (int i = 0; i < 5; i++) {
    float z = at.z - 0.00035;
    float sun = texture(uShaftMap, vec3(at.xy, uReversedDepth > 0.5 ? 1.0 - z : z));
    light += sun;
    at += stepRay;
  }
  return light / 5.0;
}

void main() {
  vec2 px = 1.0 / uRes;
  vec4 s = textureLod(tScene, vUv, 0.0);
  // Self-lit marks take priority over depth and are written by the surface draw alone.
  if (s.r >= 3.0) {
#if defined(PAINT_SKY) || defined(PAINT_WATER)
    discard;
#else
    vec3 pigment = mix(paletteColor(s.g), vec3(1.0), 0.16);
    gl_FragColor = vec4(pigment * (1.02 + 0.20 * (s.r - 3.0)), 0.90);
    return;
#endif
  }
  float raw = textureLod(tDepth, vUv, 0.0).x;
  // (what the G-buffer held, before it is read apart below: the pen's outlines compare it)
  vec4 original = s;
  float d = linDepth(raw);
  bool sky = uReversedDepth > 0.5 ? raw <= 0.0 : raw >= 1.0;
#ifdef PAINT_SKY
  if (!sky) discard;
#else
  if (sky) discard;
#endif
  vec2 pp = gl_FragCoord.xy;
  // the view ray through this pixel, then out along it to the linear depth: unprojecting the
  // stored depth instead would round far off, and the brushwork keyed to world positions
  // would swim on distant houses
  vec4 cn = uInvProj * vec4(vUv * 2.0 - 1.0, -1.0, 1.0);
  vec3 ray = cn.xyz / cn.w;
  vec3 vpos = sky ? ray : ray * (d / -ray.z);
  vec3 worldRay = mat3(uInvView) * vpos;
  vec3 rd = normalize(worldRay);
  float viewDistance = length(vpos);
  float skySat = uSkyDomain;
  float altitude = uInvView[3].y - (${WATER_LEVEL});
  float cruise = uPlanetBend > 0.0 ? smoothstep(550.0, 1800.0, altitude) : 0.0;
  vec3 horizonLight = horizonOf(rd);
  vec3 aerial = horizonLight;
  float seaDistance = 0.0;
  float seaVisibility = 0.0;
  vec3 contactRing = vec3(0.0);
  float distantShore = 2000.0;
  float seaward = 0.0;
  if (uOpenSea > 0.0 && rd.y < 0.22) {
    float angle = fract(atan(rd.z, rd.x) / 6.2831853 + 1.0) * ${SEA_DIRECTIONS.toFixed(1)};
    int slot = int(angle);
    seaward = mix(uSeaHorizon[slot], uSeaHorizon[(slot + 1) % ${SEA_DIRECTIONS}], fract(angle))
            * smoothstep(0.0, 0.12, uOpenSea);
    distantShore = mix(2000.0, -2000.0, seaward);
  }
  if (uPlanetBend > 0.0 && altitude > 0.0 && rd.y < 0.0) {
    float disc = rd.y * rd.y - 4.0 * uPlanetBend * dot(rd.xz, rd.xz) * altitude;
    if (disc > 0.0) seaDistance = 2.0 * altitude / (-rd.y + sqrt(disc));
  }
  if (cruise > 0.0 && seaDistance > 0.0 && uCruiseGrid.z > 0.0) {
    vec2 offset = rd.xz * seaDistance;
    vec2 uv = 0.5 + (uInvView[3].xz - uCruiseGrid.xy + offset) / uCruiseGrid.z;
    vec2 survey = texture2D(uCruiseCoast, uv).rg;
    float shore = survey.r;
    distantShore = mix(distantShore, (shore - 0.5) * 16384.0, cruise);
    vec3 sea = mix(vec3(0.16,0.39,0.48), vec3(0.37,0.60,0.59), shore);
    vec3 land = mix(vec3(0.27,0.46,0.21), vec3(0.60,0.57,0.38), smoothstep(0.25,0.76,survey.g));
    land = mix(land, mix(vec3(0.70,0.52,0.32), vec3(0.48,0.33,0.23), smoothstep(0.30,0.85,survey.g)), uDryClimate);
    land = mix(land, vec3(0.83,0.86,0.81), uFreshSnow);
    float dry = smoothstep(0.47,0.53,shore) * smoothstep(0.23,0.26,survey.g);
    vec3 surface = mix(sea, land, dry) * mix(uShade,uSunColor,0.65);
    float reach = 1.0 - smoothstep(14000.0, 42000.0, length(offset));
    // In high flight, keep distant continents as a soft misty silhouette instead of muddy blocks.
    aerial = mix(aerial, surface, reach * mix(0.68, 0.36, uFlightMist) * (1.0 - 0.7 * uFog));
  }
  vec3 col;
  float paintAlpha = 1.0;
  // Planet terrain already supplies its own ridges. The painted backdrop is
  // for flat legacy worlds whose terrain has no planetary horizon.
  float outer = smoothstep(${TUNING.world.landscape.hazeStart.toFixed(1)}, ${TUNING.world.landscape.hazeEnd.toFixed(1)}, viewDistance);
  vec4 ranges = vec4(0.0);
  if (uPlanetBend <= 0.0 && (sky || outer > 0.0)) {
    ranges = farRanges(rd, horizonLight);
    ranges.w *= (1.0 - uNight * 0.5) * (1.0 - seaward);
  }
#ifdef PAINT_SKY
  {
    // The sky is already soft gradients and painted clouds: skip the heavy Kuwahara filter in brush-pass.
    paintAlpha = 0.90;
    // Keep the sky lighter than the layered ink washes on the ground.
    if (skySat < 1.0) {
      vec2 skyAt = rd.xz / (abs(rd.y) + 0.4) * 1.3;
      pageHatch = tileOf(${surfaceLayer('hatching')}, skyAt) + 0.5;
      pageGrain = tileOf(${surfaceLayer('paper')}, skyAt * 1.7);
      pageWeight = 0.8;
    }
    vec3 painted = ranges.w >= 1.0 ? ranges.rgb : skyPaint(rd, horizonLight);
    painted = mix(painted, ranges.rgb, ranges.w);
    if (seaward > 0.0) {
      float altitude = max(0.0, uInvView[3].y - (${WATER_LEVEL}));
      float horizon = -sqrt(4.0 * altitude * uPlanetBend);
      float ocean = 1.0 - smoothstep(horizon - 0.001, horizon + 0.001, rd.y);
      painted = mix(painted, deepSeaBase(rd, altitude, horizonLight), ocean * seaward);
    }
    if (rd.y < 0.0) painted = mix(painted, aerial, cruise * smoothstep(0.0,0.12,-rd.y));
    if (uRainbow > 0.0) painted = withRainbow(painted, rainbowOf(rd) * vec4(1.0, 1.0, 1.0, uRainbow));
    col = painted;
    if (skySat < 1.0) {
      // Wind-drawn jade streamers. View directions keep them on the horizon
      // when walking or turning, with only a slow drift along the arc.
      float arc = rd.y - 0.28 - 0.12 * sin(4.0 * rd.x + 2.3 * rd.z + uTime * 0.038);
      float veil = (1.0 - smoothstep(0.0, 0.24, abs(arc))) * smoothstep(0.0, 0.22, rd.y);
      // The clear sky is a pale wash; under ink it closes in, with only the clouds left light.
      float paleness = smoothstep(0.62, 0.84, dot(painted, vec3(0.30, 0.59, 0.11)));
      vec3 gloom = painted * mix(1.0, mix(0.76, 1.0, paleness), 1.0 - uNight);
      vec3 skyInk = domainWash(gloom) + vec3(0.014, 0.12, 0.106) * veil * (1.0 - uOvercast);
      col = mix(skyInk, painted, skySat);
    }
    seaVisibility = max(seaward, cruise);
  }
#else
  {
    vec3 lpos = (uInvViewLocal * vec4(vpos, 1.0)).xyz;
    vec2 radial = worldRay.xz;
    lpos.y += dot(radial, radial) * uPlanetBend;
    vec3 wpos = lpos + vec3(uOrigin.x, 0.0, uOrigin.y);
    // Painted patterns are anchored to the world, not to the render origin: the origin jumps
    // 512 m at a time, and these frequencies do not repeat over 512 m. Offset by the origin
    // within 4096 m (as sand and snow do), so they only shift where a 4096 m line is crossed.
    vec3 ppos = lpos + vec3(mod(uOrigin, 4096.0).x, 0.0, mod(uOrigin, 4096.0).y);
    // the swimmer's own arms under the surface waver as the water moves over them: read the
    // frame a little to one side, where that is still the arm (not the lake behind it)
    if (uWildWater && d < ${OWN_ARMS.toFixed(1)} && wpos.y < ${WATER_LEVEL}) {
      vec2 wob = vec2(sin(vUv.y * 90.0 + uTime * 3.1), cos(vUv.x * 70.0 + uTime * 2.3)) * 0.0035;
      wob *= smoothstep(0.0, 0.04, ${WATER_LEVEL} - wpos.y);
      if (linDepth(textureLod(tDepth, vUv + wob, 0.0).x) < ${OWN_ARMS.toFixed(1)}) s = textureLod(tScene, vUv + wob, 0.0);
    }
    // Refract only neighbouring samples of the submerged character.
    // Never pull the sky, sand or a distant actor through its silhouette.
    if (uWildWater && uOpenSea > 0.0 && d < 26.0 && d >= ${OWN_ARMS.toFixed(1)} &&
        wpos.y < ${WATER_LEVEL} && texturedFigure(s) && localShore(wpos.xz, distantShore) < 0.0) {
      float depth = ${WATER_LEVEL} - wpos.y;
      vec2 tremor = vec2(sin(lpos.y * 26.0 + uTime * 3.3), 0.36 * cos(lpos.y * 19.0 - uTime * 2.5));
      vec2 uv = vUv + px * tremor * (3.2 * smoothstep(0.015, 0.33, depth));
      vec4 shifted = textureLod(tScene, uv, 0.0);
      if (texturedFigure(shifted) && abs(linDepth(textureLod(tDepth, uv, 0.0).x) - d) < 0.24) s = shifted;
    }
    // a window pane carries where on the pane this is instead of its normal (ink-material.ts):
    // its normal is found from the lie of the surface
    bool authored = texturedFigure(s);
    bool propPaint = paintedProp(s);
    vec3 albedo = vec3(0.0);
    if (authored || propPaint) {
      albedo = authoredAlbedo(s);
      s = unpackSurface(s);
    }
    // Fixed-colour ginkgo, maples and blossom trees use the same pigments as
    // painted walls. The foliage marker preserves their leaf brush and lighting.
    // Remap both leaf extremes to the ordinary spray band before
    // decoding the view normal. Never interpret an actor as foliage.
    bool backLeaf = abs(s.b) <= 1.0 && s.a < -26.0;
    if (backLeaf) s.a += 24.0;
    float leafExposure = 0.0;
    if (abs(s.b) <= 1.0 && s.a < -14.0) {
      leafExposure = s.a < -18.0 ? 1.0 : -1.0;
      s.a += leafExposure > 0.0 ? 12.0 : 8.0;
    }
    bool liveBark = abs(s.b) <= 1.0 && s.a < -10.0;
    if (liveBark) s.a += 12.0;
    bool foliage = abs(s.b) <= 1.0 && s.a < -2.5;
    bool paintedSpray = foliage && s.a < -6.0;
    if (foliage) s.a += paintedSpray ? 8.0 : 4.0;
    // Preserve the mip-filtered veins and transparent gaps through BrushPass.
    if (liveBark) paintAlpha = 0.90;
    if (paintedSpray) paintAlpha = 0.78;
    bool tilled = abs(s.b) <= 1.0 && s.a > 2.5;
    if (tilled) s.a -= 4.0;
    // Roof tiles carry their tone and light beside the normal.
    bool tiled = s.b > 15.0;
    vec2 tileMark = vec2(0.0);
    if (tiled) s.ba = unpackTile(s.ba, tileMark);
    bool pane = s.b > 7.0;
    bool boat = s.b < -6.0;
    vec2 boatAt = vec2(0.0);
    if (boat) boatAt = vec2(tan(s.b + 8.0), s.a);
    vec2 paneAt = vec2(s.b - 8.0, fract(s.a));
    float room = floor(s.a);
    if (pane || boat) {
      vec3 flat_ = normalize(cross(dFdx(vpos), dFdy(vpos)));
      s.ba = (flat_.z < 0.0 ? -flat_ : flat_).xy;
    }
    // people in cloth carry their normal's x lifted out of range (ink-material.ts CLOTH)
    bool figure = s.b >= 3.0;
    if (figure) {
      s.b -= 4.0;
      // Leave authored atlas details out of the directional brush filter.
      paintAlpha = authored ? 0.90 : 1.0;
    }
    bool fish = s.b < -1.5;
    vec3 fishPaint = vec3(-2.0 - s.b, s.g, s.a);
    if (fish) {
      s.g = ${color('teal')}.9;
      paintAlpha = 0.90;
    }
    vec3 nView = vec3(s.ba, sqrt(max(0.0, 1.0 - dot(s.ba, s.ba))));
    if (backLeaf) nView.z = -nView.z;
    bool grassBlade = s.b > 1.5;
    vec3 wn = (grassBlade || fish) ? vec3(0.0, 1.0, 0.0) : normalize(mat3(uInvView) * nView);
    if (grassBlade) paintAlpha = 0.75 * s.a;
    bool ground = s.g < 0.0;
    bool lantern = s.g >= ${LANTERN_BASE}.0;
    if (lantern) s.g = floor(s.g) - ${LANTERN_BASE}.0 + 0.9;
    bool petal = s.g >= ${MAX_COLORS}.0;
    // A domain index lies exactly on an integer. Interpolation followed by
    // half-float storage can round it down one ULP, into the previous pigment.
    // Ordinary saturation occupies only the lower 0.90 of each palette slot.
    if (!ground && !petal && fract(s.g) > 0.96) s.g = ceil(s.g);
    bool meadowPetal = s.g >= ${2 * MAX_COLORS}.0;
    float petalWash = fract(s.g);
    if (petal) s.g = floor(s.g) - (meadowPetal ? ${2 * MAX_COLORS}.0 : ${MAX_COLORS}.0) + 0.9;
    float meadow = clamp(-1.0 - s.g, 0.0, 1.0);
    float sat = (ground || meadowPetal || propPaint) ? domainInfluence(wpos) * uDomainMix : domainOf(s.g);
    if (ground) s.g = float(uGrass);
    int pigment = indexOf(s.g);
    // Classify only after refraction and packed pigment decoding. Raised pools have
    // their own water pigment, and a wave can wash over dry terrain above sea level.
    const float swashHeight = 0.58;
    float meanDepth = ${WATER_LEVEL} - wpos.y;
    bool waterPixel = pigment == uWater || (uWildWater && meanDepth > -swashHeight);
#ifdef PAINT_WATER
    if (!waterPixel) discard;
#else
    if (waterPixel) discard;
#endif
    float seasonKind = uSeasonKind[pigment];
    float tex = (fish || authored) ? 0.0 : uTexture[pigment];
    vec3 base = authored ? albedo : seasonal(propPaint ? albedo : uColors[pigment], seasonKind, ppos.xz);
    bool skinPigment = pigment == ${color('skinLight')} || pigment == ${color('skinWarm')} || pigment == ${color('skinDeep')};
    if (figure && skinPigment) tex = 0.0;
    if (!authored && figure && !skinPigment) {
      // Clothes use sun-faded pigments and warm paper whites. Palette/save data
      // remains unchanged; the environment keeps its existing painted colours.
      float luminance = dot(base, vec3(0.3, 0.59, 0.11));
      base = mix(base, vec3(luminance) * vec3(1.04, 1.01, 0.94), 0.16);
      base = mix(base, vec3(0.90, 0.83, 0.69), 0.055);
      tex *= 0.55;
    }
    // At first-person distance the skin needs a broad warm shading ramp; the
    // world's cel-shadow threshold otherwise turns small joints into purple blocks.
    bool nearSkin = figure && d < 0.85 && skinPigment;
    bool cedar = pigment == uCedar;
    bool crown = foliage || cedar || seasonKind > 1.5;
    if (foliage) tex = max(tex, 0.72);
    if (petal) paintAlpha = 0.90;

    // brush texture, anchored to the world (held tools ride with the camera: keep them clean)
    vec3 an = abs(wn);
    vec2 bp = an.y > max(an.x, an.z) ? ppos.xz : (an.x > an.z ? ppos.zy : ppos.xy);
    // The land is a height field, so one plan projection covers it without the seam that
    // switching to a side projection leaves along every 45-degree contour; on the steepest
    // ground the marks stretch downhill, like a brush dragged down a slope.
    if (ground) bp = ppos.xz;
    // A continuous oblique projection keeps brush marks intact across rounded boughs.
    if (crown) bp = vec2(ppos.x + 0.51 * ppos.z, ppos.y - 0.63 * ppos.z);
    if (boat) bp = boatAt;
    float near = (ground || grassBlade || crown) ? 1.0 : smoothstep(1.5, 3.0, d);
    float big = fbm2(bp * 0.18);
    // Blend out the subpixel noise octave in the distant forest.
    vec2 grainAt = bp * 1.3 + 7.0;
    float leaf = fbm2(grainAt);
    if (d < 34.0) leaf += 0.1152 * (vnoise(grainAt * 4.1209 + 51.813) - 0.5) * (1.0 - smoothstep(18.0, 34.0, d));
    float stroke = vnoise(vec2(bp.x * 2.5, bp.y * 0.6));
    // The painted tiles. Every surface takes the dry brush; built things also wear the tile of
    // what they are made of, laid along the surface: roofs in rows up the slope, walls and
    // doors upright, paving and decks flat. Both are read here, once for every pixel and
    // outside any branch, so the GPU can tell how far apart its samples lie.
    bool built = !figure && !petal && !ground && !grassBlade && !fish && !crown;
    float across = an.x > an.z ? ppos.z : ppos.x;
    bool roof = built && !tiled && (pigment == ${color('clayTile')} || pigment == ${color('slateTile')}) && wn.y > 0.15;
    bool wall = built && !tiled && (pigment < ${ACCENT_COUNT} || pigment == ${color('limewash')}) && an.y < 0.6;
    bool paving = built && pigment == ${color('stone')} && wn.y > 0.8;
    bool deck = !tilled && !tiled && built && (pigment == ${color('bark')} || pigment == ${color('brown')}) && (boat || wn.y > 0.75);
    bool joinery = !tilled && !tiled && built && pigment == ${color('brown')} && an.y < 0.7;
    // dressed stone: plinths, steps, chimneys
    bool masonry = built && pigment == ${color('stone')} && !paving;
    bool boulder = built && pigment == ${color('rock')};
    int tile = 0;
    vec2 tileAt = vec2(0.0);
    float tileOn = 1.0;
    if (roof) {
      tile = pigment == ${color('clayTile')} ? ${surfaceLayer('roof_clay')} : ${surfaceLayer('roof_slate')};
      // rows climb the slope (a flat roof is laid like a floor)
      tileAt = wn.y > 0.93 ? ppos.xz / 3.0 : vec2(across, -lpos.y / max(sqrt(1.0 - wn.y * wn.y), 0.35)) / 3.0;
    } else if (wall) { tile = ${surfaceLayer('plaster')}; tileAt = vec2(across, -lpos.y) / 3.2; }
    else if (paving) { tile = ${surfaceLayer('paving')}; tileAt = ppos.xz / 3.4; }
    // (bridges run east and west, so their planks lie along z)
    else if (deck) { tile = ${surfaceLayer('timber')}; tileAt = ppos.xz / 2.4; }
    else if (joinery) { tile = ${surfaceLayer('timber')}; tileAt = vec2(across, -lpos.y) / 2.4; }
    else if (boulder) { tile = ${surfaceLayer('stone')}; tileAt = bp / 2.8; }
    else if (masonry) { tile = ${surfaceLayer('stone')}; tileAt = vec2(across, -lpos.y) / 2.6; }
    else if (tilled) { tile = ${surfaceLayer('tilled')}; tileAt = ppos.xz / 3.7; }
    else tileOn = 0.0;
    if (boat) tileAt = boatAt / 2.4;
    float laid = tileOf(tile, tileAt) * tileOn;
    if (tilled) base *= 1.0 + laid * 1.6;
    // Open ground drifts the dry-brush tiles a little over a few tens of metres, so a flat
    // meadow seen from the air does not show the tile's grid.
    vec2 drift = ground ? vec2(vnoise(bp * 0.023), vnoise(bp * 0.023 + 19.7)) - 0.5 : vec2(0.0);
    float brush = fish ? 0.0 : tileOf(${surfaceLayer('drybrush')}, bp / 2.7 + drift * 0.9);
    // The paper grain also runs through the reflection of a bank.
    if (skySat < 1.0 || sat < 1.0 || waterPixel) {
      pageHatch = tileOf(${surfaceLayer('hatching')}, bp / 2.4) + 0.5;
      pageGrain = tileOf(${surfaceLayer('paper')}, bp / 1.9);
      pageWeight = mix(1.0, 0.45, smoothstep(35.0, 150.0, d));
    }

    // A house's roof: every tile fired a little differently. Most keep the roof's own colour,
    // some lean plum or violet and a few are pale and sunburnt, as in the loading picture.
    if (tiled) {
      vec3 body = base, turn = mix(base, vec3(0.50, 0.36, 0.52), 0.5), pale = mix(base, vec3(0.88, 0.62, 0.46), 0.6);
      if (pigment == ${color('slateTile')}) { body = vec3(0.41,0.36,0.59); turn = vec3(0.57,0.41,0.57); pale = vec3(0.84,0.58,0.47); }
      else if (pigment == ${color('blue')}) { body = vec3(0.40,0.41,0.64); turn = vec3(0.53,0.43,0.65); pale = vec3(0.80,0.60,0.58); }
      else if (pigment == ${color('teal')}) { body = vec3(0.36,0.53,0.55); turn = vec3(0.47,0.47,0.59); pale = vec3(0.80,0.69,0.52); }
      else if (pigment == ${color('clayTile')}) { body = vec3(0.69,0.43,0.34); turn = vec3(0.57,0.38,0.43); pale = vec3(0.88,0.65,0.46); }
      else if (pigment == ${color('pink')}) { body = vec3(0.78,0.52,0.48); turn = vec3(0.66,0.45,0.55); pale = vec3(0.92,0.72,0.56); }
      else if (pigment == ${color('charcoal')}) { body = vec3(0.39,0.36,0.46); turn = vec3(0.48,0.39,0.48); pale = vec3(0.71,0.55,0.47); }
      float tone = clamp(tileMark.x, 0.0, 1.0);
      float drift = tone + 0.34 * (big - 0.5);
      base = body * mix(0.86, 1.1, fract(tone * 7.3));
      base = mix(base, turn, smoothstep(0.32, 0.70, drift) * 0.85);
      base = mix(base, pale, smoothstep(0.83, 0.93, drift) * 0.72);
      // Where the tiles have run together, show what they average to.
      base = mix(base, mix(mix(body, turn, 0.34), pale, 0.1), smoothstep(45.0, 130.0, d));
      base *= 1.0 + (tileMark.y - 0.5) * 1.05 + brush * 0.5 * near;
      // a little moss where the courses lap
      float moss = smoothstep(0.60, 0.76, fbm2(lpos.xz * 0.4 + 7.0)) * smoothstep(0.5, 0.2, tileMark.y);
      base = mix(base, base * vec3(0.78, 0.98, 0.6) + vec3(0.02, 0.05, 0.0), moss * 0.6);
    }
    // Overlapping rows of hand-laid tiles, each its own tone, dark where one laps the next.
    // Far off the rows settle into a single wash, with no shimmer.
    if (roof) {
      float joint = smoothstep(-0.1, -0.28, laid);
      base *= 1.0 + laid * 1.5;
      // patches of faded and darker tiles that still read from across the street
      float patchy = fbm2(ppos.xz * 0.6 + across * 0.3);
      base *= 0.86 + 0.28 * patchy;
      base = mix(base, vec3(dot(base, vec3(0.3, 0.59, 0.11))) * vec3(1.05, 1.0, 0.93), 0.22);
      // old roofs carry moss in patches, thickest where the tiles lap
      float moss = smoothstep(0.55, 0.72, fbm2(ppos.xz * 0.4 + 7.0) + laid * 0.6);
      base = mix(base, base * vec3(0.66, 0.92, 0.46) + vec3(0.03, 0.06, 0.0), moss * (0.5 + 0.35 * joint));
    }
    // A coloured wall is a wash over plaster, not a flat block: long strokes run down it,
    // the plaster shows through where the wash is thin, and the colour is a little softer.
    // Far off it settles into one colour again.
    if (wall) {
      float streak = vnoise(vec2(across * 4.5, wpos.y * 0.6)) * 0.6 + vnoise(vec2(across * 11.0, wpos.y * 1.4)) * 0.4;
      float wallNear = near * (1.0 - smoothstep(45.0, 130.0, d));
      float thin = smoothstep(0.5, 0.78, big + (leaf - 0.5) * 0.4 + (streak - 0.5) * 0.25);
      base = mix(base, paletteColor(${color('limewash')}.0), 0.3 * thin * wallNear);
      base *= 1.0 + (streak - 0.5) * 0.28 * wallNear;
      // the plaster under it, laid on in overlapping patches
      base *= 1.0 + laid * 0.55 * near;
      // rain has run down it in long darker streaks from sills and eaves, fading as they go
      float column = smoothstep(0.6, 0.85, vnoise(vec2(across * 3.1, 7.3)));
      float run = vnoise(vec2(across * 3.1, wpos.y * 0.45 + 3.0));
      base *= 1.0 - 0.13 * column * smoothstep(0.35, 0.7, run) * wallNear;
      // a painter's mix, not a tube colour: greyer and warmer than the pigment, with some of
      // the plaster's own colour in it, so a street of painted houses sits together
      bool pale = pigment == ${color('cream')} || pigment == ${color('limewash')} || pigment == ${color('yellow')};
      if (pale) {
        // Sunned plaster: an ochre wash worked in dabs, rosier here and there, lighter high up.
        float dabs = clamp(0.5 + laid * 1.9, 0.0, 1.0);
        float rose = smoothstep(0.52, 0.78, fbm2(vec2(across, wpos.y * 1.3) * 0.55 + 21.0));
        vec3 wash = mix(vec3(1.0, 0.83, 0.59), vec3(1.0, 0.75, 0.62), rose);
        base = mix(base, wash, (0.2 + 0.42 * dabs) * (pigment == ${color('yellow')} ? 0.7 : 1.0));
      } else {
        base = mix(vec3(dot(base, vec3(0.3, 0.59, 0.11))) * vec3(1.04, 1.0, 0.92), base, 0.64);
        base = mix(base, paletteColor(${color('limewash')}.0), pigment == ${color('green')} || pigment == ${color('purple')} ? 0.5 : pigment == ${color('sky')} ? 0.34 : 0.12);
      }
    }
    // Bark in long broken strokes up the trunk, cooler and a little mossy in the furrows
    if (!boat && !figure && pigment == ${color('bark')} && an.y < 0.7) {
      // Bend the inner line around the broad stroke. Let it merge back into
      // the wash before the fine ridges become subpixel.
      float ridge = vnoise(vec2(across * 8.0, lpos.y * 1.08));
      float grain = 1.0 - smoothstep(6.0, 24.0, d);
      float split = ridge;
      if (grain > 0.0 && !uCheapPaint)
        split = vnoise(vec2(across * 26.0 + ridge * 1.9, lpos.y * 2.4));
      float furrow = mix(ridge, split, 0.42 * grain);
      float crack = 1.0 - smoothstep(0.22, 0.39, furrow);
      float lip = smoothstep(0.56, 0.76, furrow);
      if (liveBark) {
        // Retain some grain in the diffuse colour under deep canopy shade.
        float fissure = 1.0 - smoothstep(0.19, 0.37, split);
        float rim = smoothstep(0.58, 0.84, split);
        base *= 1.0 + grain * (0.095 + 0.19 * rim - 0.22 * fissure + 0.18 * (s.r - 0.5));
      }
      base *= 1.0 + ((ridge - 0.5) * 0.34 * near + grain * (lip * 0.21 - crack * 0.32)) * (liveBark ? 0.61 : 1.0);
      float lichen = smoothstep(0.56, 0.74, big + 0.32 * (split - ridge));
      base = mix(base, base * vec3(0.72, 1.13, 0.84), lichen * grain * (0.74 - 0.38 * lip));
    }
    // Paved streets and squares: hand-laid stones in staggered rows, each its own tone, worn
    // smoother in places.
    if (paving) {
      float worn = mix(0.55, 1.0, smoothstep(0.42, 0.72, big + (leaf - 0.5) * 0.7));
      float joint = smoothstep(-0.1, -0.28, laid) * worn;
      base *= 1.0 + laid * 1.5 * worn;
      // and grimy where many feet and cartwheels go, mossy in the joints at the edges
      base = mix(base, base * vec3(0.84, 0.82, 0.76), smoothstep(0.45, 0.7, big) * 0.4);
      base = mix(base, base * vec3(0.78, 0.92, 0.66), joint * smoothstep(0.55, 0.75, leaf) * 0.6);
    }
    // Trodden earth (footpaths, yards): gritty, with small stones pressed into it, darker in
    // damp patches; the stones go into the grit where they would be under a pixel.
    vec3 dryEarth = mix(vec3(0.96,0.77,0.61), vec3(1.04,0.91,0.77), big);
    if (!figure && !petal && !ground && pigment == ${color('sand')} && wn.y > 0.75) {
      base *= mix(vec3(1.0), dryEarth, uDryClimate * smoothstep(0.25, 2.0, wpos.y - (${WATER_LEVEL})));
      vec2 q = ppos.xz * 3.4;
      vec2 cell = floor(q);
      vec2 at = fract(q) - 0.5 - (hash22(cell) - 0.5) * 0.45;
      float size = 0.13 + 0.17 * hash21(cell + 9.1);
      float stone = step(0.72, hash21(cell + 3.3)) * (1.0 - smoothstep(size * 0.45, size, length(at)));
      vec2 footprint = fwidth(q);
      stone *= 1.0 - smoothstep(0.2, 0.5, max(footprint.x, footprint.y));
      // each stone its own pale grey-brown, lit on the sun's side and shaded on the other
      vec3 pebble = mix(paletteColor(${color('rock')}.0), base, 0.55) * mix(0.9, 1.12, hash21(cell + 5.5));
      pebble *= 1.0 - 0.18 * dot(normalize(at + 1e-4), normalize(uSun.xz + 1e-4));
      base = mix(base, pebble, stone * 0.7);
      float grit = vnoise(ppos.xz * 11.0) * 0.6 + vnoise(ppos.xz * 27.0) * 0.4;
      base *= 1.0 + ((grit - 0.5) * 0.16 * (1.0 - smoothstep(4.0, 25.0, d)) + (big - 0.5) * 0.22) * near;
      base = mix(base, base * vec3(0.8, 0.76, 0.7), smoothstep(0.58, 0.75, big + (leaf - 0.5) * 0.5) * 0.45);
    }
    // Wood (decks and boards laid flat, doors and posts upright): grain along the plank, each
    // plank its own tone, the odd knot; grey where the weather gets at it
    if (deck || joinery) {
      base *= 1.0 + laid * (deck ? 1.5 : 0.85);
      base = mix(base, vec3(dot(base, vec3(0.3, 0.59, 0.11))) * vec3(1.0, 0.98, 0.95), 0.18 + 0.2 * (big - 0.5));
    }
    if (masonry) {
      // Warm and lavender blocks side by side, worn pale on top.
      base *= mix(vec3(0.93, 0.86, 0.88), vec3(1.05, 0.95, 0.81), smoothstep(0.3, 0.7, big + (leaf - 0.5) * 0.5));
      // Upright faces are mostly seen in shade, where a plain grey would turn olive.
      // Each house is quarried a little rosier or more golden than its neighbours.
      if (an.y < 0.02) base *= mix(vec3(1.14, 1.0, 1.02), vec3(1.16, 1.05, 0.93), smoothstep(0.35, 0.65, vnoise(lpos.xz * 0.05 + 3.0)));
      base *= 1.0 + laid * 0.7 * near;
    }
    // Stone (boulders, cairns, rims, old walls): broken into planes by the brush, pale lichen
    // on the faces that catch the rain, and dark cracks; both fade out with distance
    if (boulder) {
      base *= 1.0 + laid * 0.6 * near;
      float lichen = smoothstep(0.66, 0.74, vnoise(bp * 2.6 + 4.0) + 0.25 * wn.y + (leaf - 0.5) * 0.3);
      vec3 moss = mix(vec3(0.36, 0.45, 0.29), vec3(0.72, 0.76, 0.46), leaf);
      base = mix(base, moss * (1.0 + laid * 0.36), lichen * 0.58 * near * (1.0 - uDryClimate));
      if (uWildWater) {
        float height = wpos.y - (${WATER_LEVEL});
        float damp = 1.0 - smoothstep(0.035, 0.29, height + 0.13 * (leaf - 0.5));
        base *= mix(vec3(1.0), vec3(0.53, 0.65, 0.76), damp);
      }
      // fine cracks, broken into short runs rather than one line wandering over the stone
      float crack = 1.0 - smoothstep(0.0, 0.018, abs(vnoise(bp * 3.4 + 11.0) - 0.5));
      crack *= smoothstep(0.55, 0.7, vnoise(bp * 1.3 + 2.0));
      base *= 1.0 - 0.2 * crack * near * (1.0 - smoothstep(4.0, 20.0, d));
    }
    // high ground: how far it is painted as mountain, its bare rock, relief and extra light
    float alpine = 0.0, barren = 0.0, hillside = 0.0, cragLight = 0.0;
    vec3 crag = vec3(0.0);
    // where meadow ground gets steep, bare rock shows through, with a ragged painted edge
    if (grassBlade) {
      // Keep the base of a leaf in the shade and let its lit edge separate from the soil
      // even at noon, when both are otherwise on the sunlit end of the lighting ramp.
      base *= mix(0.79, 1.06, smoothstep(0.24, 0.84, s.r));
      tex *= 0.48;
    } else if (!crown && indexOf(s.g) == uGrass) {
      if (ground && wpos.y > 12.0) {
        // Less on level shoulders and summits, so high pastures stay open.
        hillside = smoothstep(0.995, 0.93, wn.y);
        alpine = smoothstep(12.0, 42.0, wpos.y) * mix(0.35, 1.0, hillside);
        vec2 q = lpos.xz + mod(uOrigin, ${RELIEF_PERIOD}.0);
        crag = cragSlope(q, d);
        // A long steep face still holds snow in its folds: judge them mostly against the face.
        float lean = (0.80 - wn.y) * 0.62;
        vec3 turnedRock = normalize(wn - vec3(crag.x, 0.0, crag.y) * alpine * 0.82);
        cragLight = dot(turnedRock - wn, uSun);
        wn = turnedRock;
        barren = alpine * smoothstep(0.715, 0.60, wn.y + lean + (leaf - 0.5) * 0.12 + (big - 0.5) * 0.08 - (crag.z - 0.6) * 0.22);
        // Snow lodges on the ledges of a bare face, in short streaks along the beds.
        float ledge = vnoise(vec2(dot(lpos.xz, vec2(0.21, 0.17)), lpos.y * 0.9)) + (leaf - 0.5) * 0.5 - crag.z * 0.22;
        barren *= 1.0 - 0.85 * smoothstep(0.52, 0.60, ledge) * (1.0 - smoothstep(60.0, 260.0, d));
      }
      float steep = 1.0 - smoothstep(0.65, 0.86, wn.y + (big - 0.5) * 0.18 + (leaf - 0.5) * 0.08);
      vec3 bedrock = paletteColor(float(uRock));
      if (steep > 0.0 && ground) {
        // Strata follow the hillside. The lower edges carry a blue-grey wash,
        // softened to broad planes where separate ledges become sub-pixel.
        float strata = fract(lpos.y * 0.56 + dot(ppos.xz, vec2(0.047, -0.034)) + big * 0.53 + leaf * 0.13);
        float shelf = smoothstep(0.0, 0.25, strata) * (1.0 - smoothstep(0.87, 1.0, strata));
        float worn = mix(0.58, shelf, 1.0 - smoothstep(25.0, 130.0, d));
        bedrock *= mix(vec3(0.54, 0.64, 0.74), vec3(1.01, 1.0, 0.94), worn);
      }
      base = mix(base, bedrock, steep);
      tex = mix(tex, 0.7, steep);
      if (alpine > 0.0) {
        // Above the meadows the turf thins to dry olive and scree before the snow.
        vec3 turf = mix(vec3(0.50, 0.49, 0.30), vec3(0.67, 0.60, 0.44), smoothstep(0.3, 0.75, leaf * 0.5 + big * 0.5));
        base = mix(base, turf, smoothstep(16.0, 44.0, wpos.y) * 0.72 * (1.0 - steep));
        vec3 rock = cragRock(wpos, lpos.xz + mod(uOrigin, ${RELIEF_PERIOD}.0), crag.z, leaf, tileOf(${surfaceLayer('drybrush')}, bp / 9.5 + 0.31), d);
        base = mix(base, rock, max(barren, steep * alpine));
        tex = mix(tex, 0.25, barren);
      }
      // the meadow floor is mostly seen between the grass, down in its shade
      base *= mix(0.78, 1.0, steep);
      if (ground) {
        // Anchor the transition to the actual shore. Painted variation breaks up the
        // tideline without shifting either the water surface or the player's footing.
        float height = wpos.y - (${WATER_LEVEL});
        float bank = height + (big - 0.5) * 0.76 + (leaf - 0.5) * 0.22;
        // The grass thins out raggedly over a band of bare bank before it reaches the water.
        meadow *= smoothstep(0.06, ${BANK_HEIGHT} * 0.80, bank) * smoothstep(-0.02, 0.26, height);
        float wet = 1.0 - smoothstep(-0.04, 0.32, height + (leaf - 0.5) * 0.16);
        vec3 sand = paletteColor(float(uSand)) * mix(vec3(1.0), vec3(0.74, 0.72, 0.68), wet);
        // Peach and coral run through the sand where the picture's two washes meet.
        float blush = smoothstep(0.38, 0.70, fbm2(lpos.xz * 0.23 + 8.0) + 0.3 * (leaf - 0.5));
        vec3 shoreWash = mix(vec3(0.93, 0.85, 0.70), vec3(0.97, 0.79, 0.67), blush) * mix(1.0, 0.82, wet);
        // Under the surface the same sand pales to a cool celadon, so the shallows stay clear.
        shoreWash = mix(shoreWash, vec3(0.76, 0.81, 0.69), smoothstep(0.02, -0.30, height));
        sand = mix(sand, shoreWash * 1.06, 0.84 * (1.0 - uDryClimate));
        if (abs(height) < 1.0 && d < 28.0 && !uCheapPaint) {
          // Small pockets of shingle, visible through the shallows between
          // the actual stones. Fade before the gravel can shimmer.
          vec2 q = ppos.xz * vec2(5.8, 7.3) + big * 2.0;
          vec2 seed = hash22(floor(q));
          vec2 off = fract(q) - 0.5 + (seed - 0.5) * 0.23;
          off.x += off.y * (seed.y - 0.5);
          float stone = 1.0 - smoothstep(0.03, 0.112, dot(off, off) / (0.46 + seed.x * 0.54));
          float bed = smoothstep(0.43, 0.7, leaf * 0.51 + big * 0.49 + seed.x * 0.17);
          bed *= (1.0 - smoothstep(9.0, 28.0, d)) * (1.0 - smoothstep(0.52, 1.0, abs(height)));
          vec3 pebble = bedrock * mix(0.47, 1.08, seed.y) * (0.94 + off.y * 0.9);
          sand = mix(sand * (1.0 - bed * 0.12), pebble, bed * stone * 0.72);
        }
        // Pale dry sand above a darker, cool band of wet quartz.
        if (uOpenSea > 0.0 && height > -2.0 && height < 3.5) {
          float shore = localShore(wpos.xz, distantShore);
          float beach = (1.0 - smoothstep(48.0, 115.0, shore)) * smoothstep(-2.0, -0.65, height);
          vec3 quartz = mix(vec3(0.73, 0.57, 0.38), vec3(1.0, 0.90, 0.67), 0.36 + 0.56 * big);
          quartz *= mix(vec3(1.0), vec3(0.63, 0.72, 0.77), wet);
          sand = mix(sand, quartz * (0.95 + 0.13 * leaf), 0.67 * beach);
          meadow *= 1.0 - beach;
        }
        float drySoil = uDryClimate * smoothstep(0.25, 2.0, bank);
        sand *= mix(vec3(1.0), dryEarth, drySoil);
        sand = mix(sand, paletteColor(float(uRock)) * vec3(1.05,0.88,0.74), steep * drySoil);
        base = mix(sand, base, meadow);
        tex = mix(uTexture[uSand], tex, meadow);
      }
    }
    // a flower sea: close by its flowers stand on their own over the meadow; further off they
    // melt into a broken wash of their colour (the same lobed edge as groves.ts patchMask)
    // Evaluate each slope against its own shore distance. The 9 × 9
    // grid spans 2048 m on either side of its centre. Skip the lookup
    // where the whole view is already in one climate.
    float warmth = uCoastClimate.z;
    if (uCoastClimate.y > 0.0 && uCoastClimate.x > 0.0 && uCoastClimate.x < ${(WARM_COAST.inlandEnd + 3000).toFixed(1)}) {
      float coast = localShore(wpos.xz, uCoastClimate.x);
      warmth = uCoastClimate.y * (1.0 - smoothstep(${WARM_COAST.inlandStart.toFixed(1)}, ${WARM_COAST.inlandEnd.toFixed(1)}, coast));
    }
    // Down a hillside snow reaches along the hollows and stays off the crests, never ending on
    // one contour. Level ground keeps its own line: villages, roads and yards whiten together.
    float snowRise = alpine > 0.0 ? hillside * smoothstep(12.0, 34.0, wpos.y) * (30.0 * crag.z - 9.0 + 16.0 * (big - 0.5)) : 0.0;
    float cover = groundSnow(wpos - vec3(0.0, max(snowRise, 0.0), 0.0), warmth) * (1.0 - barren);
    if ((ground || grassBlade) && uSeas[0].z > 0.0 && cover < 0.55) {
      float bloom = 0.0;
      float hue = 0.0;
      for (int i = 0; i < ${SEA_SLOTS}; i++) {
        vec4 sea = uSeas[i];
        if (sea.z <= 0.0) continue;
        vec2 o = wpos.xz - sea.xy;
        float dd = length(o);
        if (dd > sea.z * 1.3) continue;
        float a = atan(o.y, o.x);
        float edge = sea.z * (1.0 + 0.16 * sin(3.0 * a + uSeaLobes[i].x) + 0.09 * sin(5.0 * a + uSeaLobes[i].y));
        float m = smoothstep(edge, edge * 0.7, dd) * fract(sea.w) / 0.9;
        if (m > bloom) { bloom = m; hue = floor(sea.w); }
      }
      if (bloom > 0.0) {
        float blot = smoothstep(0.25, 0.65, leaf + (big - 0.5) * 0.9);
        float far = mix(0.35, 0.8, smoothstep(10.0, 60.0, d));
        base = mix(base, paletteColor(hue) * mix(0.85, 1.08, leaf), bloom * blot * far * meadowShare(cover) * (ground ? meadow : 0.7));
      }
    }
    // World-space deposits would repaint hair, sleeves and faces at every step.
    // Characters get wet on their own material, independent of ground climate.
    bool exposedSurface = !figure && !fish && pigment != uWater && pigment != uGlass;
    // snow lies on what faces up wherever the day's mean temperature is below freezing (colder
    // higher up), in patches at first, then over everything
    float snowLayer = 0.0;
    if (exposedSurface && cover > 0.0) {
      float lie = 0.55 * wn.y + 0.45 * big + (leaf - 0.5) * 0.1;
      float th = mix(1.15, 0.3, cover);
      float snow = smoothstep(th, th + 0.06, lie) * near;
      // A continuous mantle on terrain. Rocks retain a dark lower lip.
      if (ground) snow = max(snow, smoothstep(0.36, 0.92, cover));
      if (boulder) snow = max(snow, smoothstep(-0.07, 0.42, wn.y + 0.19 * (leaf - 0.5))
                                  * smoothstep(0.36, 0.92, cover));
      if (ground || boulder || (built && pigment == uSand)) snowLayer = snow;
      base = mix(base, paletteColor(float(uSnow)), snow);
      tex = mix(tex, 0.3, snow);
    }
    // hoar frost: a pale rime on what faces up, in a fine broken film; it lasts in the shade
    // after the sunlit ground has thawed
    if (exposedSurface && uFrost > 0.0 && wn.y > 0.25 && cover < 1.0) {
      float sunny = smoothstep(-0.1, 0.4, s.r * 2.0 - 1.0);
      float rime = uFrost * mix(1.0, 0.3, sunny) * (1.0 - cover) * smoothstep(0.25, 0.7, wn.y);
      rime *= smoothstep(0.25, 0.6, leaf + (big - 0.5) * 0.6) * (crown ? 0.55 : 1.0);
      base = mix(base, paletteColor(float(uSnow)) * vec3(0.93, 0.97, 1.04), rime * 0.75 * near);
      tex = mix(tex, 0.35, rime);
    }
    // rain darkens what faces the sky; on paving and bare earth it pools in puddles that
    // mirror the sky (drawn in once the light is worked out)
    float puddle = 0.0;
    if (exposedSurface && uWet > 0.0) {
      float soaked = uWet * smoothstep(0.3, 0.8, wn.y) * (1.0 - cover);
      base *= 1.0 - 0.24 * soaked;
      float bare = ground ? 1.0 - meadow : (seasonKind < 0.5 ? 1.0 : 0.0);
      if (ground && uWildWater && d < 66.0 && uWet > 0.14) {
        // Rain collects first in the deepest parts of broad, gently sloping hollows.
        float shelter = smoothstep(0.22, 0.46, wpos.y - (${WATER_LEVEL})) *
                        (1.0 - smoothstep(0.32, 0.55, uDryClimate));
        if (shelter > 0.0 && wn.y > 0.956 && cover < 0.18) {
          puddle = rainPool(lpos.xz, uWet) * shelter * smoothstep(0.956, 0.996, wn.y)
                 * (1.0 - smoothstep(0.04, 0.18, cover)) * (1.0 - smoothstep(41.0, 66.0, d));
          base *= 1.0 - 0.18 * puddle;
        }
      } else if (paving || deck || (ground && !uWildWater)) {
        puddle = bare * soaked * smoothstep(0.96, 0.99, wn.y) * smoothstep(0.53, 0.7, big + (leaf - 0.5) * 0.18) * near;
      }
    }
    float grazing = smoothstep(0.08, 0.36, abs(dot(wn, rd)));
    float dune = 0.0;
    if (ground && uWildWater && uDryClimate > 0.0) {
      dune = (1.0 - smoothstep(0.08, 0.44, meadow)) * smoothstep(0.73, 0.95, wn.y)
           * smoothstep(1.3, 3.2, wpos.y - (${WATER_LEVEL})) * uDryClimate
           * (1.0 - smoothstep(0.01, 0.25, max(uWet, cover)));
    }
    float mott = ((big - 0.5) * 0.26 + (leaf - 0.5) * (ground ? 0.22 * grazing : 0.35)) * tex + (stroke - 0.5) * 0.05;
    // and the dry brush over everything: strongest in leaves and grass, faint on cloth
    mott += brush * (figure ? 0.04 : ground ? mix(0.16, 0.34, tex) * mix(0.45, 1.0, grazing) : mix(0.22, 0.5, tex));
    // Open ground is laid in with a broad brush: big strokes a stride or two across, each a
    // little lighter or darker and leaning warm or cool, so a meadow or a path is worked paint
    // like the sky and the trees round it and never one flat field of colour.
    float broadBrush = fish || figure ? 0.0 : tileOf(${surfaceLayer('drybrush')}, bp / 9.5 + 0.31 + drift * 0.6);
    float open = (ground || grassBlade || pigment == ${color('sand')}) ? 1.0 : 0.35 * tex;
    mott += broadBrush * (ground ? 0.55 : 1.0) * open;
    if (ground) mott = clamp(mott, -0.26, 0.20) * (1.0 - 0.62 * dune);
    base = mix(base, base * (broadBrush > 0.0 ? vec3(1.06, 1.03, 0.88) : vec3(0.92, 0.98, 1.05)), min(abs(broadBrush) * 4.0, 1.0) * (ground ? 0.32 : 0.45) * open * near);
    base *= 1.0 + mott * near;
    // leaves and grass are painted in dabs: each clump its own stroke, blending into the next;
    // they blur into plain mottling far away where single dabs would only flicker
    float dabFade = near * (crown ? (1.0 - smoothstep(35.0, 90.0, d)) : (1.0 - smoothstep(14.0, 34.0, d)) * smoothstep(0.35, 0.8, tex) * grazing);
    // strongest on leafy crowns, gentle on flat ground
    if (!crown) dabFade *= mix(1.0, 0.4, smoothstep(0.85, 0.98, wn.y));
    // only where it shows (leafy, near): walls, roads and the distance skip the work
    float dab = 0.0;
    float canopyWash = 0.0;
    if (!grassBlade && dabFade > 0.001) {
      if (crown) {
        // The leaf clusters, laid on from three sides and blended by which way the bough
        // faces: a single projection drags the leaves into streaks where it lies along the
        // surface (over the top of the crown, and round one flank).
        // Use the same scale on all three planes. A broad wash should
        // not drag the smaller leaf outlines into streaks across a fork.
        // Lighting normals are deliberately rounded across an entire crown.
        // Use the actual leaf surface for projection so a grazing plane
        // cannot stretch one brush mark across a whole branch.
        vec3 plane = cross(dFdx(lpos), dFdy(lpos));
        vec3 axis = paintedSpray || dot(plane,plane) < 1e-18 ? wn : normalize(plane);
        vec3 facing = abs(vec3(dot(axis, vec3(-0.39, 0.49, 0.78)), dot(axis, vec3(0.78, -0.51, 0.35)), dot(axis, vec3(-0.28, 0.94, -0.19))));
        vec2 sideAt = vec2(ppos.z - 0.45 * ppos.x, ppos.y + 0.65 * ppos.x);
        vec2 topAt = vec2(ppos.x + 0.3 * ppos.y, ppos.z + 0.2 * ppos.y);
        vec2 first = bp;
        if (uCheapPaint && !paintedSpray && facing.x < max(facing.y, facing.z))
          first = facing.y > facing.z ? sideAt : topAt;
        vec3 brush = texture2D(uCanopyBrush, first * 0.41).rgb;
        if (!uCheapPaint && (!paintedSpray || d < 20.0)) {
          vec3 sideBrush = texture2D(uCanopyBrush, sideAt * 0.41).rgb;
          vec3 topBrush = texture2D(uCanopyBrush, topAt * 0.41).rgb;
          facing *= facing;
          facing = facing * facing * facing;
          brush = (brush * facing.x + sideBrush * facing.y + topBrush * facing.z) / (facing.x + facing.y + facing.z + 1e-4);
        }
        dab = (cedar ? brush.g : brush.r) - 0.45;
        if (paintedSpray) dab *= 0.32;
        canopyWash = (brush.b - 0.46) * dabFade * (paintedSpray ? 0.53 : 1.0);
        // Two pigments on one brush: blue-green pooled at the heel,
        // pale yellow on the dry tip. Both follow the painted alpha marks.
        float pressure = dab + 0.36 * canopyWash;
        float dryTip = smoothstep(0.12, 0.34, pressure);
        float pool = 1.0 - smoothstep(-0.29, -0.06, pressure);
        base *= 1.0 + (dryTip * vec3(0.22, 0.105, -0.055)
                       + pool * vec3(-0.19, -0.085, 0.095)) * dabFade * (1.0 - cover);
      }
      // The low quality setting keeps the larger marks only.
      else if (!uCheapPaint) dab = dabs(bp * 1.7);
    }
    base *= 1.0 + dab * 0.16 * dabFade;
    // big fields of colour across meadows and hills: warm yellow-green here, cool blue-green there
    float field = fbm2(ppos.xz * 0.011 + 3.0);
    vec3 warm = base * vec3(1.12, 1.07, 0.8);
    // (in grass and leaves the cool fields are also deeper: emerald against the sunny yellow-green)
    vec3 cool = base * mix(vec3(0.88, 0.99, 1.06), vec3(0.78, 0.93, 0.92), smoothstep(0.5, 1.0, tex));
    // (on smooth things too, a little: no surface in a painting is one flat colour)
    float fieldAmt = figure ? tex : max(tex, 0.4);
    base = mix(base, mix(cool, warm, smoothstep(0.2, 0.8, field)), fieldAmt * near);
    // Share a broad underpainting between stems and soil. Accents follow the
    // same marks on the ground, so turning the camera never recolours a patch.
    float grassWash = grassBlade ? 1.0 : (ground ? meadow * smoothstep(0.64, 0.8, wn.y) : 0.0);
    grassWash *= (1.0 - cover) * smoothstep(0.0, 0.15, base.g - base.r);
    if (grassWash > 0.0) {
      float bankLight = smoothstep(0.24, 0.68, 0.68 * big + 0.32 * field + broadBrush * 0.42);
      vec3 reeds = mix(vec3(0.24, 0.56, 0.38), vec3(0.84, 0.82, 0.44), bankLight);
      base = mix(base, reeds * (0.75 + 0.44 * base.g), grassWash * 0.56);
      // Olive rather than lime: a mixed pigment, with the bright accents left to the light.
      base = mix(base, vec3(dot(base, vec3(0.3, 0.59, 0.11))) * vec3(1.1, 1.0, 0.72), 0.24 * grassWash);
      if (grassBlade && s.b >= 2.79) {
        vec3 oat = mix(vec3(0.60, 0.68, 0.32), vec3(0.96, 0.89, 0.58), smoothstep(2.80, 2.98, s.b));
        base = mix(base, oat, grassWash * 0.86);
      }
    }
    // sunlit dapples in foliage turn yellow-green (gentler on open ground to avoid blown-out hotspots)
    base = mix(base, base * vec3(1.14, 1.11, 0.82), tex * smoothstep(0.58, 0.78, leaf) * (ground ? 0.28 : 0.55) * near);

    // Close-range tactile micro-detail & sun-directional relief on ground and boulders (10-30 cm scale):
    // fades smoothly at grazing angles so forward-looking ground stays silky and noise-free.
    float microRelief = 0.0;
    if ((ground || boulder) && d < 24.0 && (!ground || grazing > 0.0)) {
      float medFade = (1.0 - smoothstep(8.0, 24.0, d)) * (ground ? grazing : 1.0);
      float fineFade = (1.0 - smoothstep(3.5, 16.0, d)) * (ground ? grazing : 1.0);
      float hMed = vnoise(bp * 4.8 + vec2(big * 1.2));
      float hFine = vnoise(bp * 12.5 + 3.1);
      float microGrain = (hMed - 0.5) * 0.08 * medFade + (hFine - 0.5) * 0.06 * fineFade;
      base *= 1.0 + microGrain;
      // World-space directional derivative along the sun: view-independent micro-normal relief.
      vec2 sunStep = normalize(uSun.xz + vec2(1e-4, 0.0)) * 0.075;
      float hSun = vnoise((bp + sunStep) * 4.8 + vec2(big * 1.2)) * 0.65
                 + vnoise((bp + sunStep) * 12.5 + 3.1) * 0.35;
      float hHere = hMed * 0.65 + hFine * 0.35;
      microRelief = clamp((hHere - hSun) * 2.0, -0.3, 0.3) * medFade;
    }

    if (dune > 0.001 && viewDistance < 51.0) {
      float detail = (1.0 - smoothstep(5.0, 23.0, viewDistance)) * grazing;
      if (detail > 0.0) base = mix(base, sandBed(base, lpos.xz, detail), dune);
      if (uSandLift > 0.001) {
        float loose = dune * (1.0 - smoothstep(32.0, 51.0, viewDistance));
        base = mix(base, windblownSand(base, lpos.xz, detail), loose);
      }
    }

    // Light, in the steps of a painted cel: shade, the thing's own colour in the light, and
    // full sun on what faces it squarely. The edge between shade and light is firm, and broken
    // by the brush, as a painter leaves it.
    float ndl = s.r * 2.0 - 1.0;
    // The painted relief catches the sun too, except inside a cast shadow.
    if (alpine > 0.0) ndl += cragLight * smoothstep(-0.45, -0.15, ndl - dot(wn, uSun) + cragLight);
    // each dab catches the light a little differently, so a crown reads as many clumps
    float turned = ndl + (leaf - 0.5) * (ground ? 0.16 * grazing : 0.25) * tex + dab * 0.55 * dabFade
                 + brush * (figure ? 0.08 : ground ? 0.28 * mix(0.45, 1.0, grazing) : 0.45)
                 + microRelief * (boulder ? 0.48 : 0.22);
    // (meadows keep a soft turn: a blade from its shaded foot to its lit tip, and the ground
    // under it over the roll of a hill, so the two stay in step when the sun is low)
    float lit = ground ? smoothstep(-0.18, 0.45, turned) : (grassBlade ? smoothstep(-0.12, 0.38, turned) : smoothstep(0.0, 0.15, turned));
    if (foliage || liveBark) lit = smoothstep(-0.38, 0.51, turned);
    if (paintedSpray) lit = mix(0.045, 0.96, smoothstep(-0.51, 0.66, turned));
    // (a person's shade keeps a slightly softer edge: the shadow of an arm across a chest is
    // only a few of the shadow map's steps wide, and a hard edge would show them)
    if (figure || boat) lit = smoothstep(-0.12, 0.36, turned);
    if (authored) {
      // Wide, quiet middle tones on a face, a more decisive light break on cloth.
      float key = smoothstep(-0.42, 0.62, turned);
      float plane = smoothstep(-0.04, 0.18, turned);
      lit = mix(0.22, 0.99, mix(key, plane, skinPigment ? 0.16 : 0.41));
    }
    if (!authored && figure && skinPigment) lit = smoothstep(-0.3, 0.5, turned);
    if (nearSkin) {
      // Broad fill preserves the palm and knuckle volume when the world shadow
      // map covers the whole hand with the same value.
      float form = dot(normalize(nView), normalize(vec3(-0.5, 0.6, 0.65)));
      lit = mix(smoothstep(-0.75, 1.0, ndl), smoothstep(-0.25, 1.0, form), 0.65) * 0.85;
    }
    float full = smoothstep(0.5, 0.72, turned);
    if (fish) {
      base = fishPaint;
      lit = mix(0.25, 0.90, smoothstep(-0.85, 0.90, ndl));
      full = 0.0;
    }
    // shade is a soft lavender, a little deeper by day than the fill light alone
    float byDay = vSunPhase.z;
    vec3 shadowTint = uShade * mix(vec3(1.0), vec3(0.88, 0.83, 0.9), byDay) * mix(0.9, 1.08, 0.5 + 0.5 * wn.y);
    // leaves and grass go deeper and blue-green in shade
    shadowTint = mix(shadowTint, uShade * mix(vec3(0.76, 0.88, 0.8), vec3(0.55, 0.88, 0.7), byDay), tex * 0.7);
    // (wood in shade is warm and never near black: light comes back up off the ground, and a
    // bridge or a post should sit in the picture's key, not be its darkest thing)
    bool timber = built && (pigment == ${color('bark')} || pigment == ${color('brown')}) && !crown;
    if (timber) shadowTint = shadowTint * 1.3 + vec3(0.09, 0.06, 0.03) * byDay;
    if (nearSkin) shadowTint = mix(shadowTint, uSunColor * vec3(0.65, 0.46, 0.34), 0.72 * (1.0 - uNight));
    else if (figure) shadowTint = mix(shadowTint, uShade * vec3(1.12, 1.04, 0.96), 0.22);
    vec3 light = mix(shadowTint, uSunColor * (0.96 + (ground ? 0.025 : 0.08) * full), lit);
    if (nearSkin) light *= 0.82;
    else if (figure && skinPigment) light *= 0.88;
    // on a broken-cloud day the clouds' shadows sail across the land with the wind
    float directSun = 1.0;
    if (uCloudShade > 0.0 && (lit > 0.0 || paintedSpray)) {
      float cs = fbm2((lpos.xz - uDrift) * 0.006 + 11.0);
      float cthr = mix(0.6, 0.36, uCloud);
      directSun -= smoothstep(cthr - 0.03, cthr + 0.08, cs) * uCloudShade * 0.72;
      light = mix(shadowTint, light, directSun);
    }

    // soft contact shadow where surfaces meet (a few depth taps around the pixel)
    float ao = 1.0;
    if (d < 75.0 && !(uWildWater && ground && wpos.y < (${WATER_LEVEL}) - 0.78)) {
      float rpx = clamp(18.0 / max(d, 0.5), 1.5, 32.0) * uRes.y / 900.0;
      float occ = 0.0;
      // Rotate a single sample vector around the pixel. Keep the existing
      // square/hexagon patterns without evaluating sine and cosine per tap.
      // At distance the two radii occupy nearly the same depth texels.
      // Keep adjacent stems and soil on the same code path.
      bool compactAO = uCheapPaint || d > 9.0;
      int taps = compactAO ? 4 : 6;
      float spin = fract(52.9829189 * fract(dot(pp, vec2(0.06711056, 0.00583715)))) * 1.0472;
      if (compactAO) spin *= 1.5;
      vec2 axis = vec2(cos(spin), sin(spin));
      mat2 turn = compactAO ? mat2(0.0, 1.0, -1.0, 0.0) : mat2(0.5, 0.8660254, -0.8660254, 0.5);
      for (int k = 0; k < taps; k++) {
        vec2 o = axis * rpx * (compactAO ? 0.75 : 0.52 + 0.48 * float(k / 3));
        axis = turn * axis;
        float dk = linDepth(textureLod(tDepth, vUv + o * px, 0.0).x);
        float diff = d - dk;
        occ += smoothstep(0.025, 0.38, diff) * (1.0 - smoothstep(0.85, 2.6, diff));
      }
      ao = 1.0 - (occ / float(taps)) * 0.52 * (1.0 - smoothstep(55.0, 75.0, d));
    }

    vec3 aoTint = mix(vec3(0.88, 0.91, 1.0), vec3(1.0), ao);
    vec3 painted = base * light * ao * aoTint;
    // Coloured skylight lifts shadow detail without bleaching the dark linework.
    float daylight = vSunPhase.w;
    float skyFillWeight = (1.0 - lit) * ao * (0.48 + 0.52 * max(wn.y, 0.0));
    vec3 skylight = mix(vec3(0.1, 0.1, 0.118), vec3(0.05, 0.072, 0.14), uNight);
    painted += skylight * skyFillWeight * (0.42 + 0.58 * tex);
    // Sunlight comes back warm off the ground, so a wall or a path in shade glows like a thin
    // wash instead of going grey. People have their own bounce below.
    if (!figure) painted += base * (1.0 - lit) * vec3(0.17, 0.115, 0.07) * ao * daylight
                           * (1.0 - 0.6 * tex) * (1.0 - cover);
    if (grassBlade || crown || ground) {
      float sunlit = lit * daylight * ao * directSun * (1.0 - cover);
      // Grass stores the light caught by the moving tip in the unused fraction
      // of its marker [2,3). Continue the same fronts between blades and on
      // distant slopes without adding geometry or a second wind texture.
      if (grassWash > 0.0 && sunlit > 0.0) {
        float crest = grassBlade ? (s.b >= 2.79 ? 0.28 : (s.b - 2.0) / 0.75) :
          windFront(windAtLocal(lpos.xz), uWind) * smoothstep(0.0, 5.0, length(uWind)) * 0.36;
        painted += vec3(0.3, 0.26, 0.13) * crest * sunlit * grassWash;
      }
      // Broad, sun-warmed banks of grass. The cooler reflected sky stays
      // in the troughs and under the trees even when the wind dies away.
      float lime = smoothstep(0.18, 0.88, 0.60 * big + 0.4 * field + broadBrush * 0.36);
      float tipLight = grassBlade ? smoothstep(0.43, 0.86, s.r) : 0.32;
      painted += grassWash * mix(vec3(0.09, 0.115, 0.06), vec3(0.2, 0.145, 0.07), lime)
               * sunlit * (0.22 + tipLight);
      painted += grassWash * vec3(0.03, 0.05, 0.042) * daylight * (1.0 - sunlit) * ao;
    }
    if (figure && !nearSkin) {
      // A broad, warm bounce from below and a narrow sunward rim round hair and cloth.
      float rimLight = smoothstep(0.28, 0.92, 1.0 - abs(dot(wn, rd)));
      float facingSun = smoothstep(-0.1, 0.65, dot(wn, uSun));
      painted += base * (1.0 - lit) * vec3(0.16, 0.105, 0.085) * ao;
      float skyEdge = smoothstep(-0.28, 0.58, wn.y);
      painted += uSunColor * rimLight * facingSun * daylight * 0.37;
      painted += (uZenith * 0.14 + vec3(0.022, 0.012, 0.014)) * rimLight * skyEdge * daylight;
      if (skinPigment) painted += base * vec3(0.12, 0.055, 0.036) * ao * daylight;
    }
    // Both settlements light their streets after dusk.
    float windowLight = 0.0;
    if (uNight > 0.01 && uLamps[0].w > 0.0) {
      float lampLight = 0.0;
      for (int i = 0; i < ${LAMP_COUNT}; i++) {
        vec4 lampAt = uLamps[i];
        // Lamps are ordered by distance and the unused tail has zero strength.
        if (lampAt.w <= 0.0) break;
        vec3 to = lampAt.xyz - wpos;
        float dd = dot(to, to);
        float fall = max(0.0, 1.0 - dd / ${(LAMP_REACH * LAMP_REACH).toFixed(1)});
        // (wrapped: a wall beside the window warms though it faces along the light)
        lampLight += lampAt.w * fall * fall * max(0.0, dot(wn, to * inversesqrt(dd + 0.01)) * 0.6 + 0.4);
      }
      windowLight = min(lampLight, 1.6) * (1.04 + 0.7 * puddle) * uNight * ao;
      painted += base * vec3(1.0, 0.62, 0.27) * windowLight * sat;
    }
    // weathering: dirt and moss gather where surfaces meet (the contact shadow finds them):
    // at the foot of a wall, under the eaves, in corners and joints
    if (!figure && !petal && !ground && !grassBlade && !crown && !fish) {
      float grime = smoothstep(0.93, 0.62, ao) * (0.7 + 0.6 * (big - 0.5));
      painted = mix(painted, painted * (masonry || boulder ? vec3(0.80, 0.73, 0.69) : vec3(0.7, 0.74, 0.58)), grime * (timber ? 0.25 : 0.65));
    }
    if (petal) {
      // Dense colour at the throat, a thin irregular wash at the lip. Let skylight fill
      // the folds so turning over a petal doesn't produce a solid black underside.
      vec2 paper = vec2(ppos.x + 0.43 * ppos.z, ppos.y - 0.73 * ppos.z);
      float bleed = (vnoise(paper * 52.0) - 0.5) * (1.0 - smoothstep(2.0, 6.0, d));
      float wash = clamp(petalWash + 0.10 * bleed, 0.0, 1.0);
      vec3 pigment = mix(base * vec3(0.52, 0.42, 0.59), base, smoothstep(0.05, 0.61, wash));
      pigment = mix(pigment, vec3(1.0, 0.88, 0.77), 0.37 * smoothstep(0.47, 0.93, wash));
      vec3 paperLight = mix(shadowTint, uSunColor, smoothstep(-0.68, 0.88, ndl));
      painted = pigment * mix(light, paperLight, 0.74) * mix(ao, 1.0, 0.28);
      // Translucent tips catch the sun. Keep the throat warm and stay
      // within the petal mask, leaving stalks and pollen untouched.
      float closePetal = (1.0 - smoothstep(5.0, 15.0, d)) * daylight;
      float lip = smoothstep(0.42, 0.92, wash);
      painted *= mix(vec3(1.0), vec3(1.12, 0.93, 0.73), closePetal * (1.0 - lip));
      painted += closePetal * lip * vec3(0.23, 0.18, 0.11) * (0.42 + 0.58 * directSun);
    }
    if (crown) {
      // Carry autumn colour through the penumbra of a broadleaf canopy.
      if (foliage && !cedar && (seasonKind > 1.5 || pigment == uGrass)) {
        float fall = (1.0 - smoothstep(0.04, 0.185, abs(uYear - 0.625))) * (1.0 - cover) * (1.0 - evergreen());
        vec3 amber = mix(vec3(1.0, 0.41, 0.16), vec3(1.0, 0.80, 0.30), smoothstep(0.17, 0.83, big + 0.24 * dab));
        painted = mix(painted, atLightness(amber, painted), fall * (0.32 + 0.26 * lit) * daylight);
      }
      float fleck = smoothstep(0.01, 0.26, dab) * dabFade;
      painted *= mix(vec3(0.88, 0.95, 1.0), vec3(1.04, 1.01, 0.9), lit);
      // Small strokes sit within larger cool shadow masses. A few leaf tips
      // go warm even on the shaded side of the canopy.
      float recess = smoothstep(0.12, 0.51, -dab - 0.45 * canopyWash - 0.18 * wn.y);
      painted *= 1.0 + dab * 0.53 * dabFade + canopyWash * 0.38;
      painted *= 1.0 - vec3(0.24, 0.16, 0.045) * recess * dabFade * (1.0 - cover);
      float sunBreak = smoothstep(0.53, 0.78, big + 0.19 * dab + wn.y * 0.12);
      painted += vec3(0.19, 0.19, 0.048) * sunBreak * fleck * ao * daylight;
      painted += vec3(0.25, 0.21, 0.09) * fleck * light * ao;
      float edgeLeaf = smoothstep(0.5, 0.97, 1.0 - abs(dot(wn, rd))) * smoothstep(-0.2, 0.65, turned);
      if (paintedSpray) edgeLeaf *= 0.40;
      painted += vec3(0.33, 0.29, 0.085) * edgeLeaf * daylight * (0.45 + 0.55 * fleck) * ao;
      // Cool the green canopy interior without staining blossom, autumn
      // pigment or snow. Keep sun-facing tips a pale yellow-green.
      if (foliage && (pigment == ${color('leaf')} || pigment == ${color('canopy')})) {
        float greenLeaf = smoothstep(0.0, 0.14, base.g - base.r) * (1.0 - cover);
        vec3 tone = mix(vec3(0.8, 0.9, 0.88), vec3(1.05, 1.03, 0.94), lit);
        float skyLeaf = smoothstep(-0.08, 0.75, wn.y + 0.32 * dab);
        painted += vec3(0.18, 0.14, 0.037) * greenLeaf * skyLeaf * lit * ao * directSun * daylight;
        painted = mix(painted, painted * tone + vec3(0.025, 0.03, 0.047) * daylight, greenLeaf);
      }
      if (foliage && pigment == uGrass) {
        // Willow leaves carry a meadow palette but never turn into rock
        // where the hanging sprays stand almost vertical.
        vec3 willow = mix(vec3(0.14, 0.35, 0.29), vec3(0.53, 0.74, 0.34), lit);
        // These hanging sprays use a grass pigment but follow the broadleaf
        // calendar. Preserve the cool underside outside the turning season.
        float turn = 1.0 - smoothstep(0.05, 0.21, abs(uYear - 0.625));
        if (turn > 0.0) willow = mix(willow, seasonal(willow, 2.0, ppos.xz), turn);
        float upperLeaf = smoothstep(-0.19, 0.92, wn.y + 0.57 * dab) * directSun;
        willow *= mix(vec3(0.75, 0.91, 1.02), vec3(1.15, 1.11, 0.97), upperLeaf);
        painted = mix(painted, willow * light * (0.98 + 0.39 * dab), 0.61 * (1.0 - cover) * daylight);
      }
      float backlit = smoothstep(0.24, 0.86, dot(rd, uSun)) * (1.0 - abs(dot(wn, rd)));
      if (paintedSpray) {
        // Broad forward scattering through thin leaves. Thick inner banks
        // stay cool even when the camera looks straight into the sun.
        float thin = 0.54 + 0.39 * leafExposure;
        float softShade = (1.0 - lit) * daylight * (1.0 - cover);
        painted += base * vec3(0.18, 0.15, 0.12) * softShade;
        float through = smoothstep(0.22, 0.94, dot(rd, uSun));
        float scatter = through * (0.42 + 0.58 * backlit) * thin * ao
                      * daylight * directSun * (1.0 - cover);
        vec3 transmitted = mix(base, vec3(1.0, 0.85, 0.26), 0.54);
        painted *= 1.0 + min(leafExposure, 0.0) * vec3(0.22, 0.14, 0.045) * (1.0 - cover);
        painted += transmitted * uSunColor * (0.54 + 0.24 * fleck) * scatter;
      } else {
        painted += daylight * (0.4 + 0.6 * fleck) * backlit * vec3(0.29, 0.23, 0.07);
      }
    }
    // sunlit leaves catch bright yellow-green highlights
    painted += tex * lit * smoothstep(0.52, 0.75, leaf) * vec3(0.08, 0.07, 0.02) * near;
    // looking towards the sun, light shines through leaves, brightest at a crown's edges
    float edgeOn = 1.0 - abs(dot(wn, -rd));
    if (!paintedSpray) painted += tex * pow(max(0.0, dot(rd, uSun)), 3.0) * (0.4 + 0.6 * edgeOn) * vec3(0.2, 0.24, 0.05) * (1.0 - uNight) * near;
    // Compress by the brightest channel, preserving the hue of yellow leaves.
    if (crown) {
      float peak = max(painted.r, max(painted.g, painted.b));
      float excess = max(0.0, peak - 0.72);
      painted *= (0.72 + excess / (1.0 + 3.8 * excess)) / max(0.72, peak);
    }
    // Leaves and grass end in the loading picture's pigments, whatever mixed them above.
    bool greenery = seasonKind > 0.5 && !ground && !grassBlade && !crown && !figure;
    if (crown || greenery || grassWash > 0.0) {
      vec2 kind = plantKind(base) * daylight * (1.0 - cover);
      float light = plantLight(painted);
      if (crown) {
        // Whole clumps stand forward pale and round, with blue-green hollows between them.
        float clump = fbm2(bp * 0.62 + vec2(19.0, 4.0)) - 0.5 + 0.35 * (leaf - 0.5) + 0.3 * wn.y * lit;
        // (a broadleaf turning in autumn keeps its own gold and russet)
        if (seasonKind > 1.5) kind.y = 0.0;
        // Dark woodland greens are lifted towards the same middle tone before the clumps are cut.
        if (!cedar) light = mix(light, 0.10 + light * 0.95, kind.x * smoothstep(0.1, 0.3, light));
        light *= 1.0 + (0.08 + clamp(clump, -0.4, 0.5) * 0.80) * (kind.x + kind.y * 0.5);
        // Even in full sun a leaf stays a pigment: butter, never bare paper.
        float glare = max(0.0, light - 0.62);
        light -= (glare - glare / (1.0 + 2.6 * glare)) * max(kind.x, kind.y);
        painted = mix(painted, redPigment(light), kind.y * 0.8);
        // Conifers stay a step deeper than the broadleaves round them.
        vec3 leaves = cedar ? greenPigment(light * 0.84) / 0.84 : greenPigment(light);
        painted = mix(painted, leaves, kind.x * 0.86);
      } else {
        // A meadow is one pale wash; only its hollows and shadows are left deep.
        light = mix(light, 0.66, 0.34 * lit * directSun);
        float turning = grassWash * autumnAt(uYear) * daylight * (1.0 - cover);
        float amount = greenery ? kind.x : kind.x * grassWash;
        painted = mix(painted, mix(greenPigment(light), strawPigment(light), turning * 0.8), max(amount, turning) * 0.82);
      }
    }
    if (snowLayer > 0.0) {
      vec3 snowColour = snowSurface(lpos, wn, d, lit * directSun, ao, leaf, broadBrush);
      if (ground || (built && pigment == uSand && wn.y > 0.65)) {
        snowColour = footPrints(snowColour, lpos.xz, d, false, 0.0, 0.0);
      }
      // High snowfields face a clearer sun: cream on the lit side, still blue in the folds.
      snowColour *= mix(vec3(1.0), vec3(1.17, 1.10, 1.0), alpine * lit * directSun * daylight);
      painted = mix(painted, snowColour, snowLayer);
    }
    // A short contact wash under the visible player, including when clouds
    // hide the sun. It fades away with the actual clearance above the ground.
    if (ground || grassBlade || paving || deck) {
      vec3 delta = lpos - uFeetLocal;
      float contact = 1.0 - smoothstep(0.01, 0.54, dot(delta.xz, delta.xz) + 1.6 * delta.y * delta.y);
      painted *= 1.0 - contact * vec3(0.41, 0.36, 0.25);
    }
    col = painted;
    if (sat < 1.0) {
      vec3 inkScene = domainWash(painted);
      // Copper-blue crowns and luminous new shoots break up the indigo roofs.
      if (crown || grassBlade || ground || meadowPetal || pigment == uGrass) {
        float sunward = clamp(dot(painted, vec3(0.28, 0.62, 0.1)), 0.0, 1.0);
        vec3 jade = vec3(0.022, 0.105, 0.165) + vec3(0.29, 0.79, 0.65) * sunward;
        float glints = smoothstep(0.52, 0.77, leaf) * (0.5 + 0.5 * sin(uTime * 1.35 + 7.0 * big + bp.x));
        if (crown || meadowPetal) jade += vec3(0.05, 0.27, 0.21) * glints * (0.45 + uNight);
        inkScene = mix(inkScene, jade, crown ? 0.82 : 0.58);
      } else if (roof) {
        inkScene *= vec3(0.82, 0.74, 1.06);
        inkScene += vec3(0.04, 0.12, 0.17) * max(0.0, laid);
      }
      inkScene += vec3(0.02, 0.28, 0.32) * windowLight;
      col = mix(inkScene, painted, sat);
    }
    if (puddle > 0.0) {
      vec3 waves = vec3(0.0);
      if (d < 22.0 && ground && uWildWater) {
        if (uPuddleCount > 0) waves = poolWaves(lpos.xz);
        if (uRainfall > 0.01) waves += rainRings(lpos.xz, vec2(0.0), uRainfall) * 0.34;
      }
      vec2 tilt = 0.18 * waves.xy + vec2(big - 0.5, leaf - 0.5) * 0.047;
      vec3 mirrorDir = reflect(rd, normalize(vec3(tilt.x, 1.0, tilt.y)));
      vec3 reflectedSky = skyPaint(mirrorDir, horizonOf(mirrorDir));
      float glancing = 0.18 + 0.46 * edgeOn;
      if (ground && uWildWater) {
        // Keep the narrow, damp margin dark. Resolve nearby trees and the
        // traveller in screen space before falling back to the open sky.
        float lip = 4.0 * puddle * (1.0 - puddle);
        col *= 1.0 - lip * 0.13;
        glancing = (0.37 + 0.35 * edgeOn) * (0.80 + 0.20 * directSun);
        reflectedSky = naturalWaterSky(reflectedSky);
        if (!uCheapPaint && d < 18.0 && mirrorDir.y > 0.04 && puddle > 0.04) {
          vec3 start = vec3(vUv * 2.0 - 1.0, 1.0) * d;
          vec3 stepClip = (uViewProj * vec4(mirrorDir, 0.0)).xyw;
          float travel = 0.34;
          for (int k = 0; k < 6; ++k) {
            vec3 q = start + stepClip * travel;
            if (q.z <= 0.0) break;
            vec2 uv = q.xy / q.z * 0.5 + 0.5;
            vec2 border = min(uv, 1.0 - uv);
            if (min(border.x, border.y) <= 0.0) break;
            float depth = linDepth(textureLod(tDepth, uv, 0.0).r);
            float gap = q.z - depth;
            float weight = smoothstep(0.0, 0.025, gap) * (1.0 - smoothstep(0.16, 0.34 + travel * 0.5, gap));
            if (weight > 0.0) {
              vec4 sampleData = textureLod(tScene, uv, 0.0);
              vec4 sampleCode = unpackSurface(sampleData);
              if (sampleCode.g >= 0.0 && sampleCode.b < 1.5) {
                vec3 reflected = bankPaint(sampleData, wpos + mirrorDir * travel);
                weight *= (1.0 - smoothstep(11.0, 18.0, d)) * smoothstep(0.0, 0.04, min(border.x, border.y));
                reflectedSky = mix(reflectedSky, reflected, 0.85 * weight);
                break;
              }
            }
            travel *= 1.78;
          }
        }
      }
      col = mix(col, reflectedSky * vec3(0.79, 0.89, 0.96), puddle * glancing * sat);
      col *= 1.0 + 0.46 * min(0.0, waves.z) * puddle;
      vec3 silver = mix(vec3(0.90, 0.98, 1.0), vec3(0.32, 0.49, 0.68), uNight);
      col = mix(col, silver, clamp(1.24 * waves.z, 0.0, 0.87) * puddle * sat);
    }
    // Rich sculptural wet ink: soft half-Lambert + cool indigo sky fill so 3D forms
    // stay readable even in shade or at night, framed by a crisp cool-violet rim light.
    float solid = figure ? 0.0 : uSolid[pigment] * sat;
    if (solid > 0.0) {
      float halfNdl = ndl * 0.5 + 0.5;
      float skyFill = clamp(wn.y * 0.5 + 0.5, 0.0, 1.0);
      // The sheen is borrowed light: at night or under rain the ink goes down with the land.
      float borrowed = clamp(1.25 * dot(light, vec3(0.30, 0.59, 0.11)), 0.30, 1.0);
      vec3 inkBase = uColors[pigment] * mix(0.7, 1.0, borrowed)
        + (vec3(0.055, 0.05, 0.095) * halfNdl + vec3(0.04, 0.045, 0.085) * skyFill) * borrowed;
      vec3 wet = mix(inkBase, vec3(0.46, 0.48, 0.62), pow(clamp(ndl, 0.0, 1.0), 4.0) * 0.55 * borrowed);
      float rim = pow(max(0.0, 1.0 - abs(dot(wn, -rd))), 2.2);
      wet += vec3(0.36, 0.34, 0.58) * rim * 0.85 * mix(0.58, 1.0, lit) * mix(0.6, 1.0, borrowed);
      col = mix(col, wet, solid * 0.96);
    }
    // A person's outline: a thin warm-brown line round the figure and wherever one part of it
    // stands in front of another or turns sharply away, as an animator inks a cel. It is drawn
    // on the figure's own edge pixels, so the silhouette keeps its size, and thins out with
    // distance until only the shape is left.
    if (figure && d < 45.0) {
      float wide = max(1.0, uRes.y / 900.0) * 1.3 * (1.0 - smoothstep(22.0, 45.0, d));
      if (nearSkin) wide *= 0.6;
      float line = 0.0;
      for (int k = 0; k < 4; k++) {
        vec2 o = (k == 0 ? vec2(1.0, 0.0) : k == 1 ? vec2(-1.0, 0.0) : k == 2 ? vec2(0.0, 1.0) : vec2(0.0, -1.0)) * wide * px;
        vec4 beside = unpackSurface(textureLod(tScene, vUv + o, 0.0));
        float besideDepth = linDepth(textureLod(tDepth, vUv + o, 0.0).x);
        if (beside.b < 3.0 || beside.b > 7.0 || besideDepth - d > 0.05 + 0.02 * d) line = 1.0;
        else line = max(line, smoothstep(0.95, 1.35, distance(vec2(beside.b - 4.0, beside.a), s.ba)));
      }
      col = mix(col, vec3(0.34, 0.23, 0.17) * mix(light, vec3(1.0), 0.3), line * (nearSkin ? 0.45 : 0.72) * min(wide, 1.0));
    }
    // Warm interiors for Minglan, breathing jade light behind Xuanmo windows.
    if (pane) {
      vec2 street = floor(wpos.xz / 40.0);
      float lamp = step(room, ${LIT_ROOMS}.0 - 0.5);
      float which = floor(hash21(street * 2.3 + room * 5.1 + 7.5) * 23.99);
      // the rooms are painted upright; a window shows the middle of one
      vec2 at = vec2(paneAt.x, mix(0.78, 0.24, paneAt.y));
      vec3 inside = texture2D(uInteriors, (vec2(mod(which, 6.0), floor(which / 6.0)) + at) / vec2(6.0, 4.0)).rgb;
      float pulse = 0.92 + 0.08 * sin(uTime * 1.65 + which * 3.7);
      float detail = dot(inside, vec3(0.30, 0.59, 0.11));
      vec3 innerGlow = (vec3(0.03, 0.28, 0.39) + vec3(0.34, 1.05, 0.91) * detail) * pulse;
      vec3 window = mix(innerGlow, inside * 1.5 + vec3(0.16, 0.09, 0.02), sat);
      col = mix(col, mix(innerGlow, inside, sat) * 0.55, 0.22 * (1.0 - uNight));
      col = mix(col, window, lamp * uNight * 0.95);
    }

    // A fine violet contour separates rooflines from shadow and trees.
    if (sat < 0.98 && d < 130.0 && !grassBlade && !fish && !petal) {
      float wide = max(1.0, uRes.y / 900.0) * 1.1;
      vec4 held = unpackSurface(original);
      float mine = held.g < 0.0 ? -1.0 : floor(held.g + 0.04);
      bool plain = held.b < 1.5 && held.b > -1.5;
      float line = 0.0;
      for (int k = 0; k < 4; k++) {
        vec2 o = (k == 0 ? vec2(1.0, 0.0) : k == 1 ? vec2(-1.0, 0.0) : k == 2 ? vec2(0.0, 1.0) : vec2(0.0, -1.0)) * wide * px;
        vec4 beside = unpackSurface(textureLod(tScene, vUv + o, 0.0));
        float besideDepth = linDepth(textureLod(tDepth, vUv + o, 0.0).x);
        // (drawn on the nearer side of a step, so a thing is outlined on itself)
        line = max(line, smoothstep(0.04 + 0.03 * d, 0.08 + 0.06 * d, besideDepth - d));
        // (grass blades cross the ground everywhere: they are not outlined against it)
        if (beside.b > 1.5 && beside.b < 3.0) continue;
        float its = beside.g < 0.0 ? -1.0 : floor(beside.g + 0.04);
        if (its != mine && its < ${MAX_COLORS}.0) line = max(line, 0.8);
        if (plain && beside.b < 1.5 && beside.b > -1.5) line = max(line, smoothstep(0.7, 1.1, distance(beside.ba, held.ba)));
      }
      line *= (1.0 - sat) * (1.0 - smoothstep(50.0, 130.0, d));
      col = mix(col, PEN * mix(1.0, 0.55, uNight), line * 0.67);
    }

${waterGLSL}
    if (!figure && !fish && pigment != ${color('ink')} && uWildOccupationCount > 0 && sat > 0.0) {
      float occupation = 0.0;
      float fringe = vnoise(ppos.xz * 0.27) - 0.5;
      for (int i = 0; i < 12; i++) {
        if (i >= uWildOccupationCount) break;
        vec4 a = uWildOccupations[i];
        float edge = length(wpos.xz - a.xy) + fringe * min(3.0, a.z * 0.12);
        occupation = max(occupation, (1.0 - smoothstep(a.z * 0.78, a.z, edge)) * a.w);
      }
      if (occupation > 0.0) col = mix(col, domainWash(col), occupation * sat);
    }
    if (!figure && !fish && pigment != ${color('ink')} && uInkAreaCount > 0 && sat > 0.0) {
      float ink = 0.0;
      float fringe = (vnoise(ppos.xz*0.27)-0.5)*3.0;
      for (int i=0;i<12;i++) {
        if (i>=uInkAreaCount) break;
        float strength = uInkAreaStrength[i];
        float edge = length(wpos.xz-uInkAreas[i])+fringe+(1.0-strength)*${INFECTION_RADIUS}.0;
        ink=max(ink,strength*(1.0-smoothstep(${INFECTION_RADIUS-5}.0,${INFECTION_RADIUS+3}.0,edge)));
      }
      if (ink > 0.0) col = mix(col, domainWash(col) * vec3(0.81, 0.94, 1.0), ink * sat);
    }
    if (lantern) {
      float breathe = 0.06 * sin(1.7 * uTime + wpos.x * 0.4 + wpos.z * 0.27);
      col = mix(col, base, 0.38) + base * (0.21 + (0.79 + breathe) * uNight);
    }
    // aerial perspective: far things melt into blue-white haze
    vec3 haze = mix(horizonLight, ranges.rgb, ranges.w * outer);
    haze = mix(haze, aerial, cruise);
#ifdef PAINT_WATER
    if (submerged && ground && uOpenSea > 0.0) {
      float marine = uOpenSea * smoothstep(0.6, 5.0, waterDepth) * (1.0 - uFog * 0.8);
      haze = mix(haze, uHorizon * vec3(0.65,0.83,0.89), marine);
    }
#endif
    if (skySat < 1.0) haze = mix(domainWash(haze), haze, skySat);
    // In clear air a steep view crosses much less low haze than a grazing
    // view. Keep the full path for weather fog and the landscape edge fade.
    float horizontal = length(radial);
    float airDistance = mix(viewDistance, horizontal + 0.045 * viewDistance, cruise);
    float clearPath = mix(airDistance, 0.58 * horizontal + 0.30 * airDistance, uFlightMist);
    float depthInAir = max(0.0, clearPath - 35.0) * 0.00078
                     + max(0.0, airDistance - 35.0) * uFog * 0.012;
    float air = 1.0 - exp(-depthInAir);
    // Cooler foothills, then the horizon wash.
    float foothills = (1.0 - cruise) * smoothstep(6.0, 75.0, airDistance);
    vec3 valley = vValleyLight.rgb;
    col = mix(col, valley, foothills * (0.14 + 0.14 * uRainfall) * skySat * sat);
    // Retain dark foreground trunks. Separate receding stands with a cool
    // low mist that thins toward the sunlit tops of the crowns.
    if (crown || timber) {
      float woods = smoothstep(12.0, 49.0, airDistance) * (1.0 - smoothstep(90.0, 230.0, airDistance));
      float low = 1.0 - smoothstep(-2.0, 7.5, wpos.y - uInvView[3].y + 3.0 * (field - 0.5));
      // Do not lift the trunks all the way to the colour of the horizon.
      // Keep a cool shaded base below the warmer, open canopy.
      float veil = liveBark ? 0.035 + 0.072 * low : 0.09 + 0.21 * low;
      col = mix(col, valley, woods * veil * daylight * skySat * sat * (1.0 - cruise));
    }
    // Lift a cool wash behind the foreground trees. At long distances the
    // horizon can be nearly white; retain the facing of individual ridges
    // until the last band of terrain dissolves into the sky.
    if (ground && airDistance > 125.0 && airDistance < 2900.0 && wpos.y > 2.0 && cruise < 1.0 &&
        uFog < 1.0 && uOpenSea < 1.0 && skySat > 0.0 && sat > 0.0) {
      float ridge = smoothstep(125.0, 460.0, airDistance) * smoothstep(2.0, 25.0, wpos.y);
      ridge *= (1.0 - cruise) * (1.0 - uFog) * (1.0 - uOpenSea) * skySat * sat;
      // Broken descending folds change direction with the slope. Use the
      // existing broad pigment field for both erosion and bands of mist.
      vec2 creaseAt = ppos.xz * 0.032 + vec2(0.009, -0.014) * wpos.y + 0.67 * field;
      float fold = vnoise(creaseAt) - 0.5;
      float facet = dot(wn, uSun) + (field - 0.5) * 0.54 + fold * 0.27;
      vec3 blueSlope = mix(uShade, valley, 0.46) * vec3(0.8, 0.84, 0.97);
      vec3 sunSlope = mix(valley, uSunColor, 0.34 * daylight) * vec3(0.94, 0.96, 1.0);
      vec3 slope = mix(blueSlope, sunSlope, smoothstep(0.15, 0.88, facet));
      float mist = 1.0 - smoothstep(4.0, 62.0, wpos.y + 18.0 * (field - 0.5));
      if (alpine > 0.0) {
        // Snow stays paler than the rock that breaks it, so a far range keeps its faces.
        float sunny = smoothstep(0.05, 0.75, facet) * daylight;
        vec3 farRock = mix(mix(uShade, valley, 0.3) * vec3(0.70, 0.66, 0.80), uSunColor * vec3(0.70, 0.61, 0.58), sunny);
        vec3 farSnow = mix(mix(uShade, valley, 0.55) * vec3(0.94, 0.98, 1.06), uSunColor * vec3(0.97, 0.95, 0.94), sunny);
        slope = mix(slope, mix(farRock, farSnow, cover), alpine * 0.8 * max(barren, cover));
      }
      slope = mix(slope, haze, mist * 0.36 + cover * 0.10);
      haze = mix(haze, slope, ridge * (1.0 - smoothstep(1500.0, 2900.0, airDistance)) * 0.85);
    }
    // Only rays crossing the low cloud deck see wisps. Sample at the
    // crossing in world space so they drift independently of terrain LOD.
    float lowCloud = uFlightMist * vValleyLight.w * smoothstep(180.0, 250.0, altitude);
    if (lowCloud > 0.0 && rd.y < -0.01) {
      float crossing = (altitude - 180.0) / -rd.y;
      if (viewDistance > crossing) {
        float behind = smoothstep(0.0, 65.0, viewDistance - crossing);
        vec2 cloudAt = uInvView[3].xz + rd.xz * crossing - uDrift;
        float wisps = smoothstep(0.43, 0.71, fbm2(cloudAt * 0.003 + 5.3));
        col = mix(col, uHorizon, 0.58 * lowCloud * behind * wisps);
      }
    }
    // Beyond the landscape's readable layers, blend its outer edge into the sky.
    air = max(air, smoothstep(${TUNING.world.landscape.hazeStart.toFixed(1)}, ${TUNING.world.landscape.hazeEnd.toFixed(1)}, airDistance));
    col = mix(col, haze, clamp(air, 0.0, 1.0));
    if (uShadowOn > 0.5 && !uCheapPaint && !submerged && airDistance > 2.0 && uSun.y > 0.06) {
      float facing = smoothstep(-0.16, 0.95, dot(rd, uSun));
      float strength = (1.0 - cruise) * daylight * (1.0 - uOvercast) * smoothstep(0.06, 0.24, uSun.y)
                     * (1.0 - smoothstep(0.56, 0.92, uSun.y)) * skySat * sat;
      if (strength * facing > 0.01) {
        float reach = min(24.0, airDistance - 1.0);
        float lightPath = shaftLight(vpos / max(airDistance, 0.001), reach, fract(dot(pp, vec2(0.75488, 0.56984))));
        // Light shafts read most clearly against shaded bark, not a white sky.
        float contrast = (1.0 - 0.72 * lit) * (1.0 - air);
        float glow = lightPath * strength * facing * contrast * smoothstep(1.0, 19.0, reach);
        col += vec3(1.0, 0.83, 0.50) * glow * (0.205 + 0.11 * uFog);
      }
    }
#ifdef PAINT_WATER
    if (submerged && ground && !fish && !figure) {
      // Thin tidal shelves still catch a breaking wave. Keep the separate
      // depth fade for the deep-sea base below.
      seaVisibility = smoothstep(0.0, 0.024, waterDepth);
      if (openBed) paintAlpha = 0.90;
      // Seamlessly merge streamed seabed water into the analytic open-sea base color well
      // before the loaded chunk boundary so no rectangular edge ever appears on the ocean.
      if (uOpenSea > 0.0) {
        float deepBlend = max(smoothstep(3.0, 26.0, waterDepth), smoothstep(70.0, 240.0, d))
                        * smoothstep(0.3, 2.5, waterDepth) * uOpenSea;
        vec3 openBase = deepSeaBase(rd, altitude, horizonLight);
        if (skySat < 1.0) openBase = mix(domainWash(openBase), openBase, skySat);
        col = mix(col, openBase, deepBlend);
      }
    }
#endif
    // a rainbow stands in the rain between here and far hills, not on what is close by
    if (uRainbow > 0.0 && d > 60.0 && skySat > 0.0) col = withRainbow(col, rainbowOf(rd) * vec4(1.0, 1.0, 1.0, uRainbow * smoothstep(60.0, 300.0, d) * skySat));
  }
#endif
#if defined(PAINT_SKY) || defined(PAINT_WATER)
  if (seaVisibility > 0.0 && seaDistance > 0.0 && seaDistance < 30000.0) {
    vec2 at = uInvView[3].xz + rd.xz * seaDistance;
    vec2 lat = uInvViewLocal[3].xz + rd.xz * seaDistance;
    float shore = localShore(at, distantShore);
    float exposure = (1.0 - smoothstep(-5.0, 1.5, shore)) * seaVisibility;
    if (exposure > 0.0) {
      float footprint = seaDistance / (uRes.y * max(0.04, -rd.y));
      vec3 paintedSea = oceanPaint(col, lat, rd, footprint, shore);
      if (skySat < 1.0) paintedSea = mix(domainWash(paintedSea), paintedSea, skySat);
      col = mix(col, paintedSea,
                exposure * (1.0 - 0.85 * uFog) * (1.0 - smoothstep(14000.0, 30000.0, seaDistance)));
    }
  }
  // Keep the rim and the narrow trough visible over sunlit coastal breakers.
  if (contactRing.x + contactRing.y > 0.0) {
    vec3 tip = mix(vec3(0.84, 0.98, 0.97), vec3(0.40, 0.62, 0.79), uNight);
    col = mix(col * (1.0 - contactRing.y), mix(domainWash(tip), tip, contactRing.z), contactRing.x);
  }
#endif
  // a faint canvas grain so flat colour reads as paint
  col *= 0.985 + 0.03 * vnoise(pp * 0.7);
  gl_FragColor = vec4(col, paintAlpha);
}`;
