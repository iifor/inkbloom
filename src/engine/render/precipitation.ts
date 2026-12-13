// Rain, snow and lightning, drawn over the painted frame (after the brush pass, which would
// smear thin streaks away; before anti-aliasing). Rain is a few thousand one-pixel streaks and
// snow a few thousand round flakes in a box that rides with the camera: every drop's place is
// a fixed fraction of the box shifted by time and wind and wrapped, so nothing is simulated on
// the CPU. They read the scene's depth to hide behind walls and hills. Lightning bolts are
// jagged lines built once per strike (midpoint displacement with a few branches) that flicker
// out over a quarter of a second. In spring and autumn the same box carries blossom petals and
// leaves, spinning and tumbling on the wind.
import * as THREE from 'three';
import { SEASONS } from '@/content/seasons';
import { shared } from './ink-material';

/** Metres across the box of drops around the camera. */
const BOX = 36;
const RAIN_DROPS = 5000;
const SNOW_FLAKES = 4000;
const LITTER = 1200;
/** Seconds a bolt stays on screen. */
const BOLT_LIFE = 0.28;
/** Metres a bolt drops from. */
const BOLT_HEIGHT = 150;

export interface PrecipitationLook {
  readonly rain: number;
  readonly snowfall: number;
  readonly windX: number;
  readonly windZ: number;
  /** 0 by day, 1 at night: drops catch less light. */
  readonly night: number;
  /** Petals or leaves blowing about, 0..1, in the colours of season `litterSeason`. */
  readonly litter: number;
  readonly litterSeason: number;
}

/** Depth test for things drawn over the finished frame: `visible()` is 0 where the scene is in
 * front (walls, hills). Uniforms uDepth, uRes, uNear, uFar, uReversedDepth; varying vDepth. */
export const OVERLAY_DEPTH = /* glsl */ `
uniform sampler2D uDepth;
uniform vec2 uRes;
uniform float uNear;
uniform float uFar;
uniform float uReversedDepth;
varying float vDepth;
float linDepth(float z) {
  if (uReversedDepth > 0.5) return uNear * uFar / (uNear + z * (uFar - uNear));
  float zn = z * 2.0 - 1.0;
  return 2.0 * uNear * uFar / (uFar + uNear - zn * (uFar - uNear));
}
/** 0 where something in the scene is in front of this fragment. */
float visible() {
  float scene = linDepth(texture2D(uDepth, gl_FragCoord.xy / uRes).x);
  return step(vDepth, scene + 0.05);
}`;

/**
 * A drop's place in the box: its own fraction, carried along by how far the air has moved it
 * (`uTravel`, summed frame by frame on the CPU, so a gust changes the drift instead of throwing
 * every drop across the box), and pinned to the world: the box wraps round the camera, so
 * walking through the rain or snow passes the drops by rather than carrying them along.
 */
const dropPlace = /* glsl */ `
uniform float uTime;
uniform vec3 uVelocity;
uniform vec3 uTravel;
uniform float uLevel;
attribute vec4 aSeed;
vec3 dropPlace() {
  vec3 f = fract(aSeed.xyz + (uTravel - cameraPosition) / ${BOX.toFixed(1)});
  return cameraPosition + (f - 0.5) * ${BOX.toFixed(1)};
}`;

const rainVert = /* glsl */ `
${dropPlace}
attribute float aEnd;
varying float vDepth;
varying float vFade;
void main() {
  vec3 p = dropPlace();
  // a streak is the drop's path over a short exposure, tail up-wind
  p -= uVelocity * 0.06 * aEnd;
  vec4 view = viewMatrix * vec4(p, 1.0);
  vDepth = -view.z;
  // only part of the drops fall in light rain; fade them out towards the box's edge
  vFade = step(aSeed.w, uLevel) * (1.0 - smoothstep(${(BOX * 0.3).toFixed(1)}, ${(BOX * 0.5).toFixed(1)}, length(p - cameraPosition)));
  gl_Position = projectionMatrix * view;
}`;

const rainFrag = /* glsl */ `
precision highp float;
${OVERLAY_DEPTH}
uniform vec3 uColor;
varying float vFade;
void main() {
  if (vFade <= 0.0) discard;
  gl_FragColor = vec4(uColor, 0.6 * vFade * visible());
}`;

const snowVert = /* glsl */ `
uniform float uTime, uLevel, uScale;
uniform vec3 uTravel, uSnowEye;
attribute vec4 aSeed;
varying float vDepth, vFade, vTurn;
void main() {
  // Nest three volumes in one pool. Both BOX and the distance each layer
  // travels when uTravel wraps must be whole multiples of its own span.
  int lane = gl_VertexID % 8;
  float span = ${BOX.toFixed(1)} / (lane == 0 ? 3.0 : lane < 4 ? 2.0 : 1.0);
  float speed = lane == 0 ? 2.0 / 3.0 : lane < 4 ? 0.5 : 1.0;
  vec3 local = (fract(aSeed.xyz + (uTravel * speed - uSnowEye) / span) - 0.5) * span;
  float phase = aSeed.x * 71.0 + aSeed.y * 39.0;
  float sway = uTime * (0.83 + 0.68 * aSeed.z) + phase;
  vTurn = sin(1.74 * sway + phase);
  vec3 drift = vec3(sin(sway), 0.28 * vTurn, cos(0.81 * sway + phase));
  local += drift * (0.13 + 0.24 * aSeed.y);
  // Remove translation before projecting. On distant continents converting
  // a world-space flake to float first would quantise its motion to decimetres.
  vec3 view = mat3(viewMatrix) * local;
  vDepth = -view.z;
  float amount = min(1.0, uLevel * 1.16);
  float edge = 1.0 - smoothstep(0.34, 0.49, length(local) / span);
  vFade = smoothstep(0.0, 0.065, amount - 0.935 * aSeed.w) * edge
        * smoothstep(0.5, 1.7, vDepth) * (0.88 + 0.12 * vTurn);
  gl_Position = projectionMatrix * vec4(view, 1.0);
  float size = 0.018 + 0.044 * aSeed.y * aSeed.y;
  gl_PointSize = clamp(uScale * size / max(vDepth, 0.1), 1.9, 10.5);
}`;

const snowFrag = /* glsl */ `
precision highp float;
${OVERLAY_DEPTH}
uniform vec3 uColor;
varying float vFade, vTurn;
void main() {
  if (vFade < 0.005) discard;
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  q.x += q.y * 0.23 * vTurn;
  q.y *= 1.0 + 0.28 * abs(vTurn);
  float radius = length(q);
  if (radius >= 1.0) discard;
  // A cool underside remains visible over sunlit snow. Fade the last few
  // centimetres into the depth buffer where a flake meets a slope or a sleeve.
  float gap = linDepth(texture2D(uDepth, gl_FragCoord.xy / uRes).x) - vDepth;
  float alpha = vFade * (1.0 - smoothstep(0.40, 1.0, radius)) * smoothstep(0.0, 0.10, gap);
  float glint = smoothstep(-0.56, 0.58, 0.27 - 0.83 * radius - q.y + vTurn * 0.38);
  vec3 tint = mix(vec3(0.50, 0.64, 0.84), vec3(1.09, 1.11, 1.15), glint);
  gl_FragColor = vec4(uColor * tint, alpha);
}`;

const litterVert = /* glsl */ `
${dropPlace}
uniform float uScale;
varying float vDepth;
varying float vFade;
varying float vTurn;
varying float vPick;
void main() {
  vec3 p = dropPlace();
  // petals and leaves loop and bob as they fall, each on its own beat
  float ph = aSeed.w * 60.0;
  p.x += sin(uTime * 0.9 + ph) * 0.9;
  p.z += cos(uTime * 0.7 + ph * 1.3) * 0.9;
  p.y += sin(uTime * 1.7 + ph) * 0.25;
  vec4 view = viewMatrix * vec4(p, 1.0);
  vDepth = -view.z;
  vFade = step(aSeed.w, uLevel) * (1.0 - smoothstep(${(BOX * 0.3).toFixed(1)}, ${(BOX * 0.5).toFixed(1)}, length(p - cameraPosition)));
  vTurn = uTime * (1.5 + aSeed.y * 2.0) + ph;
  vPick = aSeed.x;
  gl_Position = projectionMatrix * view;
  gl_PointSize = clamp(uScale * 0.09 / max(vDepth, 0.1), 2.0, 14.0);
}`;

const litterFrag = /* glsl */ `
precision highp float;
${OVERLAY_DEPTH}
uniform vec3 uColors[3];
uniform float uLight;
varying float vFade;
varying float vTurn;
varying float vPick;
void main() {
  if (vFade <= 0.0) discard;
  // a small oval that spins, and narrows as it tumbles edge-on
  vec2 q = gl_PointCoord - 0.5;
  float c = cos(vTurn), s = sin(vTurn);
  q = vec2(c * q.x - s * q.y, s * q.x + c * q.y);
  float face = max(0.25, abs(cos(vTurn * 0.6)));
  q.y /= face;
  float a = (1.0 - smoothstep(0.3, 0.42, length(q * vec2(1.0, 1.9)))) * vFade * visible();
  if (a <= 0.0) discard;
  vec3 col = vPick < 0.34 ? uColors[0] : vPick < 0.67 ? uColors[1] : uColors[2];
  gl_FragColor = vec4(col * uLight * mix(0.75, 1.05, face), a);
}`;

const boltVert = /* glsl */ `
varying float vDepth;
void main() {
  vec4 view = modelViewMatrix * vec4(position, 1.0);
  vDepth = -view.z;
  gl_Position = projectionMatrix * view;
}`;

const boltFrag = /* glsl */ `
precision highp float;
${OVERLAY_DEPTH}
uniform float uAlpha;
void main() {
  gl_FragColor = vec4(0.94, 0.92, 1.0, uAlpha * visible());
}`;

/** Each drop: a random fraction of the box (xyz) and a threshold for how heavy it must rain (w). */
function seeds(count: number, perDrop: number): Float32Array {
  const a = new Float32Array(count * perDrop * 4);
  let s = 0x2545f491;
  const rand = (): number => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let i = 0; i < count; i++) {
    const v = [rand(), rand(), rand(), rand()];
    for (let k = 0; k < perDrop; k++) a.set(v, (i * perDrop + k) * 4);
  }
  return a;
}

/** A jagged bolt from the sky down to `ground`: line segment pairs, with a few side branches. */
function boltSegments(ground: THREE.Vector3, shape: number): Float32Array {
  let s = shape >>> 0 || 1;
  const rand = (): number => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  const out: number[] = [];
  const crack = (from: THREE.Vector3, to: THREE.Vector3, levels: number, branchy: boolean): void => {
    let pts = [from.clone(), to.clone()];
    for (let l = 0; l < levels; l++) {
      const next: THREE.Vector3[] = [pts[0]!];
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1]!;
        const b = pts[i]!;
        const len = a.distanceTo(b);
        const mid = a.clone().lerp(b, 0.4 + 0.2 * rand());
        mid.x += (rand() - 0.5) * len * 0.5;
        mid.z += (rand() - 0.5) * len * 0.5;
        next.push(mid, b);
        if (branchy && l >= 1 && l <= 3 && rand() < 0.3) {
          const end = mid
            .clone()
            .add(new THREE.Vector3((rand() - 0.5) * len, -len * (0.4 + 0.4 * rand()), (rand() - 0.5) * len));
          crack(mid, end, levels - l - 1, false);
        }
      }
      pts = next;
    }
    for (let i = 1; i < pts.length; i++) out.push(...pts[i - 1]!.toArray(), ...pts[i]!.toArray());
  };
  const top = ground.clone().add(new THREE.Vector3((rand() - 0.5) * 60, BOLT_HEIGHT, (rand() - 0.5) * 60));
  crack(top, ground, 6, true);
  return new Float32Array(out);
}

export class Precipitation {
  private readonly scene = new THREE.Scene();
  private readonly shared: Record<string, THREE.IUniform>;
  private readonly rain: THREE.LineSegments;
  private readonly snow: THREE.Points;
  private readonly rainMat: THREE.ShaderMaterial;
  private readonly snowMat: THREE.ShaderMaterial;
  private readonly litter: THREE.Points;
  private readonly litterMat: THREE.ShaderMaterial;
  /** Retain the lightning program between strikes, so a thunderstorm never recompiles it. */
  private readonly boltMat: THREE.ShaderMaterial;
  private readonly boltProbe: THREE.LineSegments;
  private readonly bolts: { line: THREE.LineSegments; age: number }[] = [];
  private last = performance.now();

  constructor(depth: THREE.Texture) {
    this.shared = {
      uDepth: { value: depth },
      uRes: { value: new THREE.Vector2(2, 2) },
      uNear: { value: 0.1 },
      uFar: { value: 500 },
      uReversedDepth: shared.uReversedDepth,
    };
    const drops = (frag: string, vert: string, extra: Record<string, THREE.IUniform>): THREE.ShaderMaterial =>
      new THREE.ShaderMaterial({
        uniforms: {
          ...this.shared,
          uTime: { value: 0 },
          uVelocity: { value: new THREE.Vector3() },
          uTravel: { value: new THREE.Vector3() },
          uLevel: { value: 0 },
          uColor: { value: new THREE.Color() },
          ...extra,
        },
        vertexShader: vert,
        fragmentShader: frag,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      });

    const rg = new THREE.BufferGeometry();
    // two vertices per streak: head (aEnd 0) and tail (aEnd 1); positions come from the shader
    rg.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(RAIN_DROPS * 2 * 3), 3));
    rg.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds(RAIN_DROPS, 2), 4));
    rg.setAttribute(
      'aEnd',
      new THREE.Float32BufferAttribute(
        Float32Array.from({ length: RAIN_DROPS * 2 }, (_, i) => i % 2),
        1,
      ),
    );
    this.rainMat = drops(rainFrag, rainVert, {});
    this.rain = new THREE.LineSegments(rg, this.rainMat);

    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(SNOW_FLAKES * 3), 3));
    sg.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds(SNOW_FLAKES, 1), 4));
    this.snowMat = drops(snowFrag, snowVert, {
      uScale: { value: 600 },
      uSnowEye: { value: new THREE.Vector3() },
    });
    this.snow = new THREE.Points(sg, this.snowMat);

    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(LITTER * 3), 3));
    lg.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds(LITTER, 1), 4));
    this.litterMat = drops(litterFrag, litterVert, {
      uScale: { value: 600 },
      uColors: { value: [new THREE.Color(), new THREE.Color(), new THREE.Color()] },
      uLight: { value: 1 },
    });
    this.litter = new THREE.Points(lg, this.litterMat);

    for (const o of [this.rain, this.snow, this.litter]) {
      o.frustumCulled = false;
      this.scene.add(o);
    }
    this.boltMat = this.makeBoltMaterial(0);
    const boltGeometry = new THREE.BufferGeometry();
    boltGeometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3));
    this.boltProbe = new THREE.LineSegments(boltGeometry, this.boltMat);
    this.boltProbe.frustumCulled = false;
    this.boltProbe.visible = false;
    this.scene.add(this.boltProbe);
  }

  private makeBoltMaterial(alpha: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: { ...this.shared, uAlpha: { value: alpha } },
      vertexShader: boltVert,
      fragmentShader: boltFrag,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
  }

  private showVariants(): () => void {
    const objects = [this.rain, this.snow, this.litter, this.boltProbe];
    const visible = objects.map((object) => object.visible);
    objects.forEach((object) => (object.visible = true));
    return () => objects.forEach((object, i) => (object.visible = visible[i]!));
  }

  async prepare(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera): Promise<void> {
    const restore = this.showVariants();
    try {
      await renderer.compileAsync(this.scene, camera);
    } finally {
      restore();
    }
  }

  warmUp(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera): void {
    const restore = this.showVariants();
    try {
      renderer.render(this.scene, camera);
    } finally {
      restore();
    }
  }

  /** Lightning lands at `at`; `shape` picks its jagged path. */
  strike(at: THREE.Vector3Like, shape: number): void {
    const g = new THREE.BufferGeometry();
    g.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(boltSegments(new THREE.Vector3(at.x, at.y, at.z), shape), 3),
    );
    const m = this.makeBoltMaterial(1);
    const line = new THREE.LineSegments(g, m);
    line.frustumCulled = false;
    this.scene.add(line);
    this.bolts.push({ line, age: 0 });
  }

  setSize(width: number, height: number): void {
    (this.shared.uRes!.value as THREE.Vector2).set(width, height);
  }

  /** Draws into whatever target is bound, over what is there. */
  render(
    r: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera,
    look: PrecipitationLook,
    time: number,
  ): void {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i]!;
      b.age += dt;
      // a bolt flickers: on, a dip, a second stroke, gone
      const t = b.age / BOLT_LIFE;
      (b.line.material as THREE.ShaderMaterial).uniforms.uAlpha!.value =
        t > 1 ? 0 : (1 - t) * (t > 0.3 && t < 0.45 ? 0.3 : 1);
      if (t > 1) {
        this.scene.remove(b.line);
        b.line.geometry.dispose();
        (b.line.material as THREE.Material).dispose();
        this.bolts.splice(i, 1);
      }
    }
    this.rain.visible = look.rain >= 0.01;
    this.snow.visible = look.snowfall >= 0.01;
    this.litter.visible = look.litter >= 0.01;
    if (!this.rain.visible && !this.snow.visible && !this.litter.visible && this.bolts.length === 0) return;
    this.shared.uNear!.value = camera.near;
    this.shared.uFar!.value = camera.far;
    const light = 1 - 0.65 * look.night;
    /** A kind of drop this frame: how many fall, how fast and which way (with `drift` of the
     * wind), and how far that has carried them all (kept within one box, so it stays exact). */
    const set = (
      m: THREE.ShaderMaterial,
      level: number,
      fall: number,
      drift: number,
      colour: THREE.ColorRepresentation,
    ): void => {
      m.uniforms.uTime!.value = time;
      m.uniforms.uLevel!.value = level;
      const v = (m.uniforms.uVelocity!.value as THREE.Vector3).set(
        look.windX * drift,
        -fall,
        look.windZ * drift,
      );
      const t = (m.uniforms.uTravel!.value as THREE.Vector3).addScaledVector(v, dt);
      t.set(t.x % BOX, t.y % BOX, t.z % BOX);
      (m.uniforms.uColor!.value as THREE.Color).set(colour).multiplyScalar(light);
    };
    set(this.rainMat, look.rain, 11, 1, 0xc4ccdc);
    if (this.snow.visible) {
      set(this.snowMat, look.snowfall, 1.38, 0.86, 0xffffff);
      const eye = this.snowMat.uniforms.uSnowEye!.value as THREE.Vector3;
      eye.setFromMatrixPosition(camera.matrixWorld);
      eye.set(eye.x % BOX, eye.y % BOX, eye.z % BOX);
    }
    // leaves ride the wind more than they fall
    set(this.litterMat, look.litter, 0.8, 0.9, 0xffffff);
    const colors = this.litterMat.uniforms.uColors!.value as THREE.Color[];
    SEASONS[look.litterSeason]!.litter.colors.forEach((c, i) => colors[i]!.setRGB(c[0], c[1], c[2]));
    this.litterMat.uniforms.uLight!.value = light;
    const scale = (camera.projectionMatrix.elements[5]! * (this.shared.uRes!.value as THREE.Vector2).y) / 2;
    this.snowMat.uniforms.uScale!.value = scale;
    this.litterMat.uniforms.uScale!.value = scale;
    r.render(this.scene, camera);
  }

  dispose(): void {
    this.boltProbe.geometry.dispose();
    this.boltMat.dispose();
    for (const b of this.bolts) {
      b.line.geometry.dispose();
      (b.line.material as THREE.Material).dispose();
    }
    for (const o of [this.rain, this.snow, this.litter]) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  }
}
