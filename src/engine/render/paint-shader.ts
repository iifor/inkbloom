// The paint pass's shader: one full-screen pass that reads the G-buffer (see ink-material.ts)
// and depth and paints the frame (see renderer.ts for the look). The sky and the water come in
// as chunks from sky-paint.ts and water-paint.ts.
import { MAX_COLORS, PALETTE, color } from '@/content/palette';
import { INFECTION_RADIUS } from '@/world/infection';
import { TUNING } from '@/content/tuning';
import { BANK_HEIGHT, WATER_LEVEL } from '@/world/wilderness/generator';
import { snowHabitatGLSL, wildernessDrainGLSL } from './ink-material';
import { LAMP_COUNT, LAMP_REACH, LIT_ROOMS } from './lamps';
import { surfaceLayer } from './painted-textures';
import { skyGLSL } from './sky-paint';
import {
  OWN_ARMS,
  oceanGLSL,
  mirrorGLSL,
  rainRingsGLSL,
  riverGLSL,
  wakeGLSL,
  waterGLSL,
} from './water-paint';

/** Flower seas the paint pass washes in at once (the nearest). */
export const SEA_SLOTS = 6;
/** Azimuth samples of the real shoreline around a coastal observer. */
export const SEA_DIRECTIONS = 16;
export const COAST_SAMPLES = 9;
export const COAST_STEP = 512;

/** Cells on a side of the value-noise lattice (see makeNoise); the pattern repeats this often. */
export const NOISE_SIZE = 256;
/** The brush's colours come first in the palette; walls and doors are painted in them. */
const PAINTABLE_COUNT = PALETTE.findIndex((c) => !c.paintable);

/** A full-screen quad, for this pass and the ones after it. */
export const postVert = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

export const postFrag = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform vec2 uRes;
uniform float uNear;
uniform float uFar;
uniform float uReversedDepth;
uniform sampler2D uNoise;
uniform sampler2D uRivers;
uniform vec4 uRiverGrid;
uniform float uAspect;
uniform vec3 uColors[${MAX_COLORS}];
uniform float uSolid[${MAX_COLORS}];
uniform float uTexture[${MAX_COLORS}];
uniform mat4 uInvProj;
uniform mat4 uInvView;
uniform mat4 uInvViewLocal;
uniform vec2 uOrigin;
uniform float uPlanetBend;
uniform float uOpenSea;
uniform vec2 uCoastCentre;
uniform float uLocalShore[${COAST_SAMPLES ** 2}];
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
uniform int uGlass;
uniform int uWater;
uniform bool uWildWater;
uniform sampler2D uWakeField;
uniform vec3 uWakeBounds;
uniform bool uHasWakes;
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
uniform float uSkySat;
uniform float uGloom;
uniform vec2 uInkAreas[12];
uniform float uInkAreaStrength[12];
uniform int uInkAreaCount;
uniform vec4 uWildOccupations[12];
uniform int uWildOccupationCount;
uniform float uTime;
${wildernessDrainGLSL}

float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 hash22(vec2 p) { return vec2(hash21(p), hash21(p + 17.31)); }
/** Value noise: random values on a unit lattice, blended with smoothstep weights. The lattice
 * is a small texture of random values, so the GPU's own bilinear filter does the four-corner
 * blend in one read (the smoothed fraction picks where between the texel centres it reads). */
float vnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return texture2D(uNoise, (i + f + 0.5) / ${NOISE_SIZE}.0).r;
}
${riverGLSL}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.48; }
  return v;
}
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
vec3 paletteColor(float code) { return uColors[indexOf(code)]; }
float solidOf(float code) { return uSolid[indexOf(code)]; }
float textureOf(float code) { return uTexture[indexOf(code)]; }
/** 0 unchanged by the seasons, 1 meadow (ground, grass), 2 broadleaf crowns. */
float seasonKindOf(float code) { return uSeasonKind[indexOf(code)]; }
/** target, taking most of c's lightness, so dark woods stay darker than sunny meadows. */
vec3 atLightness(vec3 target, vec3 c) {
  float l = dot(c, vec3(0.3, 0.59, 0.11)) / max(dot(target, vec3(0.3, 0.59, 0.11)), 0.01);
  return target * mix(1.0, l, 0.7);
}
/** A plant colour at this time of year (content/seasons.ts). Each place runs a little ahead of
 * or behind the calendar, so woods turn patch by patch; some take the season's other colour. */
vec3 seasonal(vec3 c, float kind, vec2 xz) {
  if (kind < 0.5) return c;
  float p = fract(uYear - 0.125 + (vnoise(xz * 0.03) - 0.5) * 2.0 * uStagger) * 4.0;
  int a = int(floor(p));
  int b = a == 3 ? 0 : a + 1;
  float t = smoothstep(0.0, 1.0, fract(p));
  float pick = vnoise(xz * 0.17 + 31.0);
  vec3 ca = c, cb = c;
  for (int k = 0; k < 4; k++) {
    vec4 key = kind < 1.5 ? uMeadow[k] : uLeaf[k];
    vec3 rgb = key.rgb;
    if (kind > 1.5) rgb = mix(rgb, uLeafAlt[k].rgb, step(1.0 - uLeafAlt[k].a, pick));
    vec3 look = mix(c, atLightness(rgb, c), key.a);
    if (k == a) ca = look;
    if (k == b) cb = look;
  }
  return mix(ca, cb, t);
}
/**
 * Brush dabs: a cellular pattern where each cell is one stroke of paint with its own random
 * value (-0.5..0.5). Neighbouring strokes blend softly where they meet, like wet paint.
 */
float dabs(vec2 p) {
  vec2 ci = floor(p);
  vec2 cf = fract(p);
  float best = 9.0, second = 9.0, id = 0.0, id2 = 0.0;
  for (int j = -1; j <= 1; j++)
    for (int i = -1; i <= 1; i++) {
      vec2 o = vec2(float(i), float(j));
      vec2 r = o + hash22(ci + o) * 0.85 - cf;
      float dd = dot(r, r);
      float v = hash21(ci + o + 3.7);
      if (dd < best) { second = best; id2 = id; best = dd; id = v; }
      else if (dd < second) { second = dd; id2 = v; }
    }
  float blend = 0.5 * (1.0 - smoothstep(0.0, 0.3, sqrt(second) - sqrt(best)));
  return mix(id, id2, blend) - 0.5;
}
float satOf(float code) { return clamp(fract(code + 0.0005) / 0.9, 0.0, 1.0); }
vec3 greyOf(vec3 c) { return vec3(dot(c, vec3(0.3, 0.59, 0.11))) * vec3(0.97, 0.98, 1.0); }
/** The page under this pixel (set in main before anything is drained): the pen hatching here
 * (1 bare paper .. 0 a line), the paper's grain, and how heavily this part of the picture is
 * drawn (the sky is drawn lightly). */
float pageHatch = 1.0;
float pageGrain = 0.0;
float pageWeight = 1.0;
const vec3 PEN = vec3(0.26, 0.17, 0.12);
/**
 * A drained colour: the same picture as a page of an unpainted comic. Warm paper, a thin wash
 * for its tones, pen hatching where it is dark (denser the darker, solid ink in the deepest
 * shade), all in sepia. Painting a place lays its colours over this drawing.
 */
vec3 drainedOf(vec3 c) {
  float dark = (1.0 - dot(c, vec3(0.3, 0.59, 0.11))) * pageWeight;
  // (kept under the brightness that glows, or a sunlit street would bloom to white)
  vec3 paper = vec3(0.86, 0.8, 0.69) * (1.0 + pageGrain * 0.5) * mix(1.0, 0.7, smoothstep(0.12, 0.8, dark));
  float ink = (1.0 - pageHatch) * smoothstep(0.26, 0.6, dark) * 1.5 + smoothstep(0.78, 0.95, dark) * 0.7;
  return mix(paper, PEN, clamp(ink, 0.0, 1.0));
}
/** Drained, as the light allows: by day the pen drawing on its paper; by night a dark grey that
 * takes the moonlight's blue, instead of a page that glows in the dark. */
vec3 drainedAt(vec3 c) {
  vec3 night = greyOf(c) * vec3(0.8, 0.92, 1.25) + vec3(0.012, 0.02, 0.05);
  return mix(drainedOf(c), night, uNight);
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
  float edge = max(abs(grid.x - 4.0), abs(grid.y - 4.0));
  return mix(shore, fallback, smoothstep(3.5, 4.0, edge));
}

vec3 deepSeaBase(vec3 rd, float altitude) {
  float horizon = -sqrt(4.0 * max(0.0, altitude) * uPlanetBend);
  vec3 sea = uHorizon * mix(vec3(0.28, 0.54, 0.68), vec3(0.62, 0.80, 0.88),
                            smoothstep(horizon - 0.14, horizon, rd.y));
  return mix(sea, horizonOf(rd), uFog * 0.8);
}

${oceanGLSL}

void main() {
  vec2 px = 1.0 / uRes;
  vec4 s = texture2D(tScene, vUv);
  if (s.r >= 3.0) {
    vec3 pigment = mix(paletteColor(s.g), vec3(1.0), 0.16);
    gl_FragColor = vec4(pigment * (1.02 + 0.20 * (s.r - 3.0)), 0.90);
    return;
  }
  float raw = texture2D(tDepth, vUv).x;
  // (what the G-buffer held, before it is read apart below: the pen's outlines compare it)
  vec4 held = unpackSurface(s);
  float d = linDepth(raw);
  bool sky = uReversedDepth > 0.5 ? raw <= 0.0 : raw >= 1.0;
  vec2 pp = gl_FragCoord.xy;
  // the view ray through this pixel, then out along it to the linear depth: unprojecting the
  // stored depth instead would round far off, and the brushwork keyed to world positions
  // would swim on distant houses
  vec4 cn = uInvProj * vec4(vUv * 2.0 - 1.0, -1.0, 1.0);
  vec3 ray = cn.xyz / cn.w;
  vec3 vpos = sky ? ray : ray * (d / -ray.z);
  vec3 rd = normalize(mat3(uInvView) * normalize(vpos));
  float skySat = uSkySat * (1.0 - uGloom);
  float altitude = uInvView[3].y - (${WATER_LEVEL});
  float cruise = uPlanetBend > 0.0 ? smoothstep(550.0, 1800.0, altitude) : 0.0;
  vec3 aerial = horizonOf(rd);
  float seaDistance = 0.0;
  float seaVisibility = 0.0;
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
    vec3 sea = mix(vec3(0.17,0.39,0.51), vec3(0.38,0.57,0.60), shore);
    vec3 land = mix(vec3(0.27,0.46,0.21), vec3(0.60,0.57,0.38), smoothstep(0.25,0.76,survey.g));
    land = mix(land, mix(vec3(0.70,0.52,0.32), vec3(0.48,0.33,0.23), smoothstep(0.30,0.85,survey.g)), uDryClimate);
    land = mix(land, vec3(0.83,0.86,0.81), uFreshSnow);
    float dry = smoothstep(0.47,0.53,shore) * smoothstep(0.23,0.26,survey.g);
    vec3 surface = mix(sea, land, dry) * mix(uShade,uSunColor,0.65);
    float reach = 1.0 - smoothstep(14000.0, 42000.0, length(offset));
    // In high flight, keep distant continents as a soft misty silhouette instead of muddy blocks.
    aerial = mix(aerial, surface, reach * mix(0.45, 0.28, uFlightMist) * (1.0 - 0.7 * uFog));
  }
  vec3 col;
  float paintAlpha = 1.0;
  if (sky) {
    // The sky is already soft gradients and painted clouds: skip the heavy Kuwahara filter in brush-pass.
    paintAlpha = 0.90;
    // the page here (see drainedOf): the sky is hatched only lightly, by where one looks
    vec2 skyAt = rd.xz / (abs(rd.y) + 0.4) * 1.3;
    pageHatch = tileOf(${surfaceLayer('hatching')}, skyAt) + 0.5;
    pageGrain = tileOf(${surfaceLayer('paper')}, skyAt * 1.7);
    pageWeight = 0.8;
    vec3 painted = skyPaint(rd);
    vec4 ranges = farRanges(rd);
    painted = mix(painted, ranges.rgb, ranges.w * (1.0 - uNight * 0.5) * (1.0 - seaward));
    if (seaward > 0.0) {
      float altitude = max(0.0, uInvView[3].y - (${WATER_LEVEL}));
      float horizon = -sqrt(4.0 * altitude * uPlanetBend);
      float ocean = 1.0 - smoothstep(horizon - 0.001, horizon + 0.001, rd.y);
      painted = mix(painted, deepSeaBase(rd, altitude), ocean * seaward);
    }
    if (rd.y < 0.0) painted = mix(painted, aerial, cruise * smoothstep(0.0,0.12,-rd.y));
    if (uRainbow > 0.0) painted = withRainbow(painted, rainbowOf(rd) * vec4(1.0, 1.0, 1.0, uRainbow));
    // drained: an overcast grey version of the same sky
    col = mix(drainedAt(painted), painted, skySat);
    seaVisibility = max(seaward, cruise);
  } else {
    vec3 lpos = (uInvViewLocal * vec4(vpos, 1.0)).xyz;
    vec2 radial = (mat3(uInvView) * vpos).xz;
    lpos.y += dot(radial, radial) * uPlanetBend;
    vec3 wpos = lpos + vec3(uOrigin.x, 0.0, uOrigin.y);
    // the swimmer's own arms under the surface waver as the water moves over them: read the
    // frame a little to one side, where that is still the arm (not the lake behind it)
    if (uWildWater && d < ${OWN_ARMS.toFixed(1)} && wpos.y < ${WATER_LEVEL}) {
      vec2 wob = vec2(sin(vUv.y * 90.0 + uTime * 3.1), cos(vUv.x * 70.0 + uTime * 2.3)) * 0.0035;
      wob *= smoothstep(0.0, 0.04, ${WATER_LEVEL} - wpos.y);
      if (linDepth(texture2D(tDepth, vUv + wob).x) < ${OWN_ARMS.toFixed(1)}) s = texture2D(tScene, vUv + wob);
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
    bool tilled = abs(s.b) <= 1.0 && s.a > 2.5;
    if (tilled) s.a -= 4.0;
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
    bool grassBlade = s.b > 1.5;
    vec3 wn = (grassBlade || fish) ? vec3(0.0, 1.0, 0.0) : normalize(mat3(uInvView) * nView);
    if (grassBlade) paintAlpha = 0.75 * s.a;
    bool ground = s.g < 0.0;
    bool petal = s.g >= ${MAX_COLORS}.0;
    // A drained index lies exactly on an integer. Interpolation followed by
    // half-float storage can round it down one ULP, into the previous pigment.
    // Ordinary saturation occupies only the lower 0.90 of each palette slot.
    if (!ground && !petal && fract(s.g) > 0.96) s.g = ceil(s.g);
    bool meadowPetal = s.g >= ${2 * MAX_COLORS}.0;
    float petalWash = fract(s.g);
    if (petal) s.g = floor(s.g) - (meadowPetal ? ${2 * MAX_COLORS}.0 : ${MAX_COLORS}.0) + 0.9;
    float meadow = clamp(-1.0 - s.g, 0.0, 1.0);
    float sat = (ground || meadowPetal || propPaint) ? derivedSat(wpos) * uSceneSat : satOf(s.g);
    if (ground) s.g = float(uGrass);
    float tex = fish ? 0.0 : textureOf(s.g);
    float seasonKind = seasonKindOf(s.g);
    vec3 base = seasonal(propPaint ? albedo : paletteColor(s.g), seasonKind, lpos.xz);
    int pigment = indexOf(s.g);
    bool skinPigment = pigment == ${color('skinLight')} || pigment == ${color('skinWarm')} || pigment == ${color('skinDeep')};
    if (figure && skinPigment) tex = 0.0;
    if (authored) {
      base = albedo;
      tex = 0.0;
    } else if (figure && !skinPigment) {
      // Clothes use sun-faded pigments and warm paper whites. Palette/save data
      // remains unchanged; the environment keeps its existing painted colours.
      float luminance = dot(base, vec3(0.3, 0.59, 0.11));
      base = mix(base, vec3(luminance) * vec3(1.04, 1.01, 0.94), 0.16);
      base = mix(base, vec3(0.90, 0.83, 0.69), 0.055);
      tex *= 0.55;
    }
    // At first-person distance the skin needs a broad warm shading ramp; the
    // world's cel-shadow threshold otherwise turns small joints into purple blocks.
    bool nearSkin = figure && d < 0.85 && (pigment == ${color('skinLight')} || pigment == ${color('skinWarm')} || pigment == ${color('skinDeep')});
    bool cedar = pigment == uCedar;
    bool crown = cedar || seasonKind > 1.5;

    // brush texture, anchored to the world (held tools ride with the camera: keep them clean)
    vec3 an = abs(wn);
    vec2 bp = an.y > max(an.x, an.z) ? lpos.xz : (an.x > an.z ? lpos.zy : lpos.xy);
    // A continuous oblique projection keeps brush marks intact across rounded boughs.
    if (crown) bp = vec2(lpos.x + 0.51 * lpos.z, lpos.y - 0.63 * lpos.z);
    if (boat) bp = boatAt;
    float near = (ground || grassBlade || crown) ? 1.0 : smoothstep(1.5, 3.0, d);
    float big = fbm2(bp * 0.18);
    float leaf = fbm3(bp * 1.3 + 7.0);
    float stroke = vnoise(vec2(bp.x * 2.5, bp.y * 0.6));
    // The painted tiles. Every surface takes the dry brush; built things also wear the tile of
    // what they are made of, laid along the surface: roofs in rows up the slope, walls and
    // doors upright, paving and decks flat. Both are read here, once for every pixel and
    // outside any branch, so the GPU can tell how far apart its samples lie.
    bool built = !figure && !petal && !ground && !grassBlade && !fish;
    float across = an.x > an.z ? lpos.z : lpos.x;
    bool roof = built && (pigment == ${color('clayTile')} || pigment == ${color('slateTile')}) && wn.y > 0.15;
    bool wall = built && (pigment < ${PAINTABLE_COUNT} || pigment == ${color('limewash')}) && an.y < 0.6;
    bool paving = built && pigment == ${color('stone')} && wn.y > 0.8;
    bool deck = !tilled && built && (pigment == ${color('bark')} || pigment == ${color('brown')}) && (boat || wn.y > 0.75);
    bool joinery = !tilled && built && pigment == ${color('brown')} && an.y < 0.7;
    bool boulder = built && pigment == ${color('rock')};
    int tile = 0;
    vec2 tileAt = vec2(0.0);
    float tileOn = 1.0;
    if (roof) {
      tile = pigment == ${color('clayTile')} ? ${surfaceLayer('roof_clay')} : ${surfaceLayer('roof_slate')};
      // rows climb the slope (a flat roof is laid like a floor)
      tileAt = wn.y > 0.93 ? lpos.xz / 3.0 : vec2(across, -lpos.y / max(sqrt(1.0 - wn.y * wn.y), 0.35)) / 3.0;
    } else if (wall) { tile = ${surfaceLayer('plaster')}; tileAt = vec2(across, -lpos.y) / 3.2; }
    else if (paving) { tile = ${surfaceLayer('paving')}; tileAt = lpos.xz / 3.4; }
    // (bridges run east and west, so their planks lie along z)
    else if (deck) { tile = ${surfaceLayer('timber')}; tileAt = lpos.xz / 2.4; }
    else if (joinery) { tile = ${surfaceLayer('timber')}; tileAt = vec2(across, -lpos.y) / 2.4; }
    else if (boulder) { tile = ${surfaceLayer('stone')}; tileAt = bp / 2.8; }
    else if (tilled) { tile = ${surfaceLayer('tilled')}; tileAt = lpos.xz / 3.7; }
    else tileOn = 0.0;
    if (boat) tileAt = boatAt / 2.4;
    float laid = tileOf(tile, tileAt) * tileOn;
    if (tilled) base *= 1.0 + laid * 1.6;
    float brush = fish ? 0.0 : tileOf(${surfaceLayer('drybrush')}, bp / 2.7);
    // the page here (see drainedOf): hatching and paper lie on the surfaces, like the brush
    pageHatch = tileOf(${surfaceLayer('hatching')}, bp / 2.4) + 0.5;
    pageGrain = tileOf(${surfaceLayer('paper')}, bp / 1.9);
    // far off the drawing thins to bare paper, as the far side of a sketch is left unfinished
    // (its tones alone, without their hatching, turn to mud in the haze)
    pageWeight = mix(1.0, 0.45, smoothstep(35.0, 150.0, d));

    // Overlapping rows of hand-laid tiles, each its own tone, dark where one laps the next.
    // Far off the rows settle into a single wash, with no shimmer.
    if (roof) {
      float joint = smoothstep(-0.1, -0.28, laid);
      base *= 1.0 + laid * 1.5;
      // patches of faded and darker tiles that still read from across the street
      float patchy = fbm2(lpos.xz * 0.6 + across * 0.3);
      base *= 0.86 + 0.28 * patchy;
      base = mix(base, vec3(dot(base, vec3(0.3, 0.59, 0.11))) * vec3(1.05, 1.0, 0.93), 0.22);
      // old roofs carry moss in patches, thickest where the tiles lap
      float moss = smoothstep(0.55, 0.72, fbm2(lpos.xz * 0.4 + 7.0) + laid * 0.6);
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
      base = mix(vec3(dot(base, vec3(0.3, 0.59, 0.11))) * vec3(1.04, 1.0, 0.92), base, 0.64);
      base = mix(base, paletteColor(${color('limewash')}.0), 0.12);
    }
    // Bark in long broken strokes up the trunk, cooler and a little mossy in the furrows
    if (!boat && !figure && pigment == ${color('bark')} && an.y < 0.7) {
      float furrow = vnoise(vec2(across * 9.0, wpos.y * 0.9)) * 0.65 + vnoise(vec2(across * 23.0, wpos.y * 2.1)) * 0.35;
      base *= 1.0 + (furrow - 0.5) * 0.4 * near;
      base = mix(base, base * vec3(0.82, 0.98, 0.86), smoothstep(0.55, 0.3, furrow) * 0.6 * near);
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
      vec2 q = lpos.xz * 3.4;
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
      float grit = vnoise(lpos.xz * 11.0) * 0.6 + vnoise(lpos.xz * 27.0) * 0.4;
      base *= 1.0 + ((grit - 0.5) * 0.16 * (1.0 - smoothstep(4.0, 25.0, d)) + (big - 0.5) * 0.22) * near;
      base = mix(base, base * vec3(0.8, 0.76, 0.7), smoothstep(0.58, 0.75, big + (leaf - 0.5) * 0.5) * 0.45);
    }
    // Wood (decks and boards laid flat, doors and posts upright): grain along the plank, each
    // plank its own tone, the odd knot; grey where the weather gets at it
    if (deck || joinery) {
      base *= 1.0 + laid * 1.5;
      base = mix(base, vec3(dot(base, vec3(0.3, 0.59, 0.11))) * vec3(1.0, 0.98, 0.95), 0.18 + 0.2 * (big - 0.5));
    }
    // Stone (boulders, cairns, rims, old walls): broken into planes by the brush, pale lichen
    // on the faces that catch the rain, and dark cracks; both fade out with distance
    if (boulder) {
      base *= 1.0 + laid * 0.6 * near;
      float lichen = smoothstep(0.66, 0.74, vnoise(bp * 2.6 + 4.0) + 0.25 * wn.y + (leaf - 0.5) * 0.3);
      base = mix(base, mix(base, vec3(0.86, 0.87, 0.78), 0.45), lichen * 0.4 * near);
      // fine cracks, broken into short runs rather than one line wandering over the stone
      float crack = 1.0 - smoothstep(0.0, 0.018, abs(vnoise(bp * 3.4 + 11.0) - 0.5));
      crack *= smoothstep(0.55, 0.7, vnoise(bp * 1.3 + 2.0));
      base *= 1.0 - 0.2 * crack * near * (1.0 - smoothstep(4.0, 20.0, d));
    }
    // where meadow ground gets steep, bare rock shows through, with a ragged painted edge
    if (grassBlade) {
      // Keep the base of a leaf in the shade and let its lit edge separate from the soil
      // even at noon, when both are otherwise on the sunlit end of the lighting ramp.
      base *= mix(0.69, 0.94, smoothstep(0.25, 0.95, s.r));
      tex *= 0.48;
    } else if (indexOf(s.g) == uGrass) {
      float steep = 1.0 - smoothstep(0.62, 0.74, wn.y + (big - 0.5) * 0.18 + (leaf - 0.5) * 0.08);
      base = mix(base, paletteColor(float(uRock)), steep);
      tex = mix(tex, 0.7, steep);
      // the meadow floor is mostly seen between the grass, down in its shade
      base *= mix(0.78, 1.0, steep);
      if (ground) {
        // Anchor the transition to the actual shore. Painted variation breaks up the
        // tideline without shifting either the water surface or the player's footing.
        float bank = wpos.y - (${WATER_LEVEL}) + (big - 0.5) * 0.38 + (leaf - 0.5) * 0.13;
        meadow *= smoothstep(0.0, ${BANK_HEIGHT}, bank);
        vec3 sand = paletteColor(float(uSand)) * mix(0.78, 1.0, smoothstep(-0.15, 0.45, bank));
        float drySoil = uDryClimate * smoothstep(0.25, 2.0, bank);
        sand *= mix(vec3(1.0), dryEarth, drySoil);
        sand = mix(sand, paletteColor(float(uRock)) * vec3(1.05,0.88,0.74), steep * drySoil);
        base = mix(sand, base, meadow);
        tex = mix(textureOf(float(uSand)), tex, meadow);
      }
    }
    // a flower sea: close by its flowers stand on their own over the meadow; further off they
    // melt into a broken wash of their colour (the same lobed edge as groves.ts patchMask)
    float cover = groundSnow(wpos);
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
    // snow lies on what faces up wherever the day's mean temperature is below freezing (colder
    // higher up), in patches at first, then over everything
    if (!fish && cover > 0.0 && indexOf(s.g) != uWater && indexOf(s.g) != uGlass) {
      float lie = 0.55 * wn.y + 0.45 * big + (leaf - 0.5) * 0.1;
      float th = mix(1.15, 0.3, cover);
      float snow = smoothstep(th, th + 0.06, lie) * near;
      base = mix(base, paletteColor(float(uSnow)), snow);
      tex = mix(tex, 0.3, snow);
    }
    // hoar frost: a pale rime on what faces up, in a fine broken film; it lasts in the shade
    // after the sunlit ground has thawed
    if (uFrost > 0.0 && !fish && indexOf(s.g) != uWater && indexOf(s.g) != uGlass) {
      float sunny = smoothstep(-0.1, 0.4, s.r * 2.0 - 1.0);
      float rime = uFrost * mix(1.0, 0.3, sunny) * (1.0 - cover) * smoothstep(0.25, 0.7, wn.y);
      rime *= smoothstep(0.25, 0.6, leaf + (big - 0.5) * 0.6) * (crown ? 0.55 : 1.0);
      base = mix(base, paletteColor(float(uSnow)) * vec3(0.93, 0.97, 1.04), rime * 0.75 * near);
      tex = mix(tex, 0.35, rime);
    }
    // rain darkens what faces the sky; on paving and bare earth it pools in puddles that
    // mirror the sky (drawn in once the light is worked out)
    float puddle = 0.0;
    if (!fish && uWet > 0.0 && indexOf(s.g) != uWater && indexOf(s.g) != uGlass) {
      float soaked = uWet * smoothstep(0.3, 0.8, wn.y) * (1.0 - cover);
      base *= 1.0 - 0.24 * soaked;
      float bare = ground ? 1.0 - meadow : (seasonKindOf(s.g) < 0.5 ? 1.0 : 0.0);
      if (!petal) puddle = bare * soaked * smoothstep(0.96, 0.99, wn.y) * smoothstep(0.55, 0.65, big + (leaf - 0.5) * 0.15) * near;
    }
    float grazing = smoothstep(0.08, 0.36, abs(dot(wn, rd)));
    float mott = ((big - 0.5) * 0.26 + (leaf - 0.5) * (ground ? 0.22 * grazing : 0.35)) * tex + (stroke - 0.5) * 0.05;
    // and the dry brush over everything: strongest in leaves and grass, faint on cloth
    mott += brush * (figure ? 0.04 : ground ? mix(0.16, 0.34, tex) * mix(0.45, 1.0, grazing) : mix(0.22, 0.5, tex));
    // Open ground is laid in with a broad brush: big strokes a stride or two across, each a
    // little lighter or darker and leaning warm or cool, so a meadow or a path is worked paint
    // like the sky and the trees round it and never one flat field of colour.
    float broadBrush = fish || figure ? 0.0 : tileOf(${surfaceLayer('drybrush')}, bp / 9.5 + 0.31);
    float open = (ground || grassBlade || pigment == ${color('sand')}) ? 1.0 : 0.35 * tex;
    mott += broadBrush * (ground ? 0.55 : 1.0) * open;
    if (ground) mott = clamp(mott, -0.26, 0.20);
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
        vec3 brush = texture2D(uCanopyBrush, bp * 0.41 + big * 0.12).rgb;
        vec3 sideBrush = texture2D(uCanopyBrush, vec2(lpos.z - 0.45 * lpos.x, lpos.y + 0.65 * lpos.x) * 0.41).rgb;
        vec3 topBrush = texture2D(uCanopyBrush, vec2(lpos.x + 0.3 * lpos.y, lpos.z + 0.2 * lpos.y) * 0.41).rgb;
        vec3 facing = abs(vec3(dot(wn, vec3(-0.39, 0.48, 0.78)), dot(wn, vec3(0.78, -0.51, 0.35)), dot(wn, vec3(-0.28, 0.94, -0.19))));
        facing = pow(facing, vec3(6.0));
        brush = (brush * facing.x + sideBrush * facing.y + topBrush * facing.z) / (facing.x + facing.y + facing.z + 1e-4);
        dab = (cedar ? brush.g : brush.r) - 0.45;
        canopyWash = (brush.b - 0.46) * dabFade;
      }
      #ifndef CHEAP
      // (the low quality setting leaves the ground's dabs out: a cell search per pixel)
      else dab = dabs(bp * 1.7);
      #endif
    }
    base *= 1.0 + dab * 0.16 * dabFade;
    // big fields of colour across meadows and hills: warm yellow-green here, cool blue-green there
    float field = fbm2(lpos.xz * 0.011 + 3.0);
    vec3 warm = base * vec3(1.12, 1.07, 0.8);
    // (in grass and leaves the cool fields are also deeper: emerald against the sunny yellow-green)
    vec3 cool = base * mix(vec3(0.88, 0.99, 1.06), vec3(0.78, 0.93, 0.92), smoothstep(0.5, 1.0, tex));
    // (on smooth things too, a little: no surface in a painting is one flat colour)
    float fieldAmt = figure ? tex : max(tex, 0.4);
    base = mix(base, mix(cool, warm, smoothstep(0.32, 0.68, field)), fieldAmt * near);
    // sunlit dapples in foliage turn yellow-green (gentler on open ground to avoid blown-out hotspots)
    base = mix(base, base * vec3(1.14, 1.11, 0.82), tex * smoothstep(0.58, 0.78, leaf) * (ground ? 0.28 : 0.55) * near);

    // Close-range tactile micro-detail & sun-directional relief on ground and boulders (10-30 cm scale):
    // fades smoothly at grazing angles so forward-looking ground stays silky and noise-free.
    float microRelief = 0.0;
    if ((ground || boulder) && d < 24.0) {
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

    // Light, in the steps of a painted cel: shade, the thing's own colour in the light, and
    // full sun on what faces it squarely. The edge between shade and light is firm, and broken
    // by the brush, as a painter leaves it.
    float ndl = s.r * 2.0 - 1.0;
    // each dab catches the light a little differently, so a crown reads as many clumps
    float turned = ndl + (leaf - 0.5) * (ground ? 0.16 * grazing : 0.25) * tex + dab * 0.55 * dabFade
                 + brush * (figure ? 0.08 : ground ? 0.28 * mix(0.45, 1.0, grazing) : 0.45)
                 + microRelief * (boulder ? 0.48 : 0.22);
    // (meadows keep a soft turn: a blade from its shaded foot to its lit tip, and the ground
    // under it over the roll of a hill, so the two stay in step when the sun is low)
    float lit = ground ? smoothstep(-0.18, 0.45, turned) : (grassBlade ? smoothstep(-0.12, 0.38, turned) : smoothstep(0.0, 0.15, turned));
    // (a person's shade keeps a slightly softer edge: the shadow of an arm across a chest is
    // only a few of the shadow map's steps wide, and a hard edge would show them)
    if (figure || boat) lit = smoothstep(-0.12, 0.36, turned);
    if (authored) lit = mix(0.22, 0.98, smoothstep(-0.72, 0.78, turned));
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
    // shade is the sky's blue leaning to violet, and deeper by day than the fill light alone
    float byDay = 1.0 - 0.6 * uNight;
    vec3 shadowTint = uShade * mix(vec3(1.0), vec3(0.82, 0.79, 0.96), byDay) * mix(0.9, 1.08, 0.5 + 0.5 * wn.y);
    // leaves and grass go deeper and blue-green in shade
    shadowTint = mix(shadowTint, uShade * mix(vec3(0.76, 0.88, 0.8), vec3(0.52, 0.8, 0.78), byDay), tex * 0.7);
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
    if (uCloudShade > 0.0) {
      float cs = fbm2((lpos.xz - uDrift) * 0.006 + 11.0);
      float cthr = mix(0.6, 0.36, uCloud);
      light = mix(light, shadowTint, smoothstep(cthr, cthr + 0.06, cs) * uCloudShade * 0.7);
    }

    // soft contact shadow where surfaces meet (a few depth taps around the pixel)
    float ao = 1.0;
    if (d < 75.0) {
      float rpx = clamp(18.0 / max(d, 0.5), 1.5, 32.0) * uRes.y / 900.0;
      float occ = 0.0;
      // (the low quality setting, CHEAP, takes fewer taps: one ring of four, half-way out)
      #ifdef CHEAP
      const int AO_TAPS = 4;
      #else
      const int AO_TAPS = 6;
      #endif
      float spin = fract(52.9829189 * fract(dot(pp, vec2(0.06711056, 0.00583715)))) * 1.0472;
      for (int k = 0; k < AO_TAPS; k++) {
        #ifdef CHEAP
        float a = float(k) * 1.571 + spin * 1.5;
        vec2 o = vec2(cos(a), sin(a)) * rpx * 0.75;
        #else
        float a = float(k) * 1.0472 + spin;
        vec2 o = vec2(cos(a), sin(a)) * rpx * (0.52 + 0.48 * float(k / 3));
        #endif
        float dk = linDepth(texture2D(tDepth, vUv + o * px).x);
        float diff = d - dk;
        occ += smoothstep(0.025, 0.38, diff) * (1.0 - smoothstep(0.85, 2.6, diff));
      }
      ao = 1.0 - (occ / float(AO_TAPS)) * 0.52 * (1.0 - smoothstep(55.0, 75.0, d));
    }

    vec3 aoTint = mix(vec3(0.88, 0.91, 1.0), vec3(1.0), ao);
    vec3 painted = base * light * ao * aoTint;
    // at night the lit windows shine on the walls and the street round them: warm lamplight,
    // falling off within a few strides, and only where the street has its colour back
    if (uNight > 0.01 && sat > 0.01) {
      float lampLight = 0.0;
      for (int i = 0; i < ${LAMP_COUNT}; i++) {
        vec4 lampAt = uLamps[i];
        if (lampAt.w <= 0.0) continue;
        vec3 to = lampAt.xyz - wpos;
        float dd = dot(to, to);
        float fall = max(0.0, 1.0 - dd / ${(LAMP_REACH * LAMP_REACH).toFixed(1)});
        // (wrapped: a wall beside the window warms though it faces along the light)
        lampLight += lampAt.w * fall * fall * max(0.0, dot(wn, to * inversesqrt(dd + 0.01)) * 0.6 + 0.4);
      }
      painted += base * vec3(1.0, 0.6, 0.28) * min(lampLight, 1.6) * 0.85 * uNight * sat * ao;
    }
    // weathering: dirt and moss gather where surfaces meet (the contact shadow finds them):
    // at the foot of a wall, under the eaves, in corners and joints
    if (!figure && !petal && !ground && !grassBlade && !crown && !fish) {
      float grime = smoothstep(0.93, 0.62, ao) * (0.7 + 0.6 * (big - 0.5));
      painted = mix(painted, painted * vec3(0.7, 0.74, 0.58), grime * (timber ? 0.25 : 0.65));
    }
    if (petal) {
      // Dense colour at the throat, a thin irregular wash at the lip. Let skylight fill
      // the folds so turning over a petal doesn't produce a solid black underside.
      vec2 paper = vec2(lpos.x + 0.43 * lpos.z, lpos.y - 0.73 * lpos.z);
      float bleed = (vnoise(paper * 52.0) - 0.5) * (1.0 - smoothstep(2.0, 6.0, d));
      float wash = clamp(petalWash + 0.10 * bleed, 0.0, 1.0);
      vec3 pigment = mix(base * vec3(0.52, 0.42, 0.59), base, smoothstep(0.05, 0.61, wash));
      pigment = mix(pigment, vec3(1.0, 0.88, 0.77), 0.37 * smoothstep(0.47, 0.93, wash));
      vec3 paperLight = mix(shadowTint, uSunColor, smoothstep(-0.68, 0.88, ndl));
      painted = pigment * mix(light, paperLight, 0.74) * mix(ao, 1.0, 0.28);
    }
    if (crown) {
      float fleck = smoothstep(0.01, 0.26, dab) * dabFade;
      painted *= mix(vec3(0.84, 0.95, 1.14), vec3(1.07, 1.02, 0.91), lit);
      painted *= 1.0 + dab * 0.85 * dabFade + canopyWash * 0.6;
      painted += vec3(0.18, 0.19, 0.11) * fleck * light * ao;
    }
    // sunlit leaves catch bright yellow-green highlights
    painted += tex * lit * smoothstep(0.52, 0.75, leaf) * vec3(0.1, 0.11, 0.01) * near;
    // looking towards the sun, light shines through leaves, brightest at a crown's edges
    float edgeOn = 1.0 - abs(dot(wn, -rd));
    painted += tex * pow(max(0.0, dot(rd, uSun)), 3.0) * (0.4 + 0.6 * edgeOn) * vec3(0.2, 0.24, 0.05) * (1.0 - uNight) * near;
    col = mix(drainedAt(painted), painted, sat);
    if (puddle > 0.0) col = mix(col, skyPaint(reflect(rd, vec3(0.0, 1.0, 0.0))) * 0.85, puddle * 0.6);
    // Rich sculptural wet ink: soft half-Lambert + cool indigo sky fill so 3D forms
    // stay readable even in shade or at night, framed by a crisp cool-violet rim light.
    float solid = figure ? 0.0 : solidOf(s.g) * sat;
    float halfNdl = ndl * 0.5 + 0.5;
    float skyFill = clamp(wn.y * 0.5 + 0.5, 0.0, 1.0);
    vec3 inkBase = paletteColor(s.g) + vec3(0.055, 0.05, 0.095) * halfNdl + vec3(0.04, 0.045, 0.085) * skyFill;
    vec3 wet = mix(inkBase, vec3(0.46, 0.48, 0.62), pow(clamp(ndl, 0.0, 1.0), 4.0) * 0.55);
    float rim = pow(1.0 - abs(dot(wn, -rd)), 2.2);
    wet += vec3(0.36, 0.34, 0.58) * rim * 0.85 * mix(0.58, 1.0, lit);
    col = mix(col, wet, solid * 0.96);
    // A person's outline: a thin warm-brown line round the figure and wherever one part of it
    // stands in front of another or turns sharply away, as an animator inks a cel. It is drawn
    // on the figure's own edge pixels, so the silhouette keeps its size, and thins out with
    // distance until only the shape is left.
    if (figure) {
      float wide = max(1.0, uRes.y / 900.0) * 1.3 * (1.0 - smoothstep(22.0, 45.0, d));
      if (nearSkin) wide *= 0.6;
      float line = 0.0;
      for (int k = 0; k < 4; k++) {
        vec2 o = (k == 0 ? vec2(1.0, 0.0) : k == 1 ? vec2(-1.0, 0.0) : k == 2 ? vec2(0.0, 1.0) : vec2(0.0, -1.0)) * wide * px;
        vec4 beside = unpackSurface(texture2D(tScene, vUv + o));
        float besideDepth = linDepth(texture2D(tDepth, vUv + o).x);
        if (beside.b < 3.0 || beside.b > 7.0 || besideDepth - d > 0.05 + 0.02 * d) line = 1.0;
        else line = max(line, smoothstep(0.95, 1.35, distance(vec2(beside.b - 4.0, beside.a), s.ba)));
      }
      col = mix(col, vec3(0.34, 0.23, 0.17) * mix(light, vec3(1.0), 0.3), line * (nearSkin ? 0.45 : 0.72) * min(wide, 1.0));
    }
    // at night, lamps are lit behind some windows of the streets that have their colour back
    // (each window is lit or dark as a whole, and shows its own room: by day only a hint of
    // it behind the glass, at night the whole of it in lamplight, bright enough to glow)
    if (pane) {
      vec2 street = floor(wpos.xz / 40.0);
      float lamp = step(room, ${LIT_ROOMS}.0 - 0.5);
      float which = floor(hash21(street * 2.3 + room * 5.1 + 7.5) * 23.99);
      // the rooms are painted upright; a window shows the middle of one
      vec2 at = vec2(paneAt.x, mix(0.78, 0.24, paneAt.y));
      vec3 inside = texture2D(uInteriors, (vec2(mod(which, 6.0), floor(which / 6.0)) + at) / vec2(6.0, 4.0)).rgb;
      col = mix(col, inside * 0.55, 0.22 * sat * (1.0 - uNight));
      col = mix(col, inside * 1.5 + vec3(0.16, 0.09, 0.02), lamp * uNight * sat * 0.95);
    }

    // Where a place is drained it is a pen drawing: an outline wherever one thing ends against
    // another (a step in depth, a turn of the surface, a change of what it is made of). The
    // lines fade as the colour comes back and thin away with distance.
    if (sat < 0.98 && !grassBlade && !fish && !petal) {
      float wide = max(1.0, uRes.y / 900.0) * 1.1;
      float mine = held.g < 0.0 ? -1.0 : floor(held.g + 0.04);
      bool plain = held.b < 1.5 && held.b > -1.5;
      float line = 0.0;
      for (int k = 0; k < 4; k++) {
        vec2 o = (k == 0 ? vec2(1.0, 0.0) : k == 1 ? vec2(-1.0, 0.0) : k == 2 ? vec2(0.0, 1.0) : vec2(0.0, -1.0)) * wide * px;
        vec4 beside = unpackSurface(texture2D(tScene, vUv + o));
        float besideDepth = linDepth(texture2D(tDepth, vUv + o).x);
        // (drawn on the nearer side of a step, so a thing is outlined on itself)
        line = max(line, smoothstep(0.04 + 0.03 * d, 0.08 + 0.06 * d, besideDepth - d));
        // (grass blades cross the ground everywhere: they are not outlined against it)
        if (beside.b > 1.5 && beside.b < 3.0) continue;
        float its = beside.g < 0.0 ? -1.0 : floor(beside.g + 0.04);
        if (its != mine && its < ${MAX_COLORS}.0) line = max(line, 0.8);
        if (plain && beside.b < 1.5 && beside.b > -1.5) line = max(line, smoothstep(0.7, 1.1, distance(beside.ba, held.ba)));
      }
      line *= (1.0 - sat) * (1.0 - smoothstep(50.0, 130.0, d));
      col = mix(col, PEN * mix(1.0, 0.45, uNight), line * 0.95);
    }

${waterGLSL}
    if (!figure && !fish && pigment != ${color('ink')} && uWildOccupationCount > 0) {
      float occupation = 0.0;
      for (int i = 0; i < 12; i++) {
        if (i >= uWildOccupationCount) break;
        vec4 a = uWildOccupations[i];
        float edge = length(wpos.xz - a.xy) + (vnoise(lpos.xz * 0.27) - 0.5) * min(3.0, a.z * 0.12);
        occupation = max(occupation, (1.0 - smoothstep(a.z * 0.78, a.z, edge)) * a.w);
      }
      col = mix(col, greyOf(col) * vec3(0.88, 0.88, 0.92), occupation);
    }
    if (!figure && !fish && pigment != ${color('ink')} && uInkAreaCount > 0) {
      float ink = 0.0;
      float fringe = (vnoise(lpos.xz*0.27)-0.5)*3.0;
      for (int i=0;i<12;i++) {
        if (i>=uInkAreaCount) break;
        float strength = uInkAreaStrength[i];
        float edge = length(wpos.xz-uInkAreas[i])+fringe+(1.0-strength)*${INFECTION_RADIUS}.0;
        ink=max(ink,strength*(1.0-smoothstep(${INFECTION_RADIUS-5}.0,${INFECTION_RADIUS+3}.0,edge)));
      }
      col=mix(col,greyOf(col)*vec3(0.58,0.56,0.70),ink*0.93);
    }
    // aerial perspective: far things melt into blue-white haze
    vec3 haze = horizonOf(rd);
    haze = mix(haze, aerial, cruise);
    if (submerged && ground && uOpenSea > 0.0) {
      float marine = uOpenSea * smoothstep(0.6, 5.0, waterDepth) * (1.0 - uFog * 0.8);
      haze = mix(haze, uHorizon * vec3(0.65,0.83,0.89), marine);
    }
    haze = mix(drainedAt(haze), haze, skySat);
    // mist and rain thicken it and pull it close; high flight adds a soft drifting cloud veil
    // that keeps broad terrain shapes readable while gently hiding distant chunk edges
    float airDistance = mix(length(vpos), length(radial) + 0.045 * length(vpos), cruise);
    float flightFog = uFlightMist * 0.0022;
    float air = 1.0 - exp(-max(0.0, airDistance - 35.0) * (0.00065 + uFog * 0.012 + flightFog));
    if (uFlightMist > 0.01) {
      float veilNoise = fbm2(lpos.xz * 0.0024 - uDrift * 0.0018 + 5.3);
      float veilBand = smoothstep(110.0, 520.0, length(radial)) * smoothstep(0.28, 0.78, veilNoise);
      // Soft cloud-sea wisps + graceful fade before loaded landscape edges.
      air = max(air, uFlightMist * max(veilBand * 0.68, smoothstep(320.0, 920.0, length(radial)) * 0.92));
      haze = mix(haze, mix(haze, uHorizon * vec3(1.03, 1.02, 1.0), 0.45), uFlightMist * veilBand * 0.6);
    }
    // Beyond the landscape's readable layers, blend its outer edge into the sky.
    air = max(air, smoothstep(${TUNING.world.landscape.hazeStart.toFixed(1)}, ${TUNING.world.landscape.hazeEnd.toFixed(1)}, airDistance));
    col = mix(col, haze, clamp(air, 0.0, 1.0));
    if (submerged && ground && !fish && !figure) {
      seaVisibility = smoothstep(0.0, 0.48, waterDepth);
      // Seamlessly merge streamed seabed water into the analytic open-sea base color well
      // before the loaded chunk boundary so no rectangular edge ever appears on the ocean.
      if (uOpenSea > 0.0) {
        float deepBlend = max(smoothstep(3.0, 26.0, waterDepth), smoothstep(70.0, 240.0, d))
                        * smoothstep(0.3, 2.5, waterDepth) * uOpenSea;
        vec3 openBase = mix(drainedAt(deepSeaBase(rd, altitude)), deepSeaBase(rd, altitude), skySat);
        col = mix(col, openBase, deepBlend);
      }
    }
    // a rainbow stands in the rain between here and far hills, not on what is close by
    if (uRainbow > 0.0) col = withRainbow(col, rainbowOf(rd) * vec4(1.0, 1.0, 1.0, uRainbow * smoothstep(60.0, 300.0, d) * skySat));
  }
  if (seaVisibility > 0.0 && seaDistance > 0.0 && seaDistance < 30000.0) {
    vec2 at = uInvView[3].xz + rd.xz * seaDistance;
    vec2 lat = uInvViewLocal[3].xz + rd.xz * seaDistance;
    float shore = localShore(at, distantShore);
    float exposure = (1.0 - smoothstep(-18.0, 1.0, shore)) * seaVisibility;
    if (exposure > 0.0) {
      float footprint = seaDistance / (uRes.y * max(0.04, -rd.y));
      col = mix(col, oceanPaint(col, lat, rd, footprint, shore),
                exposure * (1.0 - 0.85 * uFog) * (1.0 - smoothstep(14000.0, 30000.0, seaDistance)));
    }
  }
  // a faint canvas grain so flat colour reads as paint
  col *= 0.985 + 0.03 * vnoise(pp * 0.7);
  if (uGloom > 0.001) {
    // the ink tide: colour drains out of everything and ink creeps in from the edges
    col = mix(col, greyOf(col), uGloom * 0.82);
    col *= 1.0 - 0.16 * uGloom;
    vec2 q = vUv - 0.5; q.x *= uAspect;
    float blot = (vnoise(pp * 0.006 + uTime * 0.07) - 0.5) * 0.22 + (vnoise(pp * 0.03) - 0.5) * 0.08;
    float vig = smoothstep(0.5, 0.9, length(q) + blot) * uGloom;
    col = mix(col, vec3(0.05, 0.05, 0.08), vig * 0.92);
  }
  gl_FragColor = vec4(col, paintAlpha);
}`;
