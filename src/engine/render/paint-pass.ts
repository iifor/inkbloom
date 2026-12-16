// The paint pass's material and its fixed inputs: the palette, the seasons, the noise lattice
// and the river table, wired to the shader in paint-shader.ts. The renderer sets the rest of
// its uniforms (camera, weather, time of day) every frame.
import * as THREE from 'three';
import { type ColorDef, MAX_COLORS, PALETTE, color } from '@/content/palette';
import { SEASONS } from '@/content/seasons';
import { TUNING } from '@/content/tuning';
import { CURRENT_STEP } from '@/world/wilderness/water-current';
import type { Daylight } from './daylight';
import { shared } from './ink-material';
import { LAMP_COUNT } from './lamps';
import { COAST_SAMPLES, DAB_COUNT, NOISE_SIZE, SEA_DIRECTIONS, paintVert, postFrag } from './paint-shader';
import { RIVER_SAMPLES } from './water-paint';

/** G holds a tile of irregular brush marks. The closest two cell centres blend
 * at a soft edge. Wrap their identities, keeping distances in the local cell. */
function bakeDabs(data: Uint8Array): void {
  const scale = DAB_COUNT / NOISE_SIZE;
  for (let y = 0; y < NOISE_SIZE; y++) {
    const v = (y + 0.5) * scale;
    for (let x = 0; x < NOISE_SIZE; x++) {
      const u = (x + 0.5) * scale;
      let best = Infinity, second = Infinity, tone = 0, nextTone = 0;
      for (let j = Math.floor(v) - 1; j <= Math.floor(v) + 1; j++) {
        for (let i = Math.floor(u) - 1; i <= Math.floor(u) + 1; i++) {
          // Three independent bytes from the already seeded red channel.
          const row = (j + DAB_COUNT) % DAB_COUNT;
          const cell = 6 * (row * DAB_COUNT + (i + DAB_COUNT) % DAB_COUNT);
          const dx = i + 0.85 * data[cell]! / 255 - u;
          const dy = j + 0.85 * data[cell + 2]! / 255 - v;
          const dd = dx * dx + dy * dy;
          if (dd < best) {
            second = best;
            nextTone = tone;
            best = dd;
            tone = data[cell + 4]!;
          } else if (dd < second) {
            second = dd;
            nextTone = data[cell + 4]!;
          }
        }
      }
      const t = Math.min(1, (Math.sqrt(second) - Math.sqrt(best)) / 0.3);
      const blend = 0.5 * (1 - t * t * (3 - 2 * t));
      data[2 * (y * NOISE_SIZE + x) + 1] = Math.round(tone + (nextTone - tone) * blend);
    }
  }
}

/** Keep the original noise sequence in R. Both channels share bilinear filtering and wrapping. */
export function makeNoise(): THREE.DataTexture {
  const data = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 2);
  let h = 0x9e3779b9;
  for (let i = 0; i < data.length; i += 2) {
    // xorshift32
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    data[i] = (h >>> 0) & 0xff;
  }
  bakeDabs(data);
  const t = new THREE.DataTexture(data, NOISE_SIZE, NOISE_SIZE, THREE.RGFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

export interface PaintInputs {
  /** The G-buffer and its depth. */
  readonly scene: THREE.Texture;
  readonly depth: THREE.DepthTexture;
  readonly noise: THREE.Texture;
  readonly rivers: THREE.Texture;
  readonly wakes: THREE.Texture;
  readonly wakeBounds: THREE.Vector3;
  readonly canopyBrush: THREE.Texture;
  /** The painted surface tiles and the cumulus atlas (painted-textures.ts). */
  readonly surfaces: THREE.Texture;
  readonly clouds: THREE.Texture;
  /** Painted rooms behind lit windows. */
  readonly interiors: THREE.Texture;
  readonly camera: THREE.PerspectiveCamera;
  /** Sun, sky and shade; its vectors become the pass's uniforms. */
  readonly day: Daylight;
  /** Wind travel in metres, for cloud drift. */
  readonly drift: THREE.Vector2;
  readonly year: number;
  readonly seaTemp: number;
  /** Flower seas near by and their edges' lobes (SEA_SLOTS each; see paint-shader.ts). */
  readonly seas: readonly THREE.Vector4[];
  readonly seaLobes: readonly THREE.Vector4[];
}

export function makePaintMaterial(o: PaintInputs): THREE.ShaderMaterial {
  const colors = Array.from({ length: MAX_COLORS }, (_, i) => {
    const c = PALETTE[i]?.rgb ?? [1, 0, 1];
    return new THREE.Vector3(c[0], c[1], c[2]);
  });
  const perColor = (f: (c: ColorDef) => number, fallback: number): number[] =>
    Array.from({ length: MAX_COLORS }, (_, i) => {
      const c = PALETTE[i] as ColorDef | undefined;
      return c ? f(c) : fallback;
    });
  return new THREE.ShaderMaterial({
    uniforms: {
      tScene: { value: o.scene },
      tDepth: { value: o.depth },
      uRes: { value: new THREE.Vector2(2, 2) },
      uNear: { value: o.camera.near },
      uFar: { value: o.camera.far },
      uReversedDepth: shared.uReversedDepth,
      uShaftMap: shared.uShadowMap,
      uViewShadowMatrix: shared.uViewShadowMatrix,
      uShadowOn: shared.uShadowOn,
      uPlanetBend: shared.uPlanetBend,
      uOpenSea: { value: 0 },
      uCoastCentre: { value: new THREE.Vector2() },
      uLocalShore: { value: new Float32Array(COAST_SAMPLES ** 2) },
      uSurfGrid: { value: new THREE.Vector4() },
      uSurfShore: { value: null },
      uCruiseCoast: { value: null },
      uCruiseGrid: { value: new THREE.Vector3() },
      uSeaHorizon: { value: new Float32Array(SEA_DIRECTIONS) },
      uNoise: { value: o.noise },
      uRivers: { value: o.rivers },
      uRiverGrid: { value: new THREE.Vector4(1e9, 1e9, CURRENT_STEP, RIVER_SAMPLES) },
      uColors: { value: colors },
      uSolid: { value: perColor((c) => (c.solid ? 1 : 0), 0) },
      uTexture: { value: perColor((c) => c.texture ?? 0.25, 0.25) },
      uInvProj: { value: new THREE.Matrix4() },
      uInvView: { value: new THREE.Matrix4() },
      uInvViewLocal: shared.uInvViewLocal,
      uFeetLocal: { value: new THREE.Vector3(0, -1e6, 0) },
      uOrigin: shared.uOrigin,
      uViewProj: { value: new THREE.Matrix4() },
      uSun: { value: o.day.dir },
      uSunColor: { value: o.day.sun },
      uShade: { value: o.day.shade },
      uZenith: { value: o.day.zenith },
      uHorizon: { value: o.day.horizon },
      uNight: { value: 0 },
      uCheapPaint: { value: false },
      uGlass: { value: color('glass') },
      uWater: { value: color('water') },
      uWildWater: { value: false },
      uWakeField: { value: o.wakes },
      uWakeBounds: { value: o.wakeBounds },
      uHasWakes: { value: false },
      uTread: { value: new THREE.Vector4(0, 0, -10, -10) },
      uGrass: { value: color('grass') },
      uSand: { value: color('sand') },
      uCities: shared.uCities,
      uCityCount: shared.uCityCount,
      uWells: shared.uWells,
      uWellCount: shared.uWellCount,
      uInfluenceInner: shared.uInfluenceInner,
      uInfluenceOuter: shared.uInfluenceOuter,
      uDomainMix: shared.uDomainMix,
      uArena: shared.uArena,
      uInkAreas: shared.uInkAreas,
      uInkAreaStrength: shared.uInkAreaStrength,
      uInkAreaCount: shared.uInkAreaCount,
      uWildOccupations: shared.uWildOccupations,
      uWildOccupationCount: shared.uWildOccupationCount,
      uRock: { value: color('rock') },
      uSnow: { value: color('snow') },
      uCedar: { value: color('cedar') },
      uCanopyBrush: { value: o.canopyBrush },
      uSurfaces: { value: o.surfaces },
      uClouds: { value: o.clouds },
      uInteriors: { value: o.interiors },
      uLamps: { value: Array.from({ length: LAMP_COUNT }, () => new THREE.Vector4()) },
      uSeasonKind: { value: perColor((c) => (c.season === 'meadow' ? 1 : c.season === 'leaf' ? 2 : 0), 0) },
      uMeadow: { value: SEASONS.map(({ meadow: m }) => new THREE.Vector4(...m.rgb, m.amount)) },
      uLeaf: { value: SEASONS.map(({ leaf: l }) => new THREE.Vector4(...l.rgb, l.amount)) },
      uLeafAlt: {
        value: SEASONS.map(({ leaf: l }) => new THREE.Vector4(...(l.alt ?? l.rgb), l.altShare ?? 0)),
      },
      uYear: { value: o.year },
      uStagger: { value: TUNING.season.stagger },
      uSeaTemp: shared.uSeaTemp,
      uLapse: { value: TUNING.season.lapse },
      uCloud: { value: 0 },
      uOvercast: { value: 0 },
      uFog: { value: 0 },
      uFlightMist: { value: 0 },
      uWet: { value: 0 },
      uFreshSnow: shared.uFreshSnow,
      uDryClimate: shared.uDryClimate,
    uCoastClimate: shared.uCoastClimate,
      uSoles: { value: null },
      uSoleSurface: { value: null },
      uSoleCount: { value: 0 },
      uPuddleHits: { value: null },
      uPuddleCount: { value: 0 },
      uSoleBounds: { value: null },
      uSandField: { value: null },
      uSandLift: { value: 0 },
      uDrift: { value: o.drift },
      uWind: shared.uWind,
      uWindAtOrigin: shared.uWindAtOrigin,
      uCloudShade: { value: 0 },
      uRainbow: { value: 0 },
      uFrost: { value: 0 },
      uRainfall: { value: 0 },
      uSeas: { value: o.seas },
      uSeaLobes: { value: o.seaLobes },
      uWarm: shared.uWarm,
      uSkyDomain: { value: 1 },
      uTime: { value: 0 },
    },
    vertexShader: paintVert,
    fragmentShader: postFrag,
    depthTest: false,
    depthWrite: false,
  });
}

/** One target and one set of live uniforms for all three programs. In particular,
 * a camera or weather update must reach every draw before the brush pass reads it.
 * Keeping them in one scene also precompiles all three during the existing warm-up. */
export function makePaintScene(surface: THREE.ShaderMaterial): THREE.Scene {
  const scene = new THREE.Scene();
  const quad = new THREE.PlaneGeometry(2, 2);
  const variant = (define: 'PAINT_SKY' | 'PAINT_WATER') =>
    new THREE.ShaderMaterial({
      defines: { [define]: 1 },
      uniforms: surface.uniforms,
      vertexShader: surface.vertexShader,
      fragmentShader: surface.fragmentShader,
      depthTest: false,
      depthWrite: false,
    });
  const layers = [variant('PAINT_SKY'), surface, variant('PAINT_WATER')];
  for (const [order, material] of layers.entries()) {
    const mesh = new THREE.Mesh(quad, material);
    mesh.renderOrder = order;
    scene.add(mesh);
  }
  return scene;
}
