import * as THREE from 'three';
import { shared } from './ink-material';
import { OVERLAY_DEPTH } from './precipitation';
import { SandField, sandFieldGLSL } from './sand-field';
import { windFrontGLSL } from './wind-front';

// Soft rolls of low dust and fine saltating grains share a single depth-aware
// instanced draw. Every centre is advected in world metres, then lifted off
// the surveyed surface. Their thin silhouettes survive the brush pass.
const vertex = /* glsl */ `
${sandFieldGLSL}
${windFrontGLSL}
attribute vec4 aSeed;
uniform vec2 uWind, uWindAtOrigin, uTravel;
uniform vec3 uEye;
uniform float uTime;
varying float vDepth, vOpacity, vPhase;
varying vec2 vQuad;
void main() {
  bool grain = aSeed.w < 0.0;
  float span = grain ? 32.0 : 128.0;
  vec2 move = uTravel * (grain ? 1.0 : aSeed.z > 0.5 ? 0.75 : 0.5);
  vec2 delta = mod(aSeed.xy * span + move - uEye.xz + 0.5 * span, span) - 0.5 * span;
  vec2 centre = delta + uEye.xz;
  vec2 bed = sandAt(centre);
  float gust = windFront(centre + uWindAtOrigin, uWind);
  float phase = aSeed.z * 6.2831853;
  float size = abs(aSeed.w);
  float hop = sin(phase + uTime * (grain ? 4.0 + 2.5 * size : 0.75 + 0.3 * size));
  float lift = (0.22 + 0.78 * hop * hop) * (0.26 + 0.95 * size) * (0.60 + 1.2 * gust);
  float reach = grain ? 14.0 : 49.0;
  float range = length(vec3(delta, bed.x - uEye.y));
  float fade = smoothstep(0.7, grain ? 1.8 : 4.5, range) * (1.0 - smoothstep(reach * 0.68, reach, range));
  vec2 axis = uWind / max(length(uWind), 0.001);
  vec3 pos = vec3(centre.x, bed.x + (grain ? lift : 0.22 + 0.7 * lift), centre.y);
  vec2 corner = position.xy;
  vec3 view = mat3(viewMatrix) * (pos - uEye);
  vec3 projected = mat3(viewMatrix) * vec3(axis.x, 0.0, axis.y);
  if (grain) {
    float scale = 0.0038 + 0.005 * size + 0.00055 * range;
    view.xy += scale * corner + projected.xy * corner.x * scale * clamp(10.0 * projected.x, -1.0, 1.0) * 2.4;
  } else {
    // Project the direction up the slope onto a camera-facing puff. A real
    // cross-plane would turn into a bright vertical line when seen end on.
    float halfWidth = 2.2 + size * 3.2;
    vec2 ahead = sandAt(centre + axis * halfWidth);
    vec2 behind = sandAt(centre - axis * halfWidth);
    float slope = 0.5 * (ahead.x - behind.x);
    fade *= min(ahead.y, behind.y) * (1.0 - smoothstep(1.1, 2.6, abs(slope)));
    vec3 tangent = projected * halfWidth + mat3(viewMatrix)[1] * slope;
    float spread = sqrt(0.85 + tangent.x * tangent.x);
    view.x += spread * corner.x;
    view.y += corner.x * tangent.x * tangent.y / spread + corner.y * (0.40 + 0.84 * size);
  }
  vQuad = corner;
  vDepth = -view.z;
  vPhase = phase;
  vOpacity = uSandLift * bed.y * fade * (grain ? 0.56 + 0.54 * gust : 0.19 + 0.39 * gust);
  gl_Position = projectionMatrix * vec4(view, 1.0);
}`;

const fragment = /* glsl */ `
precision highp float;
${OVERLAY_DEPTH}
uniform sampler2D uNoise;
uniform float uTime;
uniform vec3 uTint;
varying vec2 vQuad;
varying float vOpacity, vPhase;
void main() {
  if (vOpacity < 0.003) discard;
  float gap = linDepth(texture2D(uDepth, gl_FragCoord.xy / uRes).x) - vDepth;
  float a = vOpacity * smoothstep(0.0, 0.24, gap);
  vec2 q = vQuad;
  vec2 p = q * vec2(4.2, 1.7) + vec2(vPhase * 21.0 - uTime * 0.92, vPhase * 7.0);
  float billow = texture2D(uNoise, p / 256.0).r;
  float roll = texture2D(uNoise, (p * 2.6 + vec2(uTime, 0.0)) / 256.0).r;
  q.y += (billow - 0.5) * 0.62 + (roll - 0.5) * 0.23;
  float edge = max(0.0, 1.0 - dot(q, q));
  a *= edge * edge * (0.24 + 0.77 * billow + 0.35 * roll);
  if (a < 0.003) discard;
  gl_FragColor = vec4(uTint, a);
}`;

export class BlowingSand {
  readonly field = new SandField();
  private readonly scene = new THREE.Scene();
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly material: THREE.ShaderMaterial;
  private readonly eye = new THREE.Vector3();
  private readonly travel = new THREE.Vector2();
  private readonly tint = new THREE.Vector3();
  readonly res = new THREE.Vector2(2, 2);

  constructor(depth: THREE.Texture, noise: THREE.Texture) {
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(
      [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3,
    ));
    this.geometry.setIndex([0, 1, 2, 0, 2, 3]);
    let h = 0x682d1ac;
    const rand = () => (h = (Math.imul(h, 1664525) + 1013904223) >>> 0) / 4294967296;
    // One broad plume per group of six. Low quality draws the same mix.
    const seeds = new Float32Array(6 * 520 * 4);
    for (let i = 0; i < seeds.length; i += 4) {
      seeds[i] = rand();
      seeds[i + 1] = rand();
      seeds[i + 2] = rand();
      seeds[i + 3] = (i % 24 === 0 ? 1 : -1) * (0.05 + 0.95 * rand());
    }
    this.geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uDepth: { value: depth }, uRes: { value: this.res }, uReversedDepth: shared.uReversedDepth,
        uNear: { value: 0.1 }, uFar: { value: 500 }, uTime: shared.uTime,
        uEye: { value: this.eye }, uTravel: { value: this.travel }, uWind: shared.uWind,
        uWindAtOrigin: shared.uWindAtOrigin, uTint: { value: this.tint }, uNoise: { value: noise },
        uSandField: { value: this.field.texture }, uSandLift: { value: 0 },
      },
      vertexShader: vertex, fragmentShader: fragment,
      side: THREE.DoubleSide, transparent: true, depthTest: false, depthWrite: false,
    });
    this.material.forceSinglePass = true;
    const mesh = new THREE.Mesh(this.geometry, this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  async prepare(r: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera): Promise<void> {
    await r.compileAsync(this.scene, camera);
  }

  warmUp(r: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera): void {
    this.material.uniforms.uSandLift!.value = 0;
    this.geometry.instanceCount = 1;
    r.render(this.scene, camera);
  }

  render(r: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, lift: number,
    sun: THREE.Vector3, colour: number, cheap: boolean): void {
    const u = this.material.uniforms;
    u.uSandLift!.value = lift;
    u.uNear!.value = camera.near;
    u.uFar!.value = camera.far;
    this.eye.setFromMatrixPosition(shared.uInvViewLocal.value);
    const drift = shared.uWindDrift.value;
    this.travel.set(drift.x % 512, drift.y % 512);
    this.tint.set(0.97 + colour * 0.14, 0.95 - colour * 0.01, 0.93 - colour * 0.16).multiply(sun);
    // Match the sky's fill at night without making the grains emissive.
    this.tint.multiplyScalar(0.48 + 0.52 * THREE.MathUtils.smoothstep(sun.x, 0.38, 1.06));
    this.geometry.instanceCount = this.geometry.getAttribute('aSeed').count / (cheap ? 2 : 1);
    r.render(this.scene, camera);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.field.texture.dispose();
  }
}
