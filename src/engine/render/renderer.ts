// Painted renderer. The scene is drawn into a G-buffer (see ink-material.ts) plus depth, then a
// full-screen pass paints it like a hand-painted animation background: sunlight and blue-violet
// shade with a firm, brushed edge between them, hand-painted brushwork on every surface (tiles,
// plaster, paving, timber and stone from painted textures, see painted-textures.ts; strong in
// grass and leaves, faint on plaster), soft contact shadows in corners, a painted sky with
// towering cumulus and blue-white haze in the distance. The background has no outlines; people are
// cels with a thin warm line. Territory blends between sunlit plaster and cool ink washes.
// A final FXAA pass smooths polygon edges.
// Ported from doodle-game's render.js; the colour model and the look are new.
// The passes live beside it: paint-shader.ts / paint-pass.ts (the paint pass, with its sky and
// water chunks in sky-paint.ts and water-paint.ts), brush-pass.ts, glow.ts and sun-shadows.ts.
import * as THREE from 'three';
import { LandmarkBeacon, renderLandmarkBeacons } from '@/systems/landmark-beacon';
import type { WorkProgress } from '@/game/loading';
import type { PlanetGeography } from '@/world/planet/geography';
import { WATER_LEVEL } from '@/world/wilderness/water-level';
import { waitForGpuFrame } from './frame-ready';
import { FootprintTrail } from './snow-trail';
import { PuddleRipples } from './puddle-paint';
import { BlowingSand } from './blowing-sand';
import { sandLift, type SandTerrain } from './sand-field';
import { lapseAt, marineInfluence, meanTemperature, snowCover, tropicalLatitude } from '@/world/climate/temperature';
import { windOrigin } from './wind-front';
import { GpuFrameQueue } from './frame-queue';
import { SurfSurvey } from './surf-survey';
import { CRUISE_SAMPLES, CRUISE_SPAN, CruiseCoastSurvey } from './cruise-coast';
import { TUNING } from '@/content/tuning';
import { FXAAShader } from 'three/examples/jsm/shaders/FXAAShader.js';
import { type Daylight, daylightAt } from './daylight';
import { ResolutionGovernor, budgetedPixelRatio } from './resolution';
import { ResumeResolution } from './resume-resolution';
import { Critters } from './critters';
import { SMOKE_CHIMNEYS, Steam } from './steam';
import { Birds } from './birds';
import { Precipitation } from './precipitation';
import { makeCanopyBrush } from './canopy-brush';
import { makeCrownSprays } from './crown-sprays';
import { disposeTree } from '../resources';
import { NO_SHADOW_LAYER, shared } from './ink-material';
import { makeBrushMaterial } from './brush-pass';
import { GlowPass } from './glow';
import { Lamps } from './lamps';
import { makeNoise, makePaintMaterial, makePaintScene } from './paint-pass';
import { PaintedTextures } from './painted-textures';
import { COAST_SAMPLES, COAST_STEP, SEA_DIRECTIONS, SEA_SLOTS } from './paint-shader';
import { PassTimer } from './pass-timer';
import { SunShadows } from './sun-shadows';
import { RiverTable } from './water-paint';
import { WakeField } from './wake-field';
import { WaterSpray } from './water-spray';

/** Most pixels drawn a frame at each quality, to start with: about 1800 x 1100, and 1550 x 970.
 * When frames keep up, automatic resolution raises it along with the pixel ratio. */
const PIXEL_BUDGET = { high: 2.0e6, low: 1.5e6 } as const;
/** Pixel ratio each quality starts at, and the most it goes up to while frames keep up (kept
 * below full retina 2x because the brush pass softens pixel edges while running per pixel). */
const PIXEL_RATIO = { high: { start: 1.1, most: 1.4 }, low: { start: 1, most: 1 } } as const;
const _grey = new THREE.Vector3();
const _avg = new THREE.Vector3();
const _eye = new THREE.Vector3();
const _size = new THREE.Vector2();
/** What a lightning flash adds to the light: a cold white-violet. */
const _flash = new THREE.Vector3(0.7, 0.72, 0.9);

export class InkRenderer {
  planet?: PlanetGeography;
  /** In an instance: a flat place of its own, with the painted ranges for a horizon. The globe,
   * its coasts, the villages' lamps and chimneys and everything else keyed to where things are
   * in the open world stay out of the picture. */
  enclosed = false;
  sandTerrain?: SandTerrain;
  readonly footprints = new FootprintTrail();
  readonly puddles = new PuddleRipples();
  /** Also used by the existing terrain inspection tools. */
  readonly snowTrail = this.footprints;
  private readonly sand: BlowingSand;
  private readonly lastSeaView = new THREE.Vector3(Infinity, Infinity, Infinity);
  private localCoastPlanet?: PlanetGeography;
  cruiseHeightAt?: (x: number, z: number) => number;
  private readonly cruiseCoast = new THREE.DataTexture(
    new Uint8Array(CRUISE_SAMPLES ** 2 * 2), CRUISE_SAMPLES, CRUISE_SAMPLES, THREE.RGFormat,
  );
  private readonly cruiseSurvey = new CruiseCoastSurvey();
  private readonly surfSurvey = new SurfSurvey();
  readonly renderer: THREE.WebGLRenderer;
  /** Cumulative submitted output, independent of simulation updates and render passes. */
  readonly frameStats = { frames: 0, calls: 0, triangles: 0 };
  private readonly frameQueue: GpuFrameQueue;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(78, 1, 0.08, TUNING.world.landscape.far);
  private readonly rt: THREE.WebGLRenderTarget;
  /** The painted frame, before anti-aliasing. */
  private readonly paintRt: THREE.WebGLRenderTarget;
  private readonly post: THREE.ShaderMaterial;
  private readonly fxaa: THREE.ShaderMaterial;
  private readonly postScene: THREE.Scene;
  private readonly fxaaScene = new THREE.Scene();
  /** Soft glow: bright parts at a quarter of the resolution, blurred both ways, added on top. */
  private readonly glow = new GlowPass();
  /** The frame after the brush pass, before FXAA. */
  private readonly brushRt: THREE.WebGLRenderTarget;
  private readonly brush: THREE.ShaderMaterial;
  private readonly brushScene = new THREE.Scene();
  /** Pixels between brush-filter taps at 900 px tall (scaled with the frame); quality sets it. */
  private brushSpread = 2.1;
  private readonly postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly clearColor = new THREE.Color(1, 0, 0);
  private pixelRatio: number;
  /** The quality setting's pixel ratio: the most the frame is ever drawn at. */
  private maxPixelRatio: number;
  /** The governor's scale the quality setting starts at (its start ratio over its most). */
  private startScale = 1;
  /** Most pixels drawn a frame (see resize). */
  private pixelBudget: number = PIXEL_BUDGET.high;
  /** Automatic resolution: how much of maxPixelRatio is drawn now. */
  private readonly governor = new ResolutionGovernor();
  private lastDeferred = 0;
  private readonly resumeResolution = new ResumeResolution();
  private resumeScale = 1;
  private quality: 'high' | 'low' = 'high';
  private qualityDpr = 0;
  /** Sun shadows: a depth map from the sun's side, covering a square around the camera. */
  private readonly shadows: SunShadows;
  private readonly canopyBrush = makeCanopyBrush();
  private readonly crownSprays = makeCrownSprays();
  private readonly noise = makeNoise();
  /** Hand-painted surface tiles and clouds for the paint pass. */
  private readonly painted: PaintedTextures;
  readonly texturesReady: Promise<void>;
  /** Surface velocities around the player for the water shader. */
  private readonly rivers = new RiverTable();
  private readonly wakes = new WakeField();
  private riverVelocity: ((x: number, z: number) => { x: number; z: number }) | null = null;
  private readonly spray: WaterSpray;
  /** The player's field of view; tools zoom relative to it and return to it. */
  baseFov = 78;
  /** The sky follows the local territory. Hour and declination place the sun.
   * Year (0..1) turns the plants and seaTemp (the day's mean
   * temperature at ground level, °C) sets where snow lies. */
  readonly atmosphere = {
    colour: 1,
    hour: 10,
    declination: 0,
    year: 0.375,
    seaTemp: 25,
    /** The weather where the player is, eased (see AtmosphereSystem): cloud cover, rain and
     * snow falling, mist, wet ground and fresh snow (0..1), wind (m/s) and a lightning flash. */
    weather: {
      cloud: 0,
      rain: 0,
      snowfall: 0,
      flurry: 0,
      fog: 0,
      wet: 0,
      freshSnow: 0,
      windX: 0,
      windZ: 0,
      flash: 0,
      /** Petals or leaves blowing about, and which season's colours they are. */
      litter: 0,
      litterSeason: 0,
      /** A rainbow could show (shown only while the sun is up and low enough), hoar frost. */
      rainbow: 0,
      frost: 0,
    },
    /** Subtle regional atmosphere tint (eased RGB multiplier for horizon/sun mood by continent). */
    moodTint: [1, 1, 1] as [number, number, number],
  };
  /** Wind travel in metres for cloud drift and the meadow wind map. */
  private readonly drift = new THREE.Vector2();
  private lastFrame = performance.now();
  /** How strongly broken cloud shades the ground, 0..1 (from `applyWeather`). */
  private cloudShade = 0;
  /** Rain, snow and lightning over the painted frame. */
  private readonly precipitation: Precipitation;
  /** Reused per-frame weather view passed to precipitation (avoids spreading `atmosphere.weather`). */
  private readonly precipWeather = {
    cloud: 0,
    rain: 0,
    snowfall: 0,
    flurry: 0,
    fog: 0,
    wet: 0,
    freshSnow: 0,
    windX: 0,
    windZ: 0,
    flash: 0,
    litter: 0,
    litterSeason: 0,
    rainbow: 0,
    frost: 0,
    night: 0,
  };
  /** Fireflies and butterflies in the air round the player (moved by the atmosphere system). */
  readonly critters: Critters;
  /** Steam off nearby hot springs (set by the atmosphere system). */
  readonly steam: Steam;
  /** Lit windows and chimneys of the houses now loaded (scenes add their meshes): the
   * nearest windows light the street at night, the nearest chimneys smoke. */
  readonly lamps = new Lamps();
  private readonly smoke: Steam;
  private readonly smokeAnchor = new THREE.Vector3();
  private lampFrame = 0;
  /** Flocks of birds wheeling high over the land (moved by the atmosphere system). */
  readonly birds: Birds;
  /** The nearest hot spring (x, z, radius; radius 0 for none): no snow lies round it. */
  readonly warmSpot = new THREE.Vector4();
  /** Flower seas near by, nearest first (set by the atmosphere system): x, z, radius (0 for
   * none), palette index + bloom × 0.9; and the phases of their edges' lobes. */
  readonly flowerSeas = Array.from({ length: SEA_SLOTS }, () => new THREE.Vector4());
  readonly flowerSeaLobes = Array.from({ length: SEA_SLOTS }, () => new THREE.Vector4());
  /** Sun, sky and shade for the current hour; its vectors are the post pass's uniforms. */
  private readonly day: Daylight = daylightAt(10);
  /** Height above ground while flying (0 on foot): drives high-altitude mist and skips ground passes. */
  flightAltitude = 0;
  /** Snapped world-space origin (multiples of 512m) for Float64->float32 precision cancellation. */
  private readonly renderOrigin = new THREE.Vector2(0, 0);
  /** GPU time per pass while profiling (see passTimes). */
  private readonly timer = new PassTimer();

  constructor(canvas: HTMLCanvasElement, textureProgress?: (done: number, total: number) => void) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: 'high-performance',
      stencil: false,
      // Depth runs from 1 at the eye to 0 far off, into a float buffer: precision then holds
      // all the way out, so a window frame a centimetre off its wall does not flicker on a
      // town a few hundred metres away. Where the browser cannot, depth runs the usual way.
      reverseDepthBuffer: true,
    });
    this.frameQueue = new GpuFrameQueue(this.renderer.getContext() as WebGL2RenderingContext);
    shared.uReversedDepth.value = this.renderer.capabilities.reverseDepthBuffer ? 1 : 0;
    this.shadows = new SunShadows(this.renderer.capabilities.reverseDepthBuffer);
    if (shared.uReversedDepth.value) {
      // three (r170) turns depth round with the clip range and the clear value still set for
      // the usual way: depth would land in 0.5..1 (no precision gained) and clear to the near
      // end. Put both right: clip depth to 0..1, and clear to the far end through three's own
      // state (a different value first, or it thinks nothing changed).
      const ext = this.renderer.extensions.get('EXT_clip_control');
      ext.clipControlEXT(ext.LOWER_LEFT_EXT, ext.ZERO_TO_ONE_EXT);
      const depth = this.renderer.state.buffers.depth;
      depth.setClear(0.5);
      depth.setClear(1);
    }
    if (!this.renderer.extensions.has('EXT_color_buffer_float')) {
      this.renderer.dispose();
      throw new Error('需要支持浮点渲染目标的 WebGL 2');
    }
    this.renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
      throw new Error(
        [gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment)].join(
          '\n',
        ),
      );
    };
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.autoClear = false;
    // count draws across both passes; render() resets once per frame
    this.renderer.info.autoReset = false;
    this.maxPixelRatio = 1;
    this.pixelRatio = 1;
    this.pickResolution('high');
    const depthTexture = new THREE.DepthTexture(2, 2);
    depthTexture.format = THREE.DepthFormat;
    depthTexture.type = THREE.FloatType;
    this.rt = new THREE.WebGLRenderTarget(2, 2, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthTexture,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    shared.uCanopyBrush.value = this.canopyBrush;
    shared.uCrownSprays.value = this.crownSprays;
    this.painted = new PaintedTextures(
      Math.min(4, this.renderer.capabilities.getMaxAnisotropy()),
      this.canopyBrush,
    );
    shared.uPlants.value = this.painted.plants;
    this.texturesReady = this.painted.load(undefined, textureProgress);
    this.paintRt = new THREE.WebGLRenderTarget(2, 2, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    this.post = makePaintMaterial({
      scene: this.rt.texture,
      depth: depthTexture,
      noise: this.noise,
      rivers: this.rivers.texture,
      wakes: this.wakes.texture,
      wakeBounds: this.wakes.bounds,
      canopyBrush: this.canopyBrush,
      surfaces: this.painted.surfaces,
      clouds: this.painted.clouds,
      interiors: this.painted.interiors,
      camera: this.camera,
      day: this.day,
      drift: this.drift,
      year: this.atmosphere.year,
      seaTemp: this.atmosphere.seaTemp,
      seas: this.flowerSeas,
      seaLobes: this.flowerSeaLobes,
    });
    this.postScene = makePaintScene(this.post);
    this.post.uniforms.uRiverGrid!.value = this.rivers.grid;
    this.post.uniforms.uSurfGrid!.value = this.surfSurvey.grid;
    this.post.uniforms.uSurfShore!.value = this.surfSurvey.texture;
    this.precipitation = new Precipitation(depthTexture);
    this.critters = new Critters(depthTexture);
    this.steam = new Steam(depthTexture);
    this.spray = new WaterSpray(depthTexture);
    this.sand = new BlowingSand(depthTexture, this.noise);
    this.post.uniforms.uSandField!.value = this.sand.field.texture;
    this.post.uniforms.uSoles!.value = this.footprints.soles;
    this.post.uniforms.uSoleSurface!.value = this.footprints.surfaces;
    this.post.uniforms.uSoleBounds!.value = this.footprints.bounds;
    this.post.uniforms.uPuddleHits!.value = this.puddles.values;
    this.smoke = new Steam(depthTexture, true);
    this.birds = new Birds(depthTexture);
    // the eye sees grass; the sun's shadow camera (default layer only) does not
    this.camera.layers.enable(NO_SHADOW_LAYER);
    const fxaaFrag = FXAAShader.fragmentShader
      .replace(
        'uniform vec2 resolution;',
        'uniform vec2 resolution;\nuniform sampler2D tGlow;\nuniform float uGlowStrength;',
      )
      .replace(
        'gl_FragColor = ApplyFXAA( tDiffuse, resolution.xy, vUv );',
        'vec4 aa = ApplyFXAA( tDiffuse, resolution.xy, vUv );\n\t\t\tgl_FragColor = vec4( aa.rgb + texture( tGlow, vUv ).rgb * uGlowStrength, aa.a );',
      );
    this.fxaa = new THREE.ShaderMaterial({
      uniforms: {
        ...THREE.UniformsUtils.clone(FXAAShader.uniforms),
        tGlow: { value: this.glow.texture },
        uGlowStrength: { value: this.glow.strength },
      },
      vertexShader: FXAAShader.vertexShader,
      fragmentShader: fxaaFrag,
      depthTest: false,
      depthWrite: false,
    });
    this.fxaa.uniforms.tDiffuse!.value = this.paintRt.texture;
    this.fxaaScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.fxaa));
    this.brushRt = new THREE.WebGLRenderTarget(2, 2, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    this.brush = makeBrushMaterial(this.paintRt.texture);
    this.brushScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.brush));
    // FXAA smooths the brushed frame, not the raw one
    this.fxaa.uniforms.tDiffuse!.value = this.brushRt.texture;
    this.resize();
  }

  setFov(fov: number): void {
    this.baseFov = fov;
    this.camera.fov = fov;
    this.camera.updateProjectionMatrix();
  }

  setQuality(quality: 'high' | 'low'): void {
    // Audio and control settings also reapply quality. Preserve the GPU's chosen
    // resolution unless the quality or display pixel ratio actually changed.
    if (quality !== this.quality || this.qualityDpr !== (window.devicePixelRatio || 1))
      this.pickResolution(quality);
    // smaller patches on the faster setting (the filter cost does not change, the look does)
    this.brushSpread = quality === 'high' ? 2.1 : 1.6;
    // and a lighter paint & brush pass: half the contact shadow's taps, no dabs on the ground, 4 Kuwahara wedges
    const cheap = quality === 'low';
    this.post.uniforms.uCheapPaint!.value = cheap;
    if ('CHEAP' in this.brush.defines !== cheap) {
      if (cheap) this.brush.defines.CHEAP = '';
      else delete this.brush.defines.CHEAP;
      this.brush.needsUpdate = true;
    }
    this.resize();
  }

  waitForFrame(yieldFrame: () => Promise<void>): Promise<void> {
    return waitForGpuFrame(this.renderer.getContext() as WebGL2RenderingContext, yieldFrame);
  }

  /** A quality setting's resolution: start at its start ratio (or the screen's own, if less)
   * and let the governor find its level, up to the most the setting and the screen allow. */
  private pickResolution(quality: 'high' | 'low'): void {
    const dpr = window.devicePixelRatio || 1;
    this.quality = quality;
    this.qualityDpr = dpr;
    const r = PIXEL_RATIO[quality];
    this.maxPixelRatio = Math.min(dpr, r.most);
    this.startScale = Math.min(1, Math.min(dpr, r.start) / this.maxPixelRatio);
    this.pixelBudget = PIXEL_BUDGET[quality];
    this.governor.reset(this.startScale);
    this.pixelRatio = this.maxPixelRatio * this.governor.scale;
  }

  resize(): void {
    const el = this.renderer.domElement;
    const w = Math.max(2, el.clientWidth);
    const h = Math.max(2, el.clientHeight);
    // A big window draws no more pixels than the budget, including below one per CSS pixel: every
    // pass after the scene runs once a pixel, and the brush filter softens the detail anyway
    // (the budget grows as the governor steps up from where it started, so it starts where it
    // always did and only a GPU that keeps up draws more)
    const budget = this.pixelBudget * (this.governor.scale / this.startScale) ** 2;
    const requested = budgetedPixelRatio(w, h, this.pixelRatio, budget);
    const ratio = Math.min(requested, Math.sqrt(this.resumeResolution.pixelBudget / (w * h)));
    this.resumeScale = ratio / requested;
    // Keep presentation at the quality setting's maximum while the expensive scene
    // passes adapt below it. Resizing the canvas during play can stall the browser's
    // drawing buffer even when the GPU queue has room for another frame.
    const outputBudget = this.pixelBudget / this.startScale ** 2;
    const outputRatio = budgetedPixelRatio(w, h, this.maxPixelRatio, outputBudget);
    this.renderer.getSize(_size);
    if (_size.x !== w || _size.y !== h || this.renderer.getPixelRatio() !== outputRatio)
      this.renderer.setDrawingBufferSize(w, h, outputRatio);
    const rw = Math.floor(w * ratio);
    const rh = Math.floor(h * ratio);
    this.rt.setSize(rw, rh);
    this.paintRt.setSize(rw, rh);
    this.brushRt.setSize(rw, rh);
    const bu = this.brush.uniforms;
    bu.uTexel!.value.set(1 / rw, 1 / rh);
    bu.uSpread!.value = this.brushSpread * Math.max(1, rh / 900);
    bu.uAspect!.value = w / h;
    this.glow.setSize(rw, rh);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const u = this.post.uniforms;
    u.uRes!.value.set(rw, rh);
    this.fxaa.uniforms.resolution!.value.set(1 / rw, 1 / rh);
    this.precipitation.setSize(rw, rh);
    this.critters.setSize(rw, rh);
    this.steam.setSize(rw, rh);
    this.spray.setSize(rw, rh);
    this.sand.res.set(rw, rh);
    this.smoke.setSize(rw, rh);
    this.birds.setSize(rw, rh);
  }

  /** Lightning strikes the ground at `at` (drawn for a moment; `shape` picks its path). */
  strike(at: THREE.Vector3Like, shape: number): void {
    this.precipitation.strike(at, shape);
  }

  /**
   * The weather over the day's light: cloud veils the sun and greys the sky, so sunlight and
   * shade draw together; a lightning flash lights everything for a moment.
   */
  private applyWeather(): void {
    const w = this.atmosphere.weather;
    const d = this.day;
    const falling = Math.min(1, w.rain + w.snowfall);
    const grey = (v: THREE.Vector3, amount: number, dim: number): void => {
      const l = v.x * 0.3 + v.y * 0.59 + v.z * 0.11;
      v.lerp(_grey.set(l, l, l * 1.04), amount).multiplyScalar(dim);
    };
    d.sun.multiplyScalar(1 - 0.5 * w.cloud - 0.15 * falling);
    // under an unbroken deck light comes from the whole sky: sun and shade meet, shadows go
    const flat = THREE.MathUtils.smoothstep(w.cloud, 0.55, 1) * 0.85;
    _avg.copy(d.sun).add(d.shade).multiplyScalar(0.5);
    d.sun.lerp(_avg, flat);
    d.shade.lerp(_avg, flat);
    // broken cloud instead throws moving shadows on the ground (post pass)
    this.cloudShade =
      THREE.MathUtils.smoothstep(w.cloud, 0.05, 0.3) * (1 - flat / 0.85) * (1 - this.day.night);
    grey(d.sun, 0.4 * w.cloud, 1);
    grey(d.shade, 0.3 * w.cloud, 1);
    grey(d.zenith, 0.55 * w.cloud + 0.2 * falling, 1 - 0.25 * falling);
    grey(d.horizon, 0.45 * w.cloud + 0.2 * falling, 1 - 0.15 * falling);
    // Subtle regional atmospheric colour grading by continent/climate (fades out at night).
    const [mr, mg, mb] = this.atmosphere.moodTint;
    const dayMood = (1 - this.day.night) * (1 - 0.6 * falling);
    if (dayMood > 0.01) {
      d.horizon.set(
        d.horizon.x * (1 + (mr - 1) * dayMood),
        d.horizon.y * (1 + (mg - 1) * dayMood),
        d.horizon.z * (1 + (mb - 1) * dayMood),
      );
      d.sun.set(
        d.sun.x * (1 + (mr - 1) * 0.55 * dayMood),
        d.sun.y * (1 + (mg - 1) * 0.55 * dayMood),
        d.sun.z * (1 + (mb - 1) * 0.55 * dayMood),
      );
    }
    if (w.flash > 0)
      for (const v of [d.sun, d.shade, d.zenith, d.horizon]) v.addScaledVector(_flash, w.flash);
  }

  /** How much of the quality setting's resolution is drawn now (automatic resolution). */
  get resolutionScale(): number {
    return this.governor.scale * this.resumeScale;
  }

  setRivers(
    x0: number,
    z0: number,
    surfaceAt: (x: number, z: number) => { x: number; z: number },
    currentAt: (x: number, z: number) => { x: number; z: number },
  ): void {
    this.riverVelocity = currentAt;
    this.rivers.request(x0, z0, surfaceAt);
    this.rivers.update(TUNING.world.streaming.riverMs);
  }

  setWildWater(enabled: boolean): void {
    this.post.uniforms.uWildWater!.value = enabled;
  }

  ripple(x: number, z: number, fromPlayer: boolean, strength = fromPlayer ? 1 : 0.52, surfaceY = WATER_LEVEL): void {
    const v = surfaceY === WATER_LEVEL ? this.riverVelocity?.(x, z) : undefined;
    this.wakes.add(x, z, performance.now() / 1000, fromPlayer, strength, v?.x, v?.z);
  }

  swimmerWake(x: number, z: number, vx: number, vz: number, flowX: number, flowZ: number): void {
    this.wakes.swimmer(x, z, performance.now() / 1000, vx, vz, flowX, flowZ);
  }

  puddleSplash(x: number, y: number, z: number, power: number, vx: number, vz: number): void {
    const now = performance.now() / 1000;
    this.puddles.add(x, z, now, power);
    // A thin film sheds low droplets at terrain height, never steam or a river wave.
    this.spray.add(x, z, now, power * 0.52, vx, vz, undefined, y);
  }

  waterSplash(
    x: number,
    z: number,
    strength: number,
    flowX: number,
    flowZ: number,
    bankNormal?: { x: number; z: number },
    surfaceY = WATER_LEVEL,
  ): void {
    const time = performance.now() / 1000;
    this.spray.add(x, z, time, strength, flowX, flowZ, bankNormal, surfaceY);
    if (surfaceY > WATER_LEVEL) this.steam.disturb(x, z, time, strength);
  }

  /** While profiling (dev tools): GPU milliseconds per pass, summed over the frames measured
   * (`gpuFrames`). Timed with the GPU's own timer queries, which answer a frame or two late. */
  get passTimes(): Map<string, number> | null {
    return this.timer.times;
  }
  get submissionTimes(): ReadonlyMap<string, number> {
    return this.timer.submissionTimes;
  }
  /** Keep per-pass submission wall times without GPU queries (the stall recorder reads and
   * clears them every frame). */
  set trackSubmission(on: boolean) {
    this.timer.trackSubmission = on;
  }
  clearSubmissionTimes(): void {
    this.timer.submissionTimes.clear();
  }
  get pendingGpuFrames(): number {
    return this.frameQueue.depth;
  }
  get deferredGpuFrames(): number {
    return this.frameQueue.deferred;
  }
  set passTimes(times: Map<string, number> | null) {
    this.timer.times = times;
  }
  get gpuFrames(): number {
    return this.timer.frames;
  }
  set gpuFrames(frames: number) {
    this.timer.frames = frames;
  }

  /** End the pass being timed, if any, and start timing `next` (null: the frame is done). */
  private pass(next: string | null): void {
    this.timer.pass(this.renderer, next);
  }

  /** Dev tools: milliseconds per pass, each drawn `n` times and waited for every time (a pixel
   * read makes the GPU finish), less the cost of the wait itself. Steadier than timer queries
   * when the page is in the background. */
  benchPasses(n = 20): Record<string, number> {
    const r = this.renderer;
    const px = new Uint8Array(4);
    // reading the screen waits for everything drawn to it, and so for every pass before it
    const gl = r.getContext();
    const wait = (): void => {
      r.setRenderTarget(null);
      r.render(this.fxaaScene, this.postCam);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    };
    const out: Record<string, number> = {};
    // each draw is waited for on its own: drawn back to back, a tile-based GPU (Apple's) skips
    // shading what the next full-screen draw covers, and only the last one would cost anything
    const time = (name: string, draw: () => void): void => {
      wait();
      const t = performance.now();
      for (let i = 0; i < n; i++) {
        draw();
        wait();
      }
      out[name] = (performance.now() - t) / n;
    };
    this.render();
    time('(wait)', () => {});
    time('frame', () => this.render());
    time('scene', () => {
      r.setRenderTarget(this.rt);
      r.clear(true, true, false);
      r.render(this.scene, this.camera);
    });
    time('shadows', () => this.shadows.draw(r, this.scene, this.camera));
    time('paint', () => {
      r.setRenderTarget(this.paintRt);
      r.render(this.postScene, this.postCam);
    });
    time('brush', () => {
      r.setRenderTarget(this.brushRt);
      r.render(this.brushScene, this.postCam);
    });
    time('fxaa', () => {
      r.setRenderTarget(null);
      r.render(this.fxaaScene, this.postCam);
    });
    time('glow', () => this.renderGlow());
    const base = out['(wait)']!;
    for (const k of Object.keys(out)) if (k !== '(wait)') out[k] = Math.round((out[k]! - base) * 100) / 100;
    return out;
  }

  /** Conditional effects may first appear long after the initial scene has loaded. */
  warmEffects(): void {
    this.precipitation.warmUp(this.renderer, this.camera);
    this.critters.warmUp(this.renderer, this.camera);
    this.birds.warmUp(this.renderer, this.camera);
    this.spray.warmUp(this.renderer, this.camera);
    this.sand.warmUp(this.renderer, this.camera);
    this.steam.warmUp(this.renderer, this.camera);
    this.smoke.warmUp(this.renderer, this.camera);
    this.wakes.warmUp(this.renderer);
  }

  /** Warm all three layers together. Both quality settings use the same programs. */
  private async preparePaint(yieldFrame: () => Promise<void>): Promise<void> {
    const r = this.renderer;
    const target = r.getRenderTarget();
    try {
      r.setRenderTarget(this.paintRt);
      await r.compileAsync(this.postScene, this.postCam);
      r.render(this.postScene, this.postCam);
      await this.waitForFrame(yieldFrame);
    } finally {
      r.setRenderTarget(target);
    }
  }

  /** Keep both brush programs ready: changing quality must not compile in a gameplay frame. */
  private async prepareBrush(yieldFrame: () => Promise<void>): Promise<void> {
    const r = this.renderer;
    const target = r.getRenderTarget();
    const cheap = 'CHEAP' in this.brush.defines;
    const select = (value: boolean): void => {
      if (value) this.brush.defines.CHEAP = '';
      else delete this.brush.defines.CHEAP;
      this.brush.needsUpdate = true;
    };
    try {
      for (const value of [!cheap, cheap]) {
        select(value);
        r.setRenderTarget(this.brushRt);
        await r.compileAsync(this.brushScene, this.postCam);
        r.render(this.brushScene, this.postCam);
        await this.waitForFrame(yieldFrame);
      }
    } finally {
      select(cheap);
      r.setRenderTarget(target);
    }
  }

  /** Compile off the main thread where supported, yielding between actual completed passes. */
  async prepareShaders(progress: WorkProgress, yieldFrame: () => Promise<void>): Promise<void> {
    const r = this.renderer;
    const target = r.getRenderTarget();
    const compile = async (scene: THREE.Scene, camera: THREE.Camera, to: THREE.WebGLRenderTarget | null) => {
      r.setRenderTarget(to);
      await r.compileAsync(scene, camera);
    };
    const jobs = [
      () => compile(this.scene, this.camera, this.rt),
      () => this.shadows.prepare(r, this.scene),
      () => this.preparePaint(yieldFrame),
      () => this.prepareBrush(yieldFrame),
      () => compile(this.fxaaScene, this.postCam, null),
      () => this.glow.prepare(r, this.postCam),
      async () => {
        r.setRenderTarget(this.brushRt);
        await this.precipitation.prepare(r, this.camera);
        await this.critters.prepare(r, this.camera);
        await this.birds.prepare(r, this.camera);
        await this.spray.prepare(r, this.camera);
        await this.sand.prepare(r, this.camera);
        await this.steam.prepare(r, this.camera);
        await this.smoke.prepare(r, this.camera);
        await LandmarkBeacon.prepare(r, this.camera, this.rt.depthTexture!);
      },
      () => this.wakes.prepare(r),
      () => {
        this.render();
        this.warmEffects();
      },
    ];
    progress(0, jobs.length);
    try {
      for (let i = 0; i < jobs.length; i++) {
        await yieldFrame();
        await jobs[i]!();
        progress(i + 1, jobs.length);
      }
    } finally {
      r.setRenderTarget(target);
    }
  }

  /** Gameplay output: keep input/world updates running when the GPU queue is full. */
  renderFrame(playerPosition?: THREE.Vector3Like, camera = this.camera, preparePose?: () => void): boolean {
    const times = this.timer.timing ? this.timer.submissionTimes : null;
    const pollStart = times ? performance.now() : 0;
    const ready = this.frameQueue.ready();
    if (times) times.set('(queue poll)', (times.get('(queue poll)') ?? 0) + performance.now() - pollStart);
    if (!ready) return false;
    // Only prepare a pose for a view that will actually enter the GPU queue.
    preparePose?.();
    try {
      this.render(playerPosition, camera);
    } finally {
      // Include any partial submission if drawing throws; the loop reports the error.
      const submitStart = times ? performance.now() : 0;
      this.frameQueue.submitted();
      const end = performance.now();
      this.resumeResolution.submitted(end);
      if (times) times.set('(queue submit)', (times.get('(queue submit)') ?? 0) + end - submitStart);
    }
    return true;
  }

  /** World actors between the dressing-room camera and its subject. */
  previewOccluders?: ReadonlySet<THREE.Object3D>;
  private readonly hiddenForPreview: THREE.Object3D[] = [];

  /** Unpaced output for loading, shader warm-up and explicit diagnostic captures. */
  render(playerPosition?: THREE.Vector3Like, camera = this.camera): void {
    const restore = this.camera.visible;
    if (camera !== this.camera) this.camera.visible = false;
    try {
      if (this.previewOccluders) {
        for (const object of this.previewOccluders) {
          if (!object.visible) continue;
          object.visible = false;
          this.hiddenForPreview.push(object);
        }
      }
      this.draw(camera, playerPosition);
      this.frameStats.frames++;
      this.frameStats.calls += this.renderer.info.render.calls;
      this.frameStats.triangles += this.renderer.info.render.triangles;
    } finally {
      if (this.previewOccluders) {
        for (const object of this.hiddenForPreview) object.visible = true;
        this.hiddenForPreview.length = 0;
      }
      this.camera.visible = restore;
    }
  }

  private updatePlanetView(eye: THREE.Vector3): void {
    const planet = this.enclosed ? undefined : this.planet, u = this.post.uniforms;
    if (!planet) {
      shared.uPlanetBend.value = 0;
      shared.uDryClimate.value = 0;
      shared.uCoastClimate.value.set(0, 0, 0, 0);
      u.uOpenSea!.value = 0;
      return;
    }
    const scale = planet.scaleAt(eye.x, eye.z);
    if (eye.y > 300) {
      // A camera-centred survey of the actual coastline, anchored to whole cells so it
      // stays still as the player flies. Start below the altitude where it becomes
      // visible, and retain the previous complete survey while building its replacement.
      const survey = this.cruiseSurvey.update(planet, eye.x, eye.z, this.cruiseHeightAt);
      if (survey) {
        this.cruiseCoast.image.data = survey.data;
        this.cruiseCoast.magFilter = this.cruiseCoast.minFilter = THREE.LinearFilter;
        this.cruiseCoast.needsUpdate = true;
        u.uCruiseCoast!.value = this.cruiseCoast;
        (u.uCruiseGrid!.value as THREE.Vector3).set(survey.x, survey.z, CRUISE_SPAN);
      }
    }
    shared.uPlanetBend.value = 1 / (2 * planet.radius * scale ** 2);
    const shore = planet.shore(eye.x, eye.z);
    shared.uDryClimate.value = planet.dryClimate(eye.x, eye.z, shore);
    const phase = this.atmosphere.year;
    const coast = planet.macroShore(eye.x, eye.z);
    const latitude = tropicalLatitude(planet, eye.x, eye.z);
    shared.uCoastClimate.value.set(
      coast, latitude, marineInfluence(coast, latitude), meanTemperature(phase, 0, 1) - meanTemperature(phase),
    );
    this.surfSurvey.update(planet, eye.x, eye.z, shore);
    const centre = u.uCoastCentre!.value as THREE.Vector2;
    const cx = Math.round(eye.x / COAST_STEP) * COAST_STEP, cz = Math.round(eye.z / COAST_STEP) * COAST_STEP;
    if (this.localCoastPlanet !== planet || centre.x !== cx || centre.y !== cz) {
      const samples = u.uLocalShore!.value as Float32Array;
      const half = (COAST_SAMPLES - 1) / 2;
      for (let z = 0; z < COAST_SAMPLES; z++)
        for (let x = 0; x < COAST_SAMPLES; x++)
          samples[z * COAST_SAMPLES + x] = planet.macroShore(cx + (x-half) * COAST_STEP, cz + (z-half) * COAST_STEP);
      centre.set(cx, cz);
      if (this.localCoastPlanet !== planet) this.lastSeaView.set(Infinity, Infinity, Infinity);
      this.localCoastPlanet = planet;
    }
    u.uOpenSea!.value = 1 - THREE.MathUtils.smoothstep(shore, 0, 5000);
    if (!u.uOpenSea!.value) return;
    const altitude = Math.max(0, eye.y - WATER_LEVEL);
    const range = THREE.MathUtils.clamp(Math.sqrt(2 * planet.radius * altitude), 1800, 6000) * scale;
    const last = this.lastSeaView;
    if (Math.hypot(eye.x - last.x, eye.z - last.z) < 64 && Math.abs(range - last.y) < 140) return;
    last.set(eye.x, range, eye.z);
    const samples = u.uSeaHorizon!.value as Float32Array;
    for (let i = 0; i < SEA_DIRECTIONS; i++) {
      const angle = i * 2 * Math.PI / SEA_DIRECTIONS;
      const dx = range * Math.cos(angle), dz = range * Math.sin(angle);
      // A single offshore point can sit behind a peninsula. Require open
      // water along the far half of the view before painting a sea horizon.
      const shore = Math.max(
        planet.shore(eye.x + 0.58 * dx, eye.z + 0.58 * dz),
        planet.shore(eye.x + 0.8 * dx, eye.z + 0.8 * dz),
        planet.shore(eye.x + dx, eye.z + dz),
      );
      samples[i] = 1 - THREE.MathUtils.smoothstep(shore, -180, 35);
    }
  }

  /** The sun and colour passes see the same interpolated pose. A cached or skipped
   * shadow map has not traversed this frame's scene, so keep normal updates then. */
  private drawScene(camera: THREE.PerspectiveCamera, matricesReady: boolean): void {
    const { scene, renderer } = this;
    const auto = scene.matrixWorldAutoUpdate;
    if (matricesReady) scene.matrixWorldAutoUpdate = false;
    try {
      renderer.render(scene, camera);
    } finally {
      scene.matrixWorldAutoUpdate = auto;
    }
  }

  private draw(camera: THREE.PerspectiveCamera, playerPosition?: THREE.Vector3Like): void {
    if (playerPosition) this.smokeAnchor.copy(playerPosition);
    const now = performance.now();
    const resumed = this.resumeResolution.update(now, now - this.lastFrame);
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    const w = this.atmosphere.weather;
    shared.uCharacterRain.value = w.rain;
    shared.uWind.value.set(w.windX, w.windZ);
    this.drift.addScaledVector(shared.uWind.value, dt);
    shared.uWindDrift.value.copy(this.drift);
    shared.uTime.value = now / 1000;
    const deferred = this.frameQueue.deferred;
    const withheld = Math.max(0, deferred - this.lastDeferred);
    this.lastDeferred = deferred;
    const adjusted = this.governor.frame(now, withheld);
    if (adjusted) {
      this.pixelRatio = this.maxPixelRatio * this.governor.scale;
    }
    if (adjusted || resumed) this.resize();
    camera.updateMatrixWorld();
    const eye = camera.getWorldPosition(_eye);
    if (
      Math.abs(eye.x - this.renderOrigin.x) > 512 ||
      Math.abs(eye.z - this.renderOrigin.y) > 512
    ) {
      this.renderOrigin.set(Math.round(eye.x / 512) * 512, Math.round(eye.z / 512) * 512);
    }
    shared.uOrigin.value.copy(this.renderOrigin);
    windOrigin(shared.uWindAtOrigin.value, this.renderOrigin, this.drift);
    shared.uInvViewLocal.value.copy(camera.matrixWorld);
    shared.uInvViewLocal.value.elements[12] = eye.x - this.renderOrigin.x;
    shared.uInvViewLocal.value.elements[14] = eye.z - this.renderOrigin.y;
    // Extend the frustum in flight without sacrificing ground-level depth precision.
    const far = TUNING.world.landscape.far + (this.planet && !this.enclosed ? Math.max(0, eye.y - 500) * 2 : 0);
    if (camera.aspect !== this.camera.aspect || camera.far !== far) {
      camera.aspect = this.camera.aspect;
      camera.far = far;
      camera.updateProjectionMatrix();
    }
    this.updatePlanetView(eye);
    this.footprints.update(eye, this.renderOrigin, now / 1000, shared.uWind.value.length());
    this.post.uniforms.uSoleCount!.value = this.enclosed ? 0 : this.footprints.count;
    this.post.uniforms.uPuddleCount!.value = this.puddles.update(this.renderOrigin, now / 1000);
    let lift = 0;
    const dry = shared.uDryClimate.value;
    if (dry > 0 && this.sandTerrain && this.post.uniforms.uWildWater!.value && this.flightAltitude < 75) {
      const snow = snowCover(this.atmosphere.seaTemp - lapseAt(shared.uCoastClimate.value.z) * eye.y, dry);
      lift = dry * sandLift(shared.uWind.value.length(), w.wet, w.rain + w.snowfall, Math.max(snow, w.freshSnow))
        * (1 - THREE.MathUtils.smoothstep(this.flightAltitude, 36, 75));
      if (lift > 0.001) this.sand.field.update(this.sandTerrain, eye.x, eye.z);
    }
    this.post.uniforms.uSandLift!.value = lift;
    daylightAt(this.atmosphere.hour, this.atmosphere.declination, this.day);
    this.applyWeather();
    shared.uLightDir.value.copy(this.day.dir).transformDirection(camera.matrixWorldInverse);
    const r = this.renderer;
    r.info.reset();
    this.pass('wake');
    const tread = this.wakes.tread;
    this.post.uniforms.uTread!.value.set(
      tread.x - this.renderOrigin.x, tread.y - this.renderOrigin.y, tread.z, tread.w,
    );
    this.post.uniforms.uHasWakes!.value =
      this.post.uniforms.uWildWater!.value && this.wakes.render(r, camera.getWorldPosition(_eye), now / 1000, this.renderOrigin);
    shared.uSeaTemp.value = this.atmosphere.seaTemp;
    shared.uFreshSnow.value = w.freshSnow;
    shared.uWarm.value.copy(this.warmSpot);
    this.pass('shadows');
    let matricesReady = false;
    // At night, under an unbroken overcast deck, or high in flight (above the 56 m shadow reach),
    // skip the shadow map draw and its PCF reads in the G-buffer shader.
    if (this.flightAltitude < 85 && this.day.night < 0.98 && this.day.dir.y > 0.02 && w.cloud < 0.98) {
      matricesReady = this.shadows.update(r, this.scene, camera, this.day.dir, this.renderOrigin, now, this.flightAltitude);
      shared.uViewShadowMatrix.value.multiplyMatrices(shared.uShadowMatrix.value, camera.matrixWorld);
    } else {
      shared.uShadowOn.value = 0;
    }
    this.pass('scene');
    r.setRenderTarget(this.rt);
    r.setClearColor(this.clearColor, 0);
    r.clear(true, true, false);
    this.drawScene(camera, matricesReady);
    this.pass('paint');
    const u = this.post.uniforms;
    u.uNear!.value = camera.near;
    u.uFar!.value = camera.far;
    u.uInvProj!.value.copy(camera.projectionMatrixInverse);
    u.uInvView!.value.copy(camera.matrixWorld);
    const feet = u.uFeetLocal!.value as THREE.Vector3;
    if (playerPosition && camera !== this.camera && !this.previewOccluders)
      feet.set(playerPosition.x - this.renderOrigin.x, playerPosition.y, playerPosition.z - this.renderOrigin.y);
    else feet.set(0, -1e6, 0);
    u.uViewProj!.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    u.uSkyDomain!.value = this.atmosphere.colour;
    u.uYear!.value = this.atmosphere.year;
    u.uCloud!.value = w.cloud;
    u.uOvercast!.value = Math.min(1, w.rain + w.snowfall);
    u.uFog!.value = w.fog;
    u.uFlightMist!.value = THREE.MathUtils.smoothstep(this.flightAltitude, 55, 220);
    u.uWet!.value = w.wet;
    u.uCloudShade!.value = this.cloudShade;
    // the bow stands 42° from the point opposite the sun: none once the sun is higher than that
    const sunUp = this.day.dir.y;
    u.uRainbow!.value =
      w.rainbow *
      THREE.MathUtils.smoothstep(sunUp, 0, 0.06) *
      (1 - THREE.MathUtils.smoothstep(sunUp, 0.5, 0.7)) *
      (1 - this.day.night);
    u.uFrost!.value = w.frost;
    u.uRainfall!.value = w.rain;
    u.uNight!.value = this.day.night;
    u.uTime!.value = shared.uTime.value;
    // which windows and chimneys are nearest changes slowly: look every few frames
    if (this.lampFrame++ % 6 === 0) {
      const eye = camera.getWorldPosition(_eye);
      if (this.enclosed) for (const lamp of u.uLamps!.value as THREE.Vector4[]) lamp.set(0, 0, 0, 0);
      else this.lamps.lampsNear(eye, u.uLamps!.value as THREE.Vector4[]);
      // The town and its hearth schedules control smoke independently of the viewer's surroundings.
      const chimneys = this.lamps.chimneysNear(this.smokeAnchor, SMOKE_CHIMNEYS, this.atmosphere.hour);
      const cold = 1 - THREE.MathUtils.smoothstep(this.atmosphere.seaTemp, 4, 22);
      this.smoke.set(chimneys, (0.45 + 0.35 * cold + 0.2 * this.day.night) * 1.4, w.windX, w.windZ);
    }
    r.setRenderTarget(this.paintRt);
    r.render(this.postScene, this.postCam);
    this.pass('brush');
    this.brush.uniforms.uTime!.value = u.uTime!.value;
    r.setRenderTarget(this.brushRt);
    r.render(this.brushScene, this.postCam);
    this.pass('weather');
    // after the brush pass, which would smear one-pixel streaks away
    // Fair-weather spindrift follows the ground. It should not darken
    // the sky, change the forecast or follow the player up into high flight.
    const flurry = w.flurry * (1 - THREE.MathUtils.smoothstep(this.flightAltitude, 10, 42));
    const pw = this.precipWeather;
    pw.cloud = w.cloud;
    pw.rain = w.rain;
    pw.snowfall = Math.max(w.snowfall, flurry);
    pw.flurry = w.flurry;
    pw.fog = w.fog;
    pw.wet = w.wet;
    pw.freshSnow = w.freshSnow;
    pw.windX = w.windX;
    pw.windZ = w.windZ;
    pw.flash = w.flash;
    pw.litter = w.litter;
    pw.litterSeason = w.litterSeason;
    pw.rainbow = w.rainbow;
    pw.frost = w.frost;
    pw.night = this.day.night;
    this.precipitation.render(r, camera, pw, u.uTime!.value);
    if (this.flightAltitude < 90 && !this.enclosed) {
      if (lift > 0.001) this.sand.render(r, camera, lift, this.day.sun,
        this.atmosphere.colour, this.quality === 'low');
      this.critters.render(r, camera, this.day.night);
      this.steam.render(r, camera, u.uTime!.value, this.day.night);
      if (u.uWildWater!.value) this.spray.render(r, camera, now / 1000, this.day.night, this.day.dir);
    }
    if (!this.enclosed) {
      this.smoke.render(r, camera, u.uTime!.value, this.day.night);
      this.birds.render(r, camera, this.day.night);
      renderLandmarkBeacons(r, camera, this.rt.depthTexture!);
    }
    this.pass('glow');
    this.glow.blur(r, this.paintRt.texture, this.postCam);
    this.pass('fxaa');
    r.setRenderTarget(null);
    r.render(this.fxaaScene, this.postCam);
    this.pass(null);
  }

  /** Pick the bright parts, blur them across then down at quarter size, add them to the screen. */
  private renderGlow(): void {
    this.glow.blur(this.renderer, this.paintRt.texture, this.postCam);
  }

  dispose(): void {
    this.cruiseCoast.dispose();
    this.surfSurvey.texture.dispose();
    this.frameQueue.dispose();
    this.timer.dispose();
    this.canopyBrush.dispose();
    this.crownSprays.dispose();
    if (shared.uCrownSprays.value === this.crownSprays) shared.uCrownSprays.value = null;
    this.noise.dispose();
    this.painted.dispose();
    this.rivers.dispose();
    this.wakes.dispose();
    if (shared.uCanopyBrush.value === this.canopyBrush) shared.uCanopyBrush.value = null;
    if (shared.uPlants.value === this.painted.plants) shared.uPlants.value = null;
    this.precipitation.dispose();
    this.critters.dispose();
    this.steam.dispose();
    this.spray.dispose();
    this.sand.dispose();
    this.smoke.dispose();
    this.birds.dispose();
    this.rt.dispose();
    this.shadows.dispose();
    this.paintRt.dispose();
    this.brushRt.dispose();
    this.brush.dispose();
    disposeTree(this.brushScene);
    this.glow.dispose();
    disposeTree(this.postScene);
    disposeTree(this.fxaaScene);
    this.renderer.dispose();
  }
}
