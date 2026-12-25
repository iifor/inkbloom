// The one material every world mesh uses. It writes a G-buffer the post pass turns into a
// painting: R = light shade (sun facing, darkened where the sun's shadow map says something is
// in the way), G = colour code, BA = view normal. Grass has an upward normal, so it uses
// BA for a grass marker with tip light in [2,3) and the leaf's pixel coverage.
// Foliage preserves the palette and normal. A = normal.y - 4 for
// solid foliage, normal.y - 8 for painted sprays and normal.y - 12 for bark.
// Fish store diffuse pigment instead of the view normal: G = green, B = -2 - red, A = blue.
// Textured characters pack sRGB and the view normal into three FP16-safe integers (B <= -16).
// A window pane (aPane, see GeometryBuilder.pane) stores where on the pane the pixel is in
// place of its normal: B = 8 + across, A = the room behind it + up.
// A footpath's quads carry how far each point is from the path's middle (aPane -3, edge): the
// earth is cut away raggedly toward the edge, leaving the grass under it.
// A tiled roof (aPane.x around -64, see GeometryBuilder.tiles) draws its tiles here, where the
// roof's own coordinates are exact, and packs each in with the normal: half floats keep ten
// bits for the normal's x in B and y in A, whatever their exponent, so B's power of two (from
// 16 up) counts the tile's tone and A's its light (see packTile, and unpackTile in the paint pass).
// The meadow's painted plants (PLANTS: grass tufts and wildflowers from the plant atlas, see
// painted-textures.ts) are cards that turn to face the eye, cut out by the painting.
//
// Surface code = paletteIndex + 0.9 * domain blend. The blend comes from:
//   aSurface >= 0  one normalized red byte per surface for faction transitions
//   aSurface = -1  wilderness influence from nearby villages times uDomainMix
//   aSurface = -2  always full colour (markers and decorative details)
// Negative colour codes belong to wilderness soil: -1 is a sandy riverbed, -2 is meadow.
// Geometry provides aColor (original palette index) and aSurface per vertex. An InstancedMesh
// with instance colours overrides the palette index per instance (red channel = index).
import * as THREE from 'three';
import { MEADOW_CONTACTS } from './meadow-motion';
import { color, MAX_COLORS } from '@/content/palette';
import { TUNING } from '@/content/tuning';
import { ALPINE_FADE, DRY_SNOWLINE_RISE, DRY_SNOW_LOSS, WARM_COAST } from '@/world/climate/temperature';
import { PLANT_COLUMNS } from './painted-textures';
import { crownWindGLSL } from './crown-wind';
import { SPRAY_PROFILES } from './crown-sprays';
import { windFrontGLSL } from './wind-front';
import { irisProjection, portraitLight } from './duo-portrait';

/** Cleansed ink wells the xuanmo shader knows about at once (the nearest). */
export const MAX_WELLS = 4;
/** Fine grass fades out before a patch switches to its simpler mesh. */
export const FINE_GRASS_RANGE = 11;

export const shared = {
  uCharacterRain: { value: 0 },
  uSeaTemp: new THREE.Uniform<number>(TUNING.season.meanTemp),
  uFreshSnow: { value: 0 },
  uDryClimate: { value: 0 },
  uCoastClimate: { value: new THREE.Vector4() },
  uWarm: { value: new THREE.Vector4() },
  uPlanetBend: { value: 0 },
  uCanopyBrush: { value: null as THREE.Texture | null },
  uCrownSprays: { value: null as THREE.Texture | null },
  /** The meadow's painted plants (painted-textures.ts): grass tufts and wildflowers. */
  uPlants: { value: null as THREE.Texture | null },
  uLightDir: { value: new THREE.Vector3(0, 1, 0) },
  /** xy = town centre, z = Minglan influence (0..1), w = half the town's side. */
  uCities: { value: Array.from({ length: TUNING.influence.maxCities }, () => new THREE.Vector4()) },
  uCityCount: { value: 0 },
  uInkAreas: { value: Array.from({ length: 12 }, () => new THREE.Vector2()) },
  uInkAreaStrength: { value: new Float32Array(12) },
  uInkAreaCount: { value: 0 },
  /** Wilderness occupation: centre x/z, radius, occupation strength. */
  uWildOccupations: { value: Array.from({ length: 12 }, () => new THREE.Vector4()) },
  uWildOccupationCount: { value: 0 },
  /** Nearby cleansed wells, with centre and influence radius. */
  uWells: { value: Array.from({ length: MAX_WELLS }, () => new THREE.Vector4()) },
  uWellCount: { value: 0 },
  uInfluenceInner: { value: TUNING.influence.innerRadius as number },
  uInfluenceOuter: { value: TUNING.influence.outerRadius as number },
  uDomainMix: { value: 1 },
  /** Sun shadow map around the player; see InkRenderer. */
  uShadowMap: { value: null as THREE.Texture | null },
  uShadowMatrix: { value: new THREE.Matrix4() },
  /** Shadow matrix composed with camera.matrixWorld on CPU (Float64) so view-space vertices
   * avoid large-world float32 cancellation. */
  uViewShadowMatrix: { value: new THREE.Matrix4() },
  /** Snapped world-space render origin (x, z) and local inverse-view matrix (Float64-subtracted). */
  uOrigin: { value: new THREE.Vector2() },
  uInvViewLocal: { value: new THREE.Matrix4() },
  uShadowTexel: { value: 1 / 2048 },
  uShadowOn: { value: 0 },
  /** 1 when depth runs the other way (near 1, far 0) for precision far off; see InkRenderer. */
  uReversedDepth: { value: 0 },
  /** Seconds, for wind. */
  uTime: { value: 0 },
  /** Wind, metres per second along +x and +z (set from the weather each frame). */
  uWind: { value: new THREE.Vector2(2.4, 1.5) },
  /** Wind travel in world metres, integrated across changes in the weather. */
  uWindDrift: { value: new THREE.Vector2() },
  uWindAtOrigin: { value: new THREE.Vector2() },
  /** Local resting body footprint: xyz = feet origin, w = pose blend. */
  uRestArea: { value: new THREE.Vector4() },
  uRestDirection: { value: new THREE.Vector2(0, 1) },
};

/** Layer for things drawn but never shadow-casting (grass: it would speckle the ground). */
export const NO_SHADOW_LAYER = 2;
/** The local body casts a silhouette while the first-person camera sees only its hands. */
export const SHADOW_ONLY_LAYER = 3;

export const wildernessInfluenceGLSL = /* glsl */ `
uniform vec4 uCities[${TUNING.influence.maxCities}];
uniform int uCityCount;
uniform vec4 uWells[${MAX_WELLS}];
uniform int uWellCount;
uniform float uInfluenceInner;
uniform float uInfluenceOuter;
uniform float uDomainMix;
float domainInfluence(vec3 wp) {
  float xuanmo = 0.0;
  for (int i = 0; i < ${TUNING.influence.maxCities}; i++) {
    if (i >= uCityCount) break;
    vec4 c = uCities[i];
    // Influence is constant inside the walls and fades with distance outside.
    float d = length(max(abs(wp.xz - c.xy) - c.w, 0.0));
    float f = 1.0 - smoothstep(uInfluenceInner, uInfluenceOuter, d);
    xuanmo = max(xuanmo, (1.0 - c.z) * f);
  }
  // Match minglanInfluenceAt in world/wilderness/influence.ts around cleansed wells.
  for (int i = 0; i < ${MAX_WELLS}; i++) {
    if (i >= uWellCount) break;
    vec4 wl = uWells[i];
    xuanmo *= smoothstep(wl.z * 0.55, wl.z, length(wp.xz - wl.xy));
  }
  return 1.0 - xuanmo;
}`;

export const snowHabitatGLSL = /* glsl */ `
// x = continental shore distance, y = tropical latitude factor,
// z = warmth at the eye, w = sea-level temperature difference this season.
uniform vec4 uCoastClimate;
float groundSnow(vec3 root, float warmth) {
  float seaTemp = uSeaTemp + (warmth - uCoastClimate.z) * uCoastClimate.w;
  float lapse = mix(uLapse, ${WARM_COAST.lapse.toFixed(2)}, warmth);
  float elevation = root.y - ${DRY_SNOWLINE_RISE.toFixed(1)} * uDryClimate;
  float settled = (1.0 - smoothstep(-3.0, 1.0, seaTemp - lapse * elevation)) * (1.0 - ${DRY_SNOW_LOSS} * uDryClimate);
  float line = mix(${TUNING.season.meanTemp.toFixed(1)}, ${WARM_COAST.mean.toFixed(1)}, warmth) / lapse;
  float alpine = smoothstep(line - ${ALPINE_FADE.toFixed(1)}, line, root.y) * (1.0 - uDryClimate);
  float cover = max(alpine, max(settled, uFreshSnow));
  if (uWarm.z > 0.0) cover *= smoothstep(uWarm.z + 0.5, uWarm.z + 14.0, distance(root.xz, uWarm.xy));
  return cover;
}
float meadowShare(float cover) { return 1.0 - smoothstep(0.12, 0.55, cover); }
`;

const vert = /* glsl */ `
#ifdef INK_FIRST_PERSON
attribute float aFirstPersonWeight;
uniform mat4 uInkBodyFromView;
uniform vec4 uInkLimbFrame;
varying float vFirstPersonWeight;
#endif
attribute float aColor;
#ifdef PROP_ALBEDO
attribute vec3 aPropAlbedo;
varying vec3 vPropAlbedo;
#endif
#ifdef CHARACTER_ALBEDO
#ifdef DUO_FINISH
attribute vec4 _inkweather;
#ifdef DUO_PORTRAIT
${irisProjection}
#endif
varying vec4 vFinish;
#endif
attribute vec3 aCharacterTint;
varying vec3 vCharacterTint;
#endif
attribute float aSurface;
attribute vec2 aPane;
#ifdef TREE
${crownWindGLSL}
#endif
uniform sampler2D uState;
uniform int uStateWidth;
${wildernessInfluenceGLSL}
uniform mat4 uShadowMatrix;
uniform mat4 uViewShadowMatrix;
uniform mat4 uInvViewLocal;
uniform vec2 uOrigin;
uniform float uPlanetBend;
uniform float uTime;
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
uniform vec2 uWind;
#ifdef WIND
uniform vec2 uWindDrift;
uniform sampler2D uWindMap;
${windFrontGLSL}
#ifdef REEDS
attribute vec4 aReedRoot;
#endif
#ifdef BLADES
attribute float aBladePhase;
#endif
#endif
varying vec3 vNormalV;
varying float vCode;
varying vec4 vShadow;
varying vec2 vCardUv;
varying float vTip;
varying float vGust;
varying vec2 vPane;
varying vec2 vGroundAt;
varying float vTilled;
#ifdef TREE
varying vec3 vTreePosition;
varying vec3 vTreeView;
varying float vCrownLayer;
#endif
#ifdef CLOTH
varying vec3 vCloth;
varying float vClothDepth;
#endif
#ifdef CHARACTER_PAINT
varying float vInkHeight;
attribute float aCharacterMaterial;
varying float vCharacterMaterial;
varying vec3 vPaintNormal;
#endif
#ifdef VIEW_MODEL
uniform float uViewScale;
#endif
#ifdef VAT_ANIM
uniform sampler2D uVatTex;
uniform vec2 uVatGrid;
attribute float aVatVertex;
attribute vec4 aVatAnim;
#endif
#ifdef PLANTS
varying float vPlantCell;
#endif
#ifdef FIELD
uniform vec3 uFieldCameraOffset;
uniform vec2 uFieldWindAtCamera;
uniform mat4 uFieldViewShadowMatrix;
uniform vec4 uFieldRestOffset;
uniform vec4 uMeadowPress[${MEADOW_CONTACTS}];
uniform int uMeadowCount;
uniform vec2 uRestDirection;
uniform vec2 uFieldFade;
uniform float uDensity;
uniform float uSeaTemp, uFreshSnow, uDryClimate;
uniform vec4 uWarm;
const float uLapse = ${TUNING.season.lapse};
${snowHabitatGLSL}
#ifdef SEA
uniform vec4 uBloom;
#endif
varying float vFieldCover;
varying vec2 vPlantMark;
#endif
void main() {
  #ifdef PROP_ALBEDO
    vPropAlbedo = aPropAlbedo;
  #endif
  #ifdef INK_FIRST_PERSON
    vFirstPersonWeight = aFirstPersonWeight;
  #endif
  vec3 transformed = position;
  vec3 objectNormal = normal;
  #ifdef VAT_ANIM
    int vatIdx = int(aVatVertex + 0.5);
    int vatW = int(uVatGrid.x + 0.5);
    int vatRows = int(uVatGrid.y + 0.5);
    int vatRow = vatIdx / vatW;
    int vatCol = vatIdx - vatRow * vatW;
    vec3 vatA = texelFetch(uVatTex, ivec2(vatCol, int(aVatAnim.x + 0.5) * vatRows + vatRow), 0).xyz;
    vec3 vatB = texelFetch(uVatTex, ivec2(vatCol, int(aVatAnim.y + 0.5) * vatRows + vatRow), 0).xyz;
    transformed = mix(vatA, vatB, aVatAnim.z);
  #endif
  #include <morphnormal_vertex>
  #include <morphtarget_vertex>
  #ifdef DUO_PORTRAIT
    float eyeShift = irisOffset(position, transformed, _inkweather.w);
  #endif
  #ifdef FIELD
    // Translated patches have a rigid model-view matrix. Its small translation was
    // composed on the CPU; recover the camera locally without subtracting huge floats.
    vec3 fieldCamera = -transpose(mat3(modelViewMatrix)) * modelViewMatrix[3].xyz;
    vec3 fieldLocal = fieldCamera + uFieldCameraOffset;
    vec3 fieldRest = fieldCamera + uFieldRestOffset.xyz;
  #endif
  #ifdef CHARACTER_PAINT
    vCharacterMaterial = aCharacterMaterial;
    vPaintNormal = normal;
    // Resolve ambient wind into the actor's local frame before skinning.
    vec2 air = uWind / (3.0 + length(uWind));
    float sideWind = dot(air, normalize(modelMatrix[0].xz + 1e-6));
    float breeze = length(air);
    float pulse = sin(2.15 * uTime + 0.7 * sin(uTime * 0.89));
    #ifndef INK_FIRST_PERSON
      if (aCharacterMaterial > 3.0 && aCharacterMaterial < 3.5) {
        float tip = (aCharacterMaterial - 3.0) * 2.5;
        float fringe = sin(4.1 * uTime + position.x * 6.0 + tip * 2.0);
        transformed.x += tip * (0.046 * sideWind * (0.7 + pulse) + 0.019 * breeze * fringe);
        transformed.z -= tip * breeze * (0.025 + 0.015 * fringe);
      }
    #endif
    // Cape coordinates run from the loose hem up to the pinned shoulders.
    if (aPane.x >= 1.0) {
      float freeHem = (1.0 - aPane.y) * (1.0 - aPane.y);
      float ripple = sin(2.8 * uTime + aPane.y * 5.0 + aPane.x * 3.3);
      transformed.z -= freeHem * (0.036 + 0.026 * ripple + breeze * (0.10 + 0.053 * pulse));
      transformed.x += freeHem * (0.018 * sin(uTime * 1.9 + aPane.y * 3.0)
                               + 0.13 * sideWind * (0.80 + 0.45 * ripple));
    }
  #endif
  // rigged models (imported characters) bend with their bones; three defines USE_SKINNING for
  // a SkinnedMesh and binds the bone texture itself
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <skinning_vertex>
  #if defined(WIND) && defined(BLADES) && defined(USE_INSTANCING_COLOR)
    // Fixed at the planting site: adjacent tufts open differently even in still air.
    float habit = fract(3.13 * instanceColor.b + 4.37 * aBladePhase);
    // A few stalks rise above the carpet. Keep their whole strip in one
    // wind phase and thin them by plant, never by screen position.
    if (aBladePhase >= 2.0 && instanceColor.b > 0.37) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    transformed.y *= 0.79 + 0.40 * habit;
    transformed.xz *= 1.0 + uv.y * uv.y * (0.24 - 0.43 * habit);
  #endif
  #ifdef FISH
    vCardUv = uv;
    #ifdef USE_INSTANCING_COLOR
      // The two instance coefficients carry stroke phase and strength. The
      // displacement grows toward the tail; its slope also turns the normals.
      float tail = clamp((0.21 - position.x) / 0.89, 0.0, 1.0);
      vec2 wave = vec2(cos(2.8 * tail), -sin(2.8 * tail));
      float beat = dot(instanceColor.rg, wave);
      transformed.z += tail * tail * beat;
      float slope = -(2.0 * tail * beat + 2.8 * tail * tail * dot(instanceColor.rg, vec2(wave.y, -wave.x))) / 0.89;
      objectNormal.x -= slope * objectNormal.z;
      // Only the outer part of each pectoral fin extends this far from the midline.
      float paddle = smoothstep(0.098, 0.174, abs(position.z)) * step(0.78, uv.y);
      transformed.y += paddle * 0.15 * instanceColor.g;
    #endif
  #endif
  #ifdef USE_INSTANCING
    #ifdef FIELD
      vec2 offset = instanceMatrix[3].xz - fieldLocal.xz;
      float range = length(offset);
      bool hidden = range >= uFieldFade.y;
      #ifdef USE_INSTANCING_COLOR
        float snow = groundSnow((modelMatrix * instanceMatrix[3]).xyz, uCoastClimate.z);
        hidden = hidden || instanceColor.b >= meadowShare(snow);
        #ifdef SEA
          // a flower sea: green carries its kind and the flower's place in its bloom
          float sea = floor(instanceColor.g);
          float bloom = sea < 0.5 ? uBloom.x : sea < 1.5 ? uBloom.y : sea < 2.5 ? uBloom.z : uBloom.w;
          hidden = hidden || fract(instanceColor.g) / 0.9 >= bloom;
        #else
          hidden = hidden || instanceColor.g >= uDensity;
        #endif
      #endif
      if (hidden) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
      }
      // Only coverage fades at the outer streaming boundary. Size and wind use the rest pose.
      vFieldCover = 1.0 - smoothstep(uFieldFade.x, uFieldFade.y, range);
      #ifdef BLADES
        if (aBladePhase >= 1.0) {
          float eyeRange = distance(fieldCamera, instanceMatrix[3].xyz);
          if (eyeRange >= ${FINE_GRASS_RANGE}.0) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }
          vFieldCover *= 1.0 - smoothstep(7.0, ${FINE_GRASS_RANGE}.0, eyeRange);
        }
      #endif
      vPlantMark = instanceMatrix[3].xz + position.xz + position.y * vec2(0.41, 0.73);
    #endif
    #ifdef PLANTS
      // A painted plant is a square card standing on its root, as tall as its instance says,
      // turned about the root to face the eye. Which of the row's pictures it is comes from
      // its wind seed, so it never changes.
      vec3 foot = instanceMatrix[3].xyz;
      #ifdef FIELD
        vec2 toEye = fieldCamera.xz - foot.xz;
      #else
        vec2 toEye = cameraPosition.xz - (modelMatrix * vec4(foot, 1.0)).xz;
      #endif
      vec2 facing = normalize(vec2(toEye.y, -toEye.x) + 1e-5);
      float tall = instanceMatrix[1].y;
      transformed = foot + vec3(facing.x * position.x, position.y, facing.y * position.x) * tall;
      vCardUv = uv;
      vPlantCell = floor(fract(instanceColor.b * 7.31) * ${PLANT_COLUMNS}.0);
    #else
    mat3 basis = mat3(instanceMatrix);
    #ifdef TREE
      transformed = treeForm(transformed);
    #endif
    #ifdef INK_WINGS
      // Bend in wing space. Its slope rotates the normals with the vanes.
      float span = position.x * 0.49;
      float bend = span * span * (instanceColor.g + span * instanceColor.b);
      float slope = 0.49 * span * (2.0 * instanceColor.g + 3.0 * span * instanceColor.b);
      transformed.y += bend;
      objectNormal.x -= slope * objectNormal.y;
      // The left wing reverses the winding. Account for the double-sided
      // fragment pass so both dorsal surfaces receive the same sunlight.
      if (determinant(basis) < 0.0) objectNormal = -objectNormal;
    #endif
    transformed = (instanceMatrix * vec4(transformed, 1.0)).xyz;
    #if defined(TREE) || (defined(FIELD) && !defined(BLADES))
      // Trees and meadow flowers scale independently in height and width.
      objectNormal /= vec3(dot(basis[0], basis[0]), dot(basis[1], basis[1]), dot(basis[2], basis[2]));
    #endif
    #ifdef INK_CREATURE
      // The thin end of a plume can be sheared by a breathing parent.
      // Cofactors give the inverse-transpose direction without dividing by a vanishing scale.
      mat3 cofactor = mat3(cross(basis[1], basis[2]), cross(basis[2], basis[0]), cross(basis[0], basis[1]));
      objectNormal = cofactor * objectNormal;
    #else
      objectNormal = basis * objectNormal;
    #endif
    #endif
  #endif
  vec4 world = modelMatrix * vec4(transformed, 1.0);
  #ifdef VIEW_MODEL
    // Three composes modelViewMatrix on the CPU before rounding to floats. A hand is
    // only centimetres from the lens, even on a continent a million metres from (0, 0).
    vec4 eye = modelViewMatrix * vec4(transformed, 1.0);
  #endif
  #ifdef CLOTH
    #ifdef VIEW_MODEL
      vClothDepth = -eye.z;
    #else
      vClothDepth = -(viewMatrix * world).z;
    #endif
    // where on its part this point is, in metres, turning with the part: the strokes are
    // painted on the cloth and move with it rather than sliding over it
    #ifdef USE_INSTANCING
      vCloth = mat3(instanceMatrix) * position;
    #else
      vCloth = position;
    #endif
  #endif
  vec2 swayDelta = vec2(0.0);
  #ifdef TREE
    // A willow shoot bends progressively along its length. Its flex
    // values are not separate lighting layers on the same hanging branch.
    vCrownLayer = aCrownFlex > 0.0 && aColor != ${color('grass')}.0 ? crownLayer() : 1.0;
    swayDelta = crownOffset(uWind, uTime);
    world.xz += swayDelta;
  #endif
  #ifdef WATERWEED
    float current = 1.12 * uTime + transformed.x * 0.42 + transformed.z * 0.32 - 2.65 * position.y;
    vec2 weedBend = position.y * position.y * vec2(0.11 * sin(current), 0.057 * sin(0.79 * current + position.x * 2.2));
    world.xz += weedBend;
    swayDelta += weedBend;
  #endif
  #ifdef WIND
    vec2 root = modelMatrix[3].xz;
    float height = max(position.y, 0.0);
    float seed = 0.5;
    #ifdef REEDS
      root = aReedRoot.xz;
      height = max(world.y - aReedRoot.y, 0.0);
      seed = aReedRoot.w;
    #elif defined(USE_INSTANCING)
      root = (modelMatrix * instanceMatrix[3]).xz;
      height *= instanceMatrix[1].y;
    #endif
    #if defined(FIELD) && defined(USE_INSTANCING)
      root = instanceMatrix[3].xz;
    #endif
    vGust = 0.0;
    // Still air skips the wind texture fetch and flutter maths.
    if (dot(uWind, uWind) > 0.0) {
      // Every vertex on a plant feels the same travelling gust at its root.
      #ifdef FIELD
        vec2 windAt = root - fieldCamera.xz + uFieldWindAtCamera;
      #else
        vec2 windAt = root - uWindDrift;
      #endif
      vec2 air = texture2D(uWindMap, windAt / 96.0).rg;
      float gust = smoothstep(0.22, 0.80, air.r);
      float crest = windFront(windAt, uWind) * (0.55 + 0.45 * gust);
      float side = 2.0 * air.g - 1.0;
      #ifdef USE_INSTANCING_COLOR
        seed = instanceColor.b;
      #endif
      float phase = seed;
      float flex = height;
      #ifdef BLADES
        phase += aBladePhase;
        flex *= uv.y * (0.84 + 0.30 * seed);
      #elif defined(REEDS)
        flex *= 0.53 * smoothstep(0.0, 1.6, height);
      #endif
      float flutter = sin(uTime * (2.4 + 0.9 * seed) + 6.2832 * phase + side);
      float speed = length(uWind);
      vec2 along = uWind / (4.0 + speed);
      vec2 across = vec2(-along.y, along.x);
      vec2 bend = flex * (along * (0.055 + 0.29 * gust + 0.32 * crest + 0.067 * flutter)
                                   + across * (0.19 * side + 0.062 * flutter));
      #ifdef FIELD
        #ifdef BLADES
          // A leaning blade loses height as it bends. Limit the drop on
          // open, already arching leaves and keep the root fixed.
          transformed.y -= min(height * 0.21, 0.5 * dot(bend, bend) / max(height, 0.01));
        #endif
        transformed.xz += bend;
      #else
        world.xz += bend;
        swayDelta += bend;
      #endif
      vGust = (0.24 * gust + 0.76 * crest) * speed / (2.0 + speed);
    }
    #ifdef REEDS
      vTip = smoothstep(0.0, 1.2, height);
    #elif defined(PLANTS)
      vTip = uv.y;
    #else
      vTip = clamp(position.y / 0.4, 0.0, 1.0);
    #endif
  #else
    vTip = 1.0;
    vGust = 0.0;
  #endif
  #if defined(FIELD) && defined(USE_INSTANCING)
    vec3 plantRoot = instanceMatrix[3].xyz;
    vec2 fromFeet = plantRoot.xz - fieldLocal.xz;
    float feetDistanceSq = dot(fromFeet, fromFeet);
    // Walking contact is independent of wind. Only nearby, grounded plants need bending;
    // the distance falloff releases them smoothly as the player leaves, keeping roots fixed.
    if (feetDistanceSq < 1.21 && abs(plantRoot.y - fieldLocal.y) < 0.65) {
      float feetDistance = sqrt(feetDistanceSq);
      float touch = (1.0 - smoothstep(0.25, 1.1, feetDistance))
                  * (1.0 - smoothstep(0.25, 0.65, abs(plantRoot.y - fieldLocal.y)));
      float stemHeight = max(transformed.y - plantRoot.y, 0.0);
      transformed.xz += fromFeet / max(feetDistance, 0.15) * stemHeight * touch * 0.55;
      transformed.y -= stemHeight * touch * 0.3;
    }
    // Evaluate only the handful of plants in the recent path. Contact positions
    // are relative to the field centre to retain millimetres on distant islands.
    if (uMeadowCount > 0 && feetDistanceSq < 64.0) {
      float force = 0.0;
      vec2 lean = vec2(0.0);
      for (int i = 0; i < ${MEADOW_CONTACTS}; ++i) {
        if (i >= uMeadowCount) break;
        vec4 hit = uMeadowPress[i];
        vec3 delta = plantRoot - fieldLocal - hit.xyz;
        float r2 = dot(delta.xz, delta.xz) + 2.0 * delta.y * delta.y;
        if (r2 >= 0.81) continue;
        float load = hit.w * (1.0 - smoothstep(0.025, 0.81, r2));
        // Overlapping footsteps can depress a stem only once.
        if (abs(load) > abs(force)) {
          lean = delta.xz * inversesqrt(0.025 + r2);
          force = load;
        }
      }
      float stem = max(0.0, transformed.y - plantRoot.y);
      float free = smoothstep(0.01, 0.53, feetDistanceSq + abs(plantRoot.y - fieldLocal.y));
      #ifdef BLADES
        float give = free * force * uv.y;
      #else
        float give = free * force * 0.77;
      #endif
      transformed.xz += lean * (stem * give * 0.71);
      transformed.y -= stem * give * 0.56;
    }
    if (uFieldRestOffset.w > 0.0) {
      // Resting-body compression also sleeps until there is an actual resting body.
      vec2 fromBody = plantRoot.xz - fieldRest.xz;
      float alongBody = clamp(dot(fromBody, uRestDirection), -0.85, 0.75);
      float bodyDistance = length(fromBody - uRestDirection * alongBody);
      float press = uFieldRestOffset.w * (1.0 - smoothstep(0.40, 0.72, bodyDistance));
      press *= 1.0 - smoothstep(0.35, 0.65, abs(plantRoot.y - fieldRest.y));
      transformed.y = mix(transformed.y, plantRoot.y + (transformed.y - plantRoot.y) * 0.025, press);
    }
    world = modelMatrix * vec4(transformed, 1.0);
  #endif
  #ifdef CHARACTER_PAINT
    vInkHeight = world.y;
  #endif
  float idx = aColor;
  #if defined(USE_INSTANCING_COLOR) && !defined(FISH)
    // instanced particles carry their palette index in the red channel
    idx = instanceColor.r;
    #if defined(FIELD) && !defined(BLADES) && !defined(PLANTS)
      // The petal template supplies a wash in the meadow range, the instance supplies its pigment.
      // The calyx, stalk and pollen carry ordinary palette colours.
      idx = aColor >= ${2 * MAX_COLORS}.0 ? aColor + idx : aColor;
    #endif
  #endif
  float sat;
  if (aSurface >= 0.0) {
    int s = int(aSurface + 0.5);
    sat = texelFetch(uState, ivec2(s % uStateWidth, s / uStateWidth), 0).r;
  } else if (aSurface == -2.0 || idx >= ${MAX_COLORS}.0) {
    sat = 1.0;
  } else {
    sat = domainInfluence(world.xyz) * uDomainMix;
  }
  // Petals carry their pigment above the palette and a wash strength in the fraction.
  vCode = idx < 0.0 || idx >= ${MAX_COLORS}.0 ? idx : idx + 0.9 * clamp(sat, 0.0, 1.0);
  vNormalV = normalize(normalMatrix * objectNormal);
  vPane = aPane;
  #ifdef VAT_ANIM
    // Hit-flash flag in aVatAnim.w lights the whole silhouette via the INK_EYES bright path.
    if (aVatAnim.w > 0.5) {
      vCode = ${color('cream')}.0 + 0.9;
      vPane.y = 1.0;
    }
  #endif
  #ifdef INK_CREATURE
    // No window coordinates on these meshes. Green marks ink, trim or a luminous pigment.
    vPane = vec2(0.0, instanceColor.g);
  #endif
  #ifdef BOAT
    // Metres on the moving part, before translation, yaw or hull roll.
    vec3 local = position * vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));
    vPane = vec2(local.x + local.y * 0.65, local.z + local.y * 0.75);
  #endif
  vec4 mvPos = modelViewMatrix * vec4(transformed, 1.0);
  #if !defined(VIEW_MODEL) && !defined(FIELD) && !defined(USE_SKINNING)
    mvPos.xyz += mat3(viewMatrix) * vec3(swayDelta.x, 0.0, swayDelta.y);
  #endif
  vec3 localPos = (uInvViewLocal * mvPos).xyz;
  #ifdef TREE
    // The radial normals on the trunk follow its rings through each bend.
    // Use template coordinates so grain stays put across origin changes.
    vTreePosition = aColor == ${color('bark')}.0 ? vec3(normal.x, position.y, normal.z) : localPos;
    vTreeView = mvPos.xyz;
  #endif
  vGroundAt = localPos.xz;
  vTilled = float(aSurface == -3.0);
  #ifdef CHARACTER_ALBEDO
    vCardUv = uv;
    vCharacterTint = aCharacterTint;
    #ifdef DUO_FINISH
      // The GLB stores linear contact occlusion at seams, beneath the jaw and inside folds.
      vCharacterTint *= mix(vec3(1.0), sqrt(color.rgb), 0.78);
      vFinish = _inkweather;
      #ifdef DUO_PORTRAIT
        vCardUv.y += eyeShift;
      #endif
    #endif
    #ifdef INK_WINGS
      // Per-instance palette, with common golden shafts and pale feather tips.
      vec3 c = aCharacterTint;
      if (instanceColor.r > 0.5 && c.b > c.r)
        vCharacterTint = vec3(c.g, c.g*0.075 + c.r*0.8, c.b*0.25 + c.r*0.55);
    #endif
  #endif
  #ifdef BLADES
    vCardUv = uv;
    vPane = vec2(0.0, step(2.0, aBladePhase));
  #endif
  // pushed out along the normal a little, so surfaces do not shadow themselves
  #ifdef FIELD
    vShadow = uFieldViewShadowMatrix * vec4(mvPos.xyz + vNormalV * 0.12, 1.0);
  #else
    vShadow = uViewShadowMatrix * vec4(mvPos.xyz + vNormalV * 0.12, 1.0);
  #endif
  #ifdef INK_FIRST_PERSON
    // Pose the imported geometry in its own frame, then project it in the lower
    // view. Looking down or changing world FOV must not magnify the arms.
    vec3 limb = ((uInkBodyFromView * mvPos).xyz - uInkLimbFrame.xyz) * uInkLimbFrame.w;
    // View the limbs from the shoulder, with fingertips pointing into the scene.
    // Reversing X requires a matching change of handedness in the YZ basis
    // so front faces remain front faces when the hands extend into the view.
    vec2 reach = vec2(-0.40 * limb.y + 0.9165 * limb.z, 0.9165 * limb.y + 0.40 * limb.z);
    float depth = clamp(1.0 - reach.y * 0.38, 0.55, 1.6);
    float aspect = projectionMatrix[1][1] / projectionMatrix[0][0];
    float fit = min(1.0, aspect);
    gl_Position = projectionMatrix * vec4(0.0, 0.0, -0.42 * depth, 1.0);
    gl_Position.xy = gl_Position.w * (vec2(-limb.x / aspect, reach.x) * fit / depth + vec2(0.0, -0.90));
  #elif defined(VIEW_MODEL)
    gl_Position = projectionMatrix * eye;
    gl_Position.xy *= uViewScale;
  #elif defined(FIELD)
    // CPU-composed modelViewMatrix cancels the large patch/camera translations before
    // conversion to floats. Never add the small animated vertex to a huge world position.
    vec2 radial = transformed.xz - fieldCamera.xz;
    transformed.y -= dot(radial, radial) * uPlanetBend;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
  #else
    // CPU-composed modelViewMatrix cancels the large world/camera translations in Float64
    // before uploading to float32, preventing 12.5 cm vertex jitter at 1e6 m coordinates.
    vec3 worldOffset = transpose(mat3(viewMatrix)) * mvPos.xyz;
    mvPos.xyz -= viewMatrix[1].xyz * dot(worldOffset.xz, worldOffset.xz) * uPlanetBend;
    gl_Position = projectionMatrix * mvPos;
  #endif
}`;

const frag = /* glsl */ `
precision highp float;
#ifdef PROP_ALBEDO
varying vec3 vPropAlbedo;
#endif
#ifdef CHARACTER_ALBEDO
uniform sampler2D uCharacterAlbedo;
#ifdef DUO_FINISH
varying vec4 vFinish;
uniform float uDuoWet;
#ifdef DUO_PORTRAIT
uniform sampler2D uPortraitFinish;
uniform sampler2D uPortraitGlow;
${portraitLight}
#endif
#endif
varying vec3 vCharacterTint;
#endif
#ifdef INK_FIRST_PERSON
varying float vFirstPersonWeight;
#endif
#ifdef FISH
uniform sampler2D uFishPaint;
#endif
uniform vec3 uLightDir;
uniform float uShadeBias;
uniform highp sampler2DShadow uShadowMap;
uniform float uReversedDepth;
uniform vec3 uYardGrid;
uniform vec2 uOrigin;
uniform mat4 uInvViewLocal;
uniform float uShadowTexel;
uniform float uShadowOn;
varying vec3 vNormalV;
varying float vCode;
varying vec4 vShadow;
varying vec2 vCardUv;
varying float vTip;
varying float vGust;
varying vec2 vPane;
varying vec2 vGroundAt;
varying float vTilled;
#if defined(TREE) || defined(CLOTH)
uniform sampler2D uCanopyBrush;
#endif
#ifdef TREE
uniform sampler2D uCrownSprays;
varying vec3 vTreePosition;
varying vec3 vTreeView;
varying float vCrownLayer;
#endif
#ifdef CLOTH
varying vec3 vCloth;
varying float vClothDepth;
#endif
#ifdef CHARACTER_PAINT
varying float vInkHeight;
uniform float uInfectionHeight;
uniform sampler2D uCharacterPaint;
uniform float uCharacterPaintReady;
varying float vCharacterMaterial;
varying vec3 vPaintNormal;
float materialGrain(vec2 at, float slot) {
  // Mirror within the tile, with an inset to prevent neighbouring atlas bleed.
  vec2 repeatAt = 1.0 - abs(fract(at * 0.5) * 2.0 - 1.0);
  vec2 tile = vec2(mod(slot, 2.0), slot < 1.5 ? 1.0 : 0.0);
  vec2 uv = (tile + mix(vec2(0.015), vec2(0.985), repeatAt)) * 0.5;
  vec3 pigment = texture2D(uCharacterPaint, uv).rgb;
  float mean = slot < 0.5 ? 0.855 : slot < 1.5 ? 0.623 : slot < 2.5 ? 0.785 : 0.490;
  return clamp(dot(pigment, vec3(0.3, 0.59, 0.11)) - mean, -0.2, 0.2);
}
#endif
#ifdef PLANTS
uniform sampler2D uPlants;
varying float vPlantCell;
#endif

/** Match the reference and comparison direction to the depth map in SunShadows. */
float shadowBilinear(vec2 uv, float zRef) {
  return texture(uShadowMap, vec3(uv, uReversedDepth > 0.5 ? 1.0 - zRef : zRef));
}
float sunlight() {
  vec3 p = vShadow.xyz / vShadow.w;
  if (p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0 || p.z >= 1.0) return 1.0;
  vec2 e = min(p.xy, 1.0 - p.xy);
  float edgeFade = smoothstep(0.0, 0.08, min(e.x, e.y));
  #ifdef WIND
    // Smooth 2x2 bilinear shadow lookup on grass blades (no 7 cm square texel blocks).
    return mix(1.0, shadowBilinear(p.xy, p.z - 0.0012), edgeFade);
  #endif
  // Smooth 2x2 bilinear PCF across a fixed small rotated diamond: zero square blocks and zero
  // screen-space pixel boiling when walking or turning.
  float r = 1.6 * uShadowTexel;
  float zRef = p.z - 0.001;
  float sum = shadowBilinear(p.xy + vec2(0.913, 0.408) * r, zRef)
            + shadowBilinear(p.xy + vec2(-0.408, 0.913) * r, zRef)
            + shadowBilinear(p.xy + vec2(-0.913, -0.408) * r, zRef)
            + shadowBilinear(p.xy + vec2(0.408, -0.913) * r, zRef);
  return mix(1.0, sum * 0.25, edgeFade);
}

#ifdef FIELD
varying float vFieldCover;
varying vec2 vPlantMark;
#endif

float tileHash(vec2 p) {
  vec3 h = fract(p.xyx * vec3(0.1031, 0.1030, 0.0973));
  h += dot(h, h.yzx + 33.33);
  return fract((h.x + h.y) * h.z);
}
/** Curved tiles in staggered courses, each lapping the one below. x = the tile's tone,
 * y = its light (about 0.5 plain, less in the joints, more on the lip). Both settle to one wash once a tile is only a pixel or two across. */
vec2 roofTile(vec2 at) {
  vec2 wide = max(fwidth(at), 1e-4);
  float row = floor(at.y);
  float u = at.x + 0.5 * mod(row, 2.0) + 0.13 * (tileHash(vec2(row, 3.7)) - 0.5);
  float up = at.y - row;
  float side = fract(u) - 0.5;
  // The drooping lower lip leaves two corners where the course below shows through.
  float lip = 0.05 + 0.62 * side * side + 0.05 * (tileHash(vec2(floor(u), row + 9.0)) - 0.5);
  float under = 1.0 - smoothstep(lip - wide.y, lip + wide.y, up);
  if (up < lip) {
    row -= 1.0;
    u = at.x + 0.5 * mod(row, 2.0) + 0.13 * (tileHash(vec2(row, 3.7)) - 0.5);
  }
  float tone = tileHash(vec2(floor(u), row) + 0.5);
  float gap = 1.0 - smoothstep(0.02, 0.05 + wide.x, 0.5 - abs(side));
  float light = 0.5 - 0.42 * max(under, gap * 0.72)
              + 0.2 * smoothstep(lip, lip + 0.06, up) * (1.0 - smoothstep(lip + 0.06, lip + 0.24, up))
              + 0.12 * (0.25 - side * side) - 0.1 * smoothstep(0.74, 1.0, up);
  float fine = 1.0 - smoothstep(0.22, 0.62, max(wide.x, wide.y));
  return vec2(mix(0.5, tone, fine), mix(0.46, clamp(light, 0.0, 1.0), fine));
}

vec2 packTile(vec2 n, vec2 tile) {
  ivec2 level = ivec2(clamp(tile, 0.0, 1.0) * 11.0 + 0.5);
  vec2 facing = 1.0 + floor(clamp(n * 0.5 + 0.5, 0.0, 1.0) * 1022.0 + 0.5) / 1024.0;
  return vec2(1 << (4 + level.x), 1 << level.y) * facing;
}

void main() {
  #ifdef INK_FIRST_PERSON
    if (vFirstPersonWeight < 0.65) discard;
  #endif
  #ifdef FIELD
    if (vFieldCover < 1.0) {
      // A mask attached to the plant lets the ground show through at long range.
      // It remains in place while the camera moves and never shortens the blades.
      vec3 h = fract(floor(vPlantMark * 48.0).xyx * vec3(0.1031, 0.1030, 0.0973));
      h += dot(h, h.yzx + 33.33);
      if (fract((h.x + h.y) * h.z) >= vFieldCover) discard;
    }
  #endif
  if (vPane.x < -2.5 && vPane.x > -32.0) {
    // A path's edge, broken up as a brush leaves it: broad tongues of earth and grass, and a
    // finer raggedness along them. Nothing is cut from the middle half of the path.
    // World-anchored (within 4096 m, as the paint pass), so the edge does not reshuffle
    // when the render origin moves.
    vec2 groundAt = vGroundAt + mod(uOrigin, 4096.0);
    vec2 q = groundAt * 1.9;
    vec2 qi = floor(q), qf = fract(q);
    qf = qf * qf * (3.0 - 2.0 * qf);
    // Lattice cells wrap every 289, keeping sin()'s argument small enough to stay precise.
    #define PATH_HASH(p) fract(sin(dot(mod(p, 289.0), vec2(127.1, 311.7))) * 43758.5453)
    float broad = mix(mix(PATH_HASH(qi), PATH_HASH(qi + vec2(1.0, 0.0)), qf.x),
                      mix(PATH_HASH(qi + vec2(0.0, 1.0)), PATH_HASH(qi + vec2(1.0, 1.0)), qf.x), qf.y);
    float fine = PATH_HASH(floor(groundAt * 14.0));
    if (vPane.y > 0.5 + 0.42 * broad + 0.08 * fine) discard;
    if (vPane.x < -4.5) {
      // Resolve the yard edge within each cell in world space, across both triangles.
      float sides = floor(-vPane.x - 3.5);
      vec2 cell = fract((vGroundAt - (uYardGrid.xy - uOrigin)) / uYardGrid.z);
      float edge = 1.0;
      if (mod(sides, 2.0) >= 1.0) edge = min(edge, cell.x);
      if (mod(floor(sides / 2.0), 2.0) >= 1.0) edge = min(edge, 1.0 - cell.x);
      if (mod(floor(sides / 4.0), 2.0) >= 1.0) edge = min(edge, cell.y);
      if (mod(floor(sides / 8.0), 2.0) >= 1.0) edge = min(edge, 1.0 - cell.y);
      if (edge * uYardGrid.z < 0.13 + 0.86 * broad + 0.11 * fine) discard;
    }
  }
  #ifdef PLANTS
    // the painting: red how light, green how much it covers, blue what it is
    vec4 plant = texture2D(uPlants, vec2(
      (vPlantCell + clamp(vCardUv.x, 0.01, 0.99)) / ${PLANT_COLUMNS}.0,
      (float(PLANT_ROW) + 1.0 - clamp(vCardUv.y, 0.01, 0.99)) * 0.5));
    if (plant.g < 0.5) discard;
  #endif
  #ifdef BLADES
    // Feather the outermost pixel of the ribbon. Interior colour and depth stay opaque.
    float taper = mix(0.17, 0.065, vPane.y);
    float halfWidth = 0.5 * clamp((1.0 - vCardUv.y) / taper, 0.0, 1.0);
    float edge = halfWidth - abs(vCardUv.x - 0.5);
    float coverage = smoothstep(0.0, max(0.06, 1.25 * fwidth(edge)), edge);
    coverage *= mix(0.35, 1.0, smoothstep(0.0, 0.22, vCardUv.y));
  #endif
  vec3 n = normalize(vNormalV);
  #ifdef TREE
    // Let the camera pass through close sprays. Keep side branches as a
    // foreground frame and leave the shadow pass and collision mesh intact.
    float eyeDepth = -vTreeView.z;
    if (eyeDepth < 2.6 && floor(vCode) != ${color('bark')}.0) {
      vec2 offset = vTreeView.xy / max(eyeDepth, 0.08);
      float center = 1.0 - smoothstep(0.045, 0.52, dot(offset, offset));
      float reach = 0.55 + 1.55 * center;
      float cover = smoothstep(reach - 0.25, reach + 0.5, eyeDepth);
      if (cover <= fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;
    }
    // Break the outside of the foliage into little overlapping sprays. Where an outer
    // leaf is missing the depth buffer sees the next branch or the real sky behind it.
    float leafLift = 0.0;
    bool spray = vPane.x < -1.2 && vPane.x > -2.3;
    if (spray) {
      vec2 fanUv = vec2(vPane.x + 2.25, vPane.y);
      vec2 texelUv = fanUv * vec2(${SPRAY_PROFILES}.0, 1.0);
      vec2 du = dFdx(texelUv), dv = dFdy(texelUv);
      // Projected area divided by squared stretch. Close to edge-on the
      // mip average would otherwise turn a whole twig into a solid slash.
      float aspect = abs(du.x * dv.y - du.y * dv.x) / max(dot(du, du) + dot(dv, dv), 1e-10);
      float edge = 1.0 - smoothstep(0.15, 0.39, aspect);
      float nearLeaf = 1.0 - smoothstep(6.0, 30.0, eyeDepth);
      vec3 paint = texture2D(uCrownSprays, fanUv).rgb;
      // Vary coverage leaf by leaf as the camera moves past the edge.
      float edgeCut = edge * (0.77 + 0.19 * nearLeaf - 0.38 * (paint.g - 0.5));
      if (paint.r < 0.27 + 0.16 * nearLeaf + edgeCut) discard;
      leafLift = (paint.g - 0.56) * 0.56 + paint.b * 0.11 + (vCrownLayer - 1.0) * 0.053;
    }
    float silhouette = abs(dot(n, normalize(vTreeView)));
    if (!spray && eyeDepth < 78.0 && silhouette < 0.81 && floor(vCode) != ${color('bark')}.0) {
      vec3 p = vTreePosition;
      // Anchor both sprays to the bough. A projection onto the eye's tangent
      // makes the cutout race across a distant trunk as the camera orbits it.
      vec3 plane = cross(dFdx(p), dFdy(p));
      vec2 faceAt = vec2(p.x + 0.51 * p.z, p.y - 0.63 * p.z);
      vec2 sideAt = vec2(p.z - 0.45 * p.x, p.y + 0.65 * p.x);
      vec2 uv = abs(dot(plane,vec3(-0.51,0.63,1.0))) >= abs(dot(plane,vec3(1.0,-0.65,0.45)))
        ? faceAt : sideAt;
      vec2 sprigs = texture2D(uCanopyBrush, uv * 0.55).rg;
      float ink = floor(vCode) == ${color('cedar')}.0 ? sprigs.g : sprigs.r;
      float wash = texture2D(uCanopyBrush, vec2(p.z - 0.45 * p.x, p.y + 0.65 * p.x) * 0.81).b;
      float cut = clamp(0.36 + 1.13 * (0.51 - ink) + 0.88 * (0.51 - wash), 0.0, 0.8);
      // Feather the outer lobes well past the near-tree transition.
      // The two projections stay locked to the same branch as it recedes.
      if (silhouette < cut * (1.0 - smoothstep(33.0, 78.0, eyeDepth))) discard;
    }
  #endif
  #ifndef WIND
    // plants keep their upward normal on both sides; everything else shows its back face dark
    if (!gl_FrontFacing) n = -n;
  #endif
  float shade = clamp(dot(n, uLightDir) * 0.5 + 0.5 + uShadeBias, 0.0, 1.0);
  #ifdef INK_CREATURE
    float soft = clamp(dot(n, normalize(vec3(-0.4, 0.65, 0.8))) * 0.5 + 0.5, 0.0, 1.0);
    if (vPane.y > 0.75) {
      // Use the same luminous pigment band as a painted stroke.
      gl_FragColor = vec4(3.0 + soft, vCode, n.x, n.y);
      return;
    }
    shade = vPane.y > 0.25 ? 0.56 + 0.25 * soft + 0.19 * shade : mix(shade, soft, 0.32);
  #endif
  #ifdef INK_EYES
    if (vPane.y > 0.75) {
      // The eyes of an imported monster burn like the markings of the original four.
      gl_FragColor = vec4(3.5 + 0.5 * shade, vCode, n.x, n.y);
      return;
    }
  #endif
  #ifdef ATTACK_STROKE
    // Reserve a shade band above surface lighting for luminous attack pigment.
    gl_FragColor = vec4(3.0 + shade, vCode, n.x, n.y);
    return;
  #endif
  #ifdef TREE
    shade = clamp(shade + leafLift, 0.0, 1.0);
    if (floor(vCode) == ${color('bark')}.0) {
      if (eyeDepth < 17.0 && vTreePosition.y < 0.68) {
        vec2 ring = vTreePosition.xz;
        float height = vTreePosition.y;
        vec2 uv = vec2(dot(ring, vec2(0.49, 0.37)), height * 0.71);
        vec3 grain = texture2D(uCanopyBrush, uv).rgb;
        // Integer cycles close around the trunk. Fade the hairline cuts
        // as soon as a screen pixel spans a significant part of a ridge.
        float phase = 23.0 * atan(ring.y, ring.x + 0.00001) + 2.6 * grain.b
                    + 0.73 * sin(13.0 * height + 4.0 * ring.x);
        float width = 23.0 * length(fwidth(ring));
        float relief = (1.0 - smoothstep(0.75, 3.0, width)) * smoothstep(0.3, 0.72, dot(ring, ring));
        float groove = smoothstep(0.44, 0.98, cos(phase));
        float lip = smoothstep(0.54, 0.98, sin(phase));
        float cut = (0.15 * lip - 0.24 * groove) * (0.4 + grain.r);
        shade = clamp(shade + ((grain.b - 0.48) * 0.27 + relief * cut)
                      * (1.0 - smoothstep(0.33, 0.68, height))
                      * (1.0 - smoothstep(8.0, 17.0, eyeDepth)), 0.0, 1.0);
      }
    }
  #endif
  #ifdef CLOTH
    // Cloth is painted like the rest of the world: long soft strokes down the folds, and
    // light that breaks unevenly across them. Skin stays almost smooth.
    vec2 foldUv = vec2(vCloth.x + 0.6 * vCloth.z, vCloth.y * 0.35) * 3.2;
    vec2 dabUv = vec2(vCloth.z - 0.45 * vCloth.x, vCloth.y + 0.55 * vCloth.x) * 4.1;
    float folds = texture2D(uCanopyBrush, foldUv).b - 0.48;
    float dabs = texture2D(uCanopyBrush, dabUv * 0.7 + 0.37).b - 0.46;
    float code = floor(vCode);
    bool skin = code == ${color('skinLight')}.0 || code == ${color('skinWarm')}.0 || code == ${color('skinDeep')}.0;
    shade += (folds * 0.09 + dabs * 0.04) * (skin ? 0.3 : 1.0);
    #ifdef CHARACTER_PAINT
      float slot = floor(vCharacterMaterial + 0.5);
      #ifdef DUO_FINISH
        // The same dye can cover skin, brocade, and a polished clasp.
        // Select weave from the authored material, independently of the dye.
        float finish = vFinish.w;
        slot = finish < 0.18 ? 0.0 : finish < 0.28 ? 1.0 : finish < 0.40 ? 3.0 :
          abs(finish - 0.66) < 0.01 ? 2.0 : 4.0;
      #endif
      vec3 weights = pow(abs(normalize(vPaintNormal)), vec3(4.0));
      weights /= max(0.001, weights.x + weights.y + weights.z);
      // Rest-space triplanar coordinates deform with the skinned mesh, avoiding
      // texture swimming and the stretched seams of generated box UVs.
      vec3 at = vCloth * (slot < 0.5 ? 2.8 : slot < 1.5 ? 2.0 : 1.6);
      float grain = slot > 3.5 ? 0.0 : materialGrain(at.zy, slot) * weights.x
                  + materialGrain(at.xz, slot) * weights.y
                  + materialGrain(at.xy, slot) * weights.z;
      float strength = slot < 0.5 ? 0.28 : slot < 1.5 ? 0.20 : slot < 2.5 ? 0.07 : 0.24;
      shade += grain * strength * uCharacterPaintReady;
    #endif
  #endif
  // In the shadow of something: as dark as a face turned away from the sun. The paint pass
  // draws a firm edge where the shade crosses a narrow band just above one half (see its
  // light); a shadow's soft edge is spread over that band, so the whole of it shows as a
  // smooth penumbra instead of the shadow map's steps.
  if (uShadowOn > 0.5 && shade > 0.47) {
    float sun = sunlight();
    #ifdef TREE
      float penumbra = smoothstep(0.49, 1.0, sun);
      shade = mix(min(shade, 0.47 + 0.14 * sun), shade, penumbra);
    #else
      if (sun < 1.0) shade = min(shade, 0.47 + 0.14 * sun);
    #endif
  }
  #ifdef WIND
    // a tuft is dark down among the stems and catches the light at the tips
    shade = clamp(shade * mix(0.69, 1.13, vTip), 0.0, 1.0);
    #ifdef BLADES
      // A folded leaf with a fine central vein. Fade the vein before it
      // becomes thinner than a pixel.
      float rib = abs(vCardUv.x - 0.5);
      float vein = (1.0 - smoothstep(0.02, 0.09, rib)) * (1.0 - smoothstep(0.05, 0.25, fwidth(vCardUv.x)));
      shade *= mix(0.91, 1.07, vCardUv.y) * (1.0 - 0.18 * rib + 0.14 * vein);
    #endif
    // a gust turns the blades over and a wave of light runs across the meadow
    shade = clamp(shade + vGust * vTip * 0.11, 0.0, 1.0);
  #endif
  #ifdef PLANTS
    float code = vCode;
    #if PLANT_ROW == 1
      // a wildflower: its instance's pigment washed into the petals (thin where the painting
      // is pale, see the paint pass's petals), a yellow centre, the rest stem and leaf
      float colour = fract(vCode);
      if (plant.b > 0.75) code = ${color('yellow')}.0 + colour;
      else if (plant.b > 0.25) code = ${2 * MAX_COLORS}.0 + floor(vCode) + clamp((plant.r - 0.5) * 1.2, 0.06, 0.55);
      else {
        code = ${color('sprout')}.0 + colour;
        shade *= mix(0.8, 1.06, plant.r);
      }
      gl_FragColor = vec4(shade, code, n.x, n.y);
    #else
      // a tuft of grass: the painting's lights and darks over the blade's own shading, and
      // its cut edge feathered like a blade's
      shade = clamp(shade * mix(0.72, 1.0, plant.r), 0.0, 1.0);
      gl_FragColor = vec4(shade, code, 2.0 + vTip * vGust * 0.75, smoothstep(0.5, 0.85, plant.g));
    #endif
  #elif defined(FISH)
    vec3 pigment = texture2D(uFishPaint, vCardUv).rgb;
    gl_FragColor = vec4(shade, pigment.g, -2.0 - pigment.r, pigment.b);
  #elif defined(BLADES)
    // Reserve the top of the grass marker for seed heads. Keep the
    // palette fraction intact so they match the surrounding meadow.
    float marker = 2.0 + vTip * vGust * 0.75;
    if (vPane.y > 0.5 && vCardUv.y > 0.73) marker = 2.80 + 0.18 * smoothstep(0.73, 0.96, vCardUv.y);
    gl_FragColor = vec4(shade, vCode, marker, coverage);
  #elif defined(TREE)
    float tag = floor(vCode) == ${color('bark')}.0 ? 12.0 : (spray ? 8.0 : 4.0);
    // Separate normal bands for the sheltered interior and exposed tips.
    if (spray && abs(vCrownLayer - 1.0) > 0.5) tag = vCrownLayer < 1.0 ? 16.0 : 20.0;
    // Leaf normals follow the canopy, including the half turned away
    // from the viewer. Retain the sign in a separate G-buffer band.
    if (spray && n.z < 0.0) tag += 24.0;
    gl_FragColor = vec4(shade, vCode, n.x, n.y - tag);
  #elif defined(CLOTH)
    // the normal's x lifted out of range marks a figure for the paint pass (renderer.ts),
    // which keeps building treatments (painted walls, paving) off people
    gl_FragColor = vec4(shade, vCode, n.x + 4.0, n.y);
  #else
    #ifdef BOAT
      gl_FragColor = vec4(shade, vCode, -8.0 + atan(vPane.x), vPane.y);
    #else
      if (vPane.x < -32.0) gl_FragColor = vec4(shade, vCode, packTile(n.xy, roofTile(vec2(vPane.x + 64.0, vPane.y))));
      else gl_FragColor = vPane.x > 0.5 ? vec4(shade, vCode, 7.0 + vPane.x, vPane.y) : vec4(shade, vCode, n.x, n.y + 4.0*vTilled);
    #endif
  #endif
    #ifdef CHARACTER_ALBEDO
      // GLTFLoader marks base colour as sRGB; hardware sampling returns linear RGB.
      // The paint pass works in the palette's display space. Keep each colour byte
      // and four bits per normal component; integers up to 2047 survive RGBA16F.
      #ifdef INK_WINGS
        vec3 albedo = sRGBTransferOETF(vec4(vCharacterTint,1.0)).rgb;
        // Fine barbs follow the shaft in feather space and fade below a
        // pixel, keeping the long sweeps of colour stable as the wing banks.
        // Thin vanes transmit some skylight on the shaded underside.
        shade += 0.21 * (1.0 - shade) * (1.0 - shade);
        float vane = abs(vCardUv.x);
        float barb = 32.0 * (vCardUv.y - 0.105 * vane);
        float detail = (1.0 - smoothstep(0.18, 0.48, fwidth(barb))) * smoothstep(0.06, 0.26, vane);
        albedo *= 1.0 + 0.057 * detail * sin(6.2831853 * barb);
        float sheen = 1.0 - smoothstep(0.05, 0.44, abs(n.y - 0.38 * n.x - 0.25));
        albedo += (0.05 * sheen + 0.055 * smoothstep(0.74, 1.0, vCardUv.y)) * vec3(0.78, 0.93, 1.0);
      #else
        vec3 albedo = sRGBTransferOETF(texture2D(uCharacterAlbedo, vCardUv)).rgb * vCharacterTint;
        #ifdef FADED_ALBEDO
          // Sun-faded dyes: open the near-black folds, keep the light parts where they are.
          float depth = max(dot(albedo, vec3(0.30, 0.59, 0.11)), 0.02);
          albedo *= pow(depth, -0.38) * mix(0.80, 1.0, smoothstep(0.1, 0.5, depth));
          albedo = mix(min(albedo, 0.96), vec3(dot(albedo, vec3(0.30, 0.59, 0.11))), 0.24);
          albedo = mix(albedo, vec3(0.90, 0.83, 0.69), 0.07);
        #endif
        #ifdef INKED_ALBEDO
          // Cloth and armour soak up the ink; bone stays dry, and too grey to pass for skin.
          float tone = dot(albedo, vec3(0.30, 0.59, 0.11));
          albedo = mix(vec3(0.07, 0.075, 0.13) + tone * vec3(0.20, 0.24, 0.36),
            mix(vec3(tone), albedo, 0.3) * vec3(1.0, 0.99, 0.93), smoothstep(0.46, 0.68, tone));
        #endif
      #endif
      #if defined(CHARACTER_PAINT) && defined(CLOTH)
        // Vary the pigments as well as the lighting so the weave survives
        // in shade. Use the existing rest-space paint samples.
        if (slot < 1.5 || slot == 3.0) {
          #ifdef DUO_PORTRAIT
            // These garments already carry their own woven patterns.
            albedo *= 1.0 + grain * uCharacterPaintReady * 0.14 + folds * 0.04;
          #else
            albedo *= 1.0 + grain * uCharacterPaintReady * 0.49 + folds * 0.11;
          #endif
        }
        if (vPane.x >= 1.0) {
          vec2 uv = vec2(vPane.x - 1.5, vPane.y);
          float fall = 1.0 - uv.y;
          float pleat = sin(uv.x * (30.0 - 5.0 * fall) + folds * 0.62 + uv.y * 1.9);
          albedo *= mix(vec3(0.65, 0.74, 0.85), vec3(1.09, 1.05, 0.97), uv.y);
          albedo *= 1.0 + 0.081 * pleat * fall;
          // A pair of gold threads and an embroidered three-leaf sprout.
          float hem = uv.y - 0.22 * abs(uv.x);
          float line = min(abs(hem - 0.062), abs(hem - 0.098) + 0.005);
          float thread = 1.0 - smoothstep(0.007, 0.018, line);
          vec2 leaf = vec2(abs(uv.x), uv.y - 0.47);
          float blade = length(vec2(leaf.x * 6.5, (leaf.y - 0.55 * leaf.x) * 25.0));
          float bud = length(vec2(leaf.x * 23.0, (leaf.y - 0.105) * 13.0));
          float stitch = 1.0 - smoothstep(0.81, 1.06, min(blade, bud));
          stitch = max(stitch, (1.0 - smoothstep(0.008, 0.019, leaf.x)) *
                        smoothstep(-0.124, -0.101, leaf.y) * (1.0 - smoothstep(0.05, 0.09, leaf.y)));
          vec3 gold = vec3(0.98, 0.79, 0.43) * (0.91 + folds * 0.3);
          albedo = mix(albedo, gold, max(stitch, thread) * (1.0 - smoothstep(9.0, 22.0, vClothDepth)) * 0.86);
        }
      #endif
      #ifdef DUO_FINISH
        // The finish map stores absorption, wet roughness, reflectivity and material ID.
        float kind = vFinish.w;
        float skinMask = 1.0 - smoothstep(0.008, 0.017, abs(kind - 0.66));
        float gilt = 1.0 - smoothstep(0.015, 0.034, abs(kind - 0.57));
        float fibre = 1.0 - smoothstep(0.025, 0.052, abs(kind - 0.32));
        float silk = 1.0 - smoothstep(0.14, 0.21, kind);
        float key = smoothstep(0.16, 0.8, shade);
        float edge = 1.0 - smoothstep(0.06, 0.63, abs(n.z));
        float halfDot = max(0.0, dot(n, normalize(uLightDir + vec3(0.0, 0.0, 1.01))));
        float gleam = pow(halfDot, mix(68.0, 14.0, vFinish.y));
        float band = 1.0 - smoothstep(0.02, 0.24, abs(n.y - 0.36 + 0.14 * n.x));
        float water = uDuoWet;
        #ifdef CLOTH
          // Pigment pools in the folds. Use bind-space noise so patches travel with the garment.
          water = clamp(water + water * (1.0 - water) * (folds + dabs), 0.0, 1.0);
        #endif
        albedo *= 1.0 - 0.56 * vFinish.x * water;
        albedo *= 1.0 + skinMask * vec3(0.060, 0.031, 0.027);
        #ifdef DUO_PORTRAIT
          vec2 finishMap = texture2D(uPortraitFinish, vCardUv).gb;
          vec3 glow = texture2D(uPortraitGlow, vCardUv).rgb;
          albedo += portraitAccent(albedo,n,uLightDir,kind,key,water,finishMap);
          albedo += glow * (0.23 - 0.12 * key);
          // Preserve the small painted highlights when the face turns away.
          if (kind > 0.94) shade = mix(shade, 0.76, 0.52);
        #else
        albedo += vec3(1.0, 0.87, 0.60) * gilt * (0.30 * gleam + 0.09 * edge) * key;
        albedo += (0.24 + 0.76 * key) * (1.0 - 0.6 * water) *
          (vec3(0.060, 0.063, 0.091) * fibre * (band + 0.56 * edge)
          + albedo * silk * (0.09 * band + 0.065 * edge));
        #endif
        albedo += vec3(0.65, 0.83, 1.0) * water * vFinish.z * (0.18 * gleam + 0.09 * edge) * key;
      #endif
      vec3 rgb = floor(clamp(albedo, 0.0, 1.0) * 255.0 + 0.5);
      vec2 xy = floor(clamp(n.xy * 0.5 + 0.5, 0.0, 1.0) * 15.0 + 0.5);
      float red = rgb.r + 256.0 * floor(xy.x * 0.5);
      float pigment = floor(vCode + 0.001);
      bool bareSkin = pigment == ${color('skinLight')}.0 || pigment == ${color('skinWarm')}.0 || pigment == ${color('skinDeep')}.0;
      #ifdef DUO_FINISH
        bareSkin = skinMask > 0.5;
      #endif
      gl_FragColor = vec4(shade, bareSkin ? -1.0 - red : red,
        -16.0 - rgb.b * 4.0 - dot(mod(xy, 2.0), vec2(2.0, 1.0)),
        rgb.g + 256.0 * floor(xy.y * 0.5));
    #endif
    #ifdef PROP_ALBEDO
      // Each half-float stores an integer up to 2047 exactly. Keep the world
      // pigment (five bits), normal (four bits per axis) and interpolated RGB.
      vec3 rgb = floor(clamp(sRGBTransferOETF(vec4(vPropAlbedo, 1.0)).rgb, 0.0, 1.0) * vec3(127.0, 127.0, 63.0) + 0.5);
      vec2 xy = floor(clamp(n.xy * 0.5 + 0.5, 0.0, 1.0) * 15.0 + 0.5);
      gl_FragColor = vec4(-2.0 - shade, rgb.r + 128.0 * xy.x,
        rgb.b + 64.0 * floor(vCode + 0.001), rgb.g + 128.0 * xy.y);
    #endif
    #ifdef LOCAL_TRANSFORM_BODY
      float coverage = smoothstep(0.25, 0.85, vClothDepth);
      float dissolveThreshold = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      if (coverage <= dissolveThreshold) discard;
    #endif
    #ifdef CHARACTER_PAINT
      if (uInfectionHeight > -1e6) {
        float edge = 0.065 * sin(vGroundAt.x * 11.0) + 0.035 * sin(vGroundAt.y * 17.0);
        if (vInkHeight + edge < uInfectionHeight) gl_FragColor = vec4(shade, ${color('ink')}.9, n.x + 4.0, n.y);
      }
    #endif
}`;

/** A 1×1 all-zero state texture for meshes that never use surfaces. */
let emptyState: THREE.DataTexture | null = null;
function empty(): THREE.DataTexture {
  if (!emptyState) {
    emptyState = new THREE.DataTexture(new Uint8Array(1), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
    emptyState.needsUpdate = true;
  }
  return emptyState;
}

export interface InkMaterialOptions {
  boat?: boolean;
  tree?: boolean;
  fishPaint?: THREE.Texture;
  state?: SurfaceStateTexture;
  yardGrid?: THREE.Vector3;
  side?: THREE.Side;
  shadeBias?: number;
  /** World-space gust strength and lateral wind for grass and flowers. */
  wind?: THREE.Texture;
  /** Merged reed stems carry individual world-space wind roots. */
  reeds?: boolean;
  waterweed?: boolean;
  /** Shaped grass ribbons with a soft edge instead of a cutout texture. */
  blades?: boolean;
  /** A world-anchored field with a bounded drawing radius and seasonal density. */
  field?: FieldUniforms;
  /** Instanced figures in cloth (player characters): brush strokes painted on each part. */
  cloth?: boolean;
  /** Fixed first-person framing without stretching mesh proportions or normals. */
  viewModel?: boolean;
  /** Painted plants from the plant atlas, as cards that face the eye: a row of the atlas. */
  plants?: 'tufts' | 'flowers';
}

/** Shared, live uniforms for a field of plants (the owner updates the values each frame). */
export interface FieldUniforms {
  /** The player's position: the field's middle. */
  readonly uField: { value: THREE.Vector3 };
  /** Distances where the outer coverage fade begins and ends (metres). */
  readonly uFieldFade: { value: THREE.Vector2 };
  /** Share of this plant population visible this season, 0..1. */
  readonly uDensity: { value: number };
  /** A flower sea's field instead: how far each kind is in bloom (see grass.ts). */
  readonly uBloom?: { value: THREE.Vector4 };
  readonly uMeadowPress?: { value: THREE.Vector4[] };
  readonly uMeadowCount?: { value: number };
}

export function makeInkMaterial(opts: InkMaterialOptions = {}): THREE.ShaderMaterial {
  const fieldCoordinates = opts.field
    ? {
        uFieldCameraOffset: { value: new THREE.Vector3() },
        uFieldWindAtCamera: { value: new THREE.Vector2() },
        uFieldRestOffset: { value: new THREE.Vector4() },
        uMeadowPress: opts.field.uMeadowPress ?? { value: Array.from({ length: MEADOW_CONTACTS }, () => new THREE.Vector4()) },
        uMeadowCount: opts.field.uMeadowCount ?? { value: 0 },
        uFieldViewShadowMatrix: { value: new THREE.Matrix4() },
      }
    : undefined;
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uLightDir: shared.uLightDir,
      uRestArea: shared.uRestArea,
      uRestDirection: shared.uRestDirection,
      uCities: shared.uCities,
      uCityCount: shared.uCityCount,
      uWells: shared.uWells,
      uWellCount: shared.uWellCount,
      uInfluenceInner: shared.uInfluenceInner,
      uInfluenceOuter: shared.uInfluenceOuter,
      uDomainMix: shared.uDomainMix,
      uShadowMap: shared.uShadowMap,
      uReversedDepth: shared.uReversedDepth,
      uYardGrid: { value: opts.yardGrid ?? new THREE.Vector3(0, 0, 1) },
      uShadowMatrix: shared.uShadowMatrix,
      uViewShadowMatrix: shared.uViewShadowMatrix,
      uInvViewLocal: shared.uInvViewLocal,
      uOrigin: shared.uOrigin,
      uPlanetBend: shared.uPlanetBend,
      uShadowTexel: shared.uShadowTexel,
      uShadowOn: shared.uShadowOn,
      uTime: shared.uTime,
      uWind: shared.uWind,
      ...(opts.wind
        ? { uWindDrift: shared.uWindDrift, uWindMap: { value: opts.wind } }
        : {}),
      uCanopyBrush: shared.uCanopyBrush,
      ...(opts.tree ? { uCrownSprays: shared.uCrownSprays } : {}),
      ...(opts.plants ? { uPlants: shared.uPlants } : {}),
      uState: { value: opts.state?.texture ?? empty() },
      uStateWidth: { value: opts.state?.width ?? 1 },
      uShadeBias: { value: opts.shadeBias ?? 0 },
      ...(opts.viewModel ? { uViewScale: { value: 1 } } : {}),
      ...(opts.fishPaint ? { uFishPaint: { value: opts.fishPaint } } : {}),
      ...(opts.field
        ? { ...opts.field, uSeaTemp: shared.uSeaTemp, uFreshSnow: shared.uFreshSnow,
            uDryClimate: shared.uDryClimate, uCoastClimate: shared.uCoastClimate, uWarm: shared.uWarm }
        : {}),
      ...fieldCoordinates,
    },
    vertexShader: vert,
    fragmentShader: frag,
    defines: {
      ...(opts.tree ? { TREE: '' } : {}),
      ...(opts.fishPaint ? { FISH: '' } : {}),
      ...(opts.waterweed ? { WATERWEED: '' } : {}),
      ...(opts.wind ? { WIND: '' } : {}),
      ...(opts.reeds ? { REEDS: '' } : {}),
      ...(opts.blades ? { BLADES: '' } : {}),
      ...(opts.field ? { FIELD: '' } : {}),
      ...(opts.field?.uBloom ? { SEA: '' } : {}),
      ...(opts.cloth ? { CLOTH: '' } : {}),
      ...(opts.boat ? { BOAT: '' } : {}),
      ...(opts.viewModel ? { VIEW_MODEL: '' } : {}),
      ...(opts.plants ? { PLANTS: '', PLANT_ROW: opts.plants === 'tufts' ? 0 : 1 } : {}),
    },
    side: opts.side ?? THREE.FrontSide,
  });
  if (fieldCoordinates && opts.field) {
    const field = opts.field;
    const eye = new THREE.Vector3();
    let lastFrame = -1;
    let lastCamera: THREE.Camera | undefined;
    // All patches share camera-relative values. Upload once per render, rather than
    // forcing all material uniforms (including city arrays) to upload for every patch.
    material.onBeforeRender = (renderer, _scene, camera) => {
      if (lastFrame === renderer.info.render.frame && lastCamera === camera) return;
      lastFrame = renderer.info.render.frame;
      lastCamera = camera;
      eye.setFromMatrixPosition(camera.matrixWorld);
      fieldCoordinates.uFieldCameraOffset.value.copy(field.uField.value).sub(eye);
      fieldCoordinates.uFieldWindAtCamera.value.set(
        (eye.x - shared.uWindDrift.value.x) % 96,
        (eye.z - shared.uWindDrift.value.y) % 96,
      );
      const rest = fieldCoordinates.uFieldRestOffset.value.copy(shared.uRestArea.value);
      rest.x -= eye.x;
      rest.y -= eye.y;
      rest.z -= eye.z;
      fieldCoordinates.uFieldViewShadowMatrix.value.multiplyMatrices(
        shared.uShadowMatrix.value,
        camera.matrixWorld,
      );
      material.uniformsNeedUpdate = true;
    };
  }
  return material;
}

export function makeInkCreatureMaterial(): THREE.ShaderMaterial {
  const material = makeInkMaterial();
  material.defines.INK_CREATURE = '';
  return material;
}

/** Imported monsters: ordinary paint, except where aPane.y marks a luminous eye. */
export function makeInkAnimalMaterial(): THREE.ShaderMaterial {
  const material = makeInkMaterial();
  material.defines.INK_EYES = '';
  return material;
}

/** GPU-instanced VAT crowd material for hordes of identical monsters (0 CPU skinning). */
export function makeVatAnimalMaterial(
  vatTexture: THREE.DataTexture,
  texWidth: number,
  rowsPerFrame: number,
): THREE.ShaderMaterial {
  const material = makeInkMaterial();
  material.defines.INK_EYES = '';
  material.defines.VAT_ANIM = '';
  material.uniforms.uVatTex = { value: vatTexture };
  material.uniforms.uVatGrid = { value: new THREE.Vector2(texWidth, rowsPerFrame) };
  return material;
}

export function makeWingMaterial(): THREE.ShaderMaterial {
  const material = makeInkMaterial({ side: THREE.DoubleSide });
  material.defines.CHARACTER_ALBEDO = '';
  material.defines.INK_WINGS = '';
  return material;
}

/**
 * The CPU keeps each surface's target state. The GPU receives just the displayed
 * domain blend, from 0 (Xuanmo) to 255 (Minglan), updated at most once per frame.
 */
export class SurfaceStateTexture {
  static readonly WIDTH = 256;
  private static readonly FADE_SECONDS = 2.4;
  readonly width = SurfaceStateTexture.WIDTH;
  readonly texture: THREE.DataTexture;
  private readonly data: Uint8Array;
  private readonly states: Uint8Array;
  private readonly fading = new Map<number, { from: number; to: number; age: number }>();

  constructor(surfaceCount: number, initial: number) {
    this.states = new Uint8Array(surfaceCount).fill(initial);
    const rows = Math.max(1, Math.ceil(surfaceCount / this.width));
    this.data = new Uint8Array(this.width * rows);
    if (initial) this.data.fill(255, 0, surfaceCount);
    this.texture = new THREE.DataTexture(this.data, this.width, rows, THREE.RedFormat, THREE.UnsignedByteType);
    this.texture.needsUpdate = true;
  }

  /** The target changes immediately, even if the transition has yet to start. */
  get(surface: number): number {
    return this.states[surface] ?? 0;
  }

  set(surface: number, state: number, fadeDelay = 0): void {
    if (this.states[surface] === state) return;
    this.states[surface] = state;
    // Reversals start at the visible value, including during a delayed transition.
    const from = this.data[surface]!;
    const to = state ? 255 : 0;
    if (from === to) this.fading.delete(surface);
    else this.fading.set(surface, { from, to, age: -Math.max(0, fadeDelay) });
  }

  update(dt: number): void {
    let changed = false;
    for (const [surface, fade] of this.fading) {
      fade.age += dt;
      if (fade.age <= 0) continue;
      const t = THREE.MathUtils.smoothstep(fade.age, 0, SurfaceStateTexture.FADE_SECONDS);
      const value = Math.round(THREE.MathUtils.lerp(fade.from, fade.to, t));
      if (value !== this.data[surface]) {
        this.data[surface] = value;
        changed = true;
      }
      if (t === 1) this.fading.delete(surface);
    }
    if (changed) this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
