import * as THREE from 'three';

export const WAKE_COUNT = 18;
const RANGE = 48;
const RESOLUTION = 384;
const TRAIL_COUNT = 14;
const TRAIL_LIFE = 1.65;

/** A top-down water disturbance field. Each stamp is a finite wave packet. */
export class WakeField {
  private readonly target = new THREE.WebGLRenderTarget(RESOLUTION, RESOLUTION, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
  });
  readonly texture = this.target.texture;
  readonly bounds = new THREE.Vector3(0, 0, RANGE);
  // GPU coordinates match the local water-plane reconstruction in the paint pass.
  // Keep the absolute treading source separate: it is rebased by InkRenderer.
  private readonly origin = new THREE.Vector2();
  private readonly wakes = Array.from({ length: WAKE_COUNT }, () => new THREE.Vector4());
  private readonly drift = Array.from({ length: WAKE_COUNT }, () => new THREE.Vector2());
  private readonly trail = Array.from({ length: TRAIL_COUNT }, () => new THREE.Vector4());
  private readonly flow = Array.from({ length: TRAIL_COUNT }, () => new THREE.Vector4());
  // The 12.5 cm wake texels blur the small waves around a treading swimmer.
  // Keep their source in world space and resolve the near crests in the paint pass.
  readonly tread = new THREE.Vector4(0, 0, -10, -10);
  private readonly bow = new THREE.Vector4();
  private readonly heading = new THREE.Vector3();
  private trailIndex = 0;
  private stampTime = -Infinity;
  private readonly geometry = new THREE.PlaneGeometry(2, 2);
  private readonly material = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uWakes: { value: this.wakes },
      uDrift: { value: this.drift },
      uTrail: { value: this.trail },
      uFlow: { value: this.flow },
      uBow: { value: this.bow },
      uHeading: { value: this.heading },
      uTime: { value: 0 },
      uBounds: { value: this.bounds },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform vec4 uWakes[${WAKE_COUNT}];
      uniform vec2 uDrift[${WAKE_COUNT}];
      uniform vec4 uTrail[${TRAIL_COUNT}];
      uniform vec4 uFlow[${TRAIL_COUNT}];
      uniform vec4 uBow;
      uniform vec3 uHeading;
      uniform float uTime;
      uniform vec3 uBounds;
      void main() {
        vec2 p = uBounds.xy + vUv * uBounds.z;
        vec2 bands = vec2(0.0);
        for (int i=0; i<${WAKE_COUNT}; i++) {
          vec4 wake = uWakes[i];
          float age = uTime - wake.z;
          if (wake.w <= 0.0 || age < 0.0 || age > 2.4) continue;
          vec2 delta = p - wake.xy - uDrift[i] * age * 0.55;
          delta.x *= 1.08;
          float radius = age * mix(1.15, 1.95, wake.w);
          if (dot(delta, delta) > (radius + 0.65) * (radius + 0.65)) continue;
          float distort = sin(3.4*delta.x + 1.5*delta.y) * cos(2.6*delta.y + float(i));
          float edge = length(delta) - radius + 0.067 * distort;
          float width = 0.13 + 0.044 * age;
          vec3 wave = vec3(edge, edge + 0.32, edge - 0.13) / width;
          vec3 band = exp(-wave * wave);
          float fade = wake.w * smoothstep(0.0, 0.14, age) * (1.0 - smoothstep(0.22, 2.4, age));
          fade *= mix(0.32, 1.0, smoothstep(-0.65, 0.55, distort));
          bands += vec2(band.x + band.y * 0.45, band.z) * fade;
        }
        // The blue channel holds broken foam, independent of the ring budget.
        // Leave each pair of crests in the water so the wake bends after a turn.
        float foam = 0.0;
        vec2 rel = p - uBow.xy;
        float elapsed = uTime - uBow.z;
        if (elapsed < ${TRAIL_LIFE} && dot(rel, rel) < 144.0 && uBow.w > 0.0) {
          float fleck = sin(p.x*13.5 + uTime*2.1) * cos(p.y*9.6 - uTime*3.3);
          for (int i=0; i<${TRAIL_COUNT}; ++i) {
            vec4 stamp = uTrail[i];
            float age = uTime - stamp.z;
            if (stamp.w <= 0.0 || age < 0.0 || age > ${TRAIL_LIFE}) continue;
            vec4 flow = uFlow[i];
            vec2 offset = p - stamp.xy - flow.zw * age * 0.74;
            if (dot(offset,offset) > 5.0) continue;
            float along = dot(offset, flow.xy);
            float side = abs(dot(offset, vec2(-flow.y, flow.x)));
            float width = 0.31 + age * (0.46 + stamp.w * 0.34);
            vec2 q = vec2(along / 0.48, (side - width + fleck * 0.065) / (0.13 + age * 0.07));
            float weight = stamp.w * (1.0 - smoothstep(0.04, ${TRAIL_LIFE}, age));
            float crest = exp(-dot(q,q));
            float churn = exp(-along*along*4.0 - side*side*13.0) * (0.48 + fleck * 0.24);
            foam = max(foam, weight * (crest + churn));
          }
          // Upstream, a raised bow wave wraps the chest and parts on both sides.
          if (elapsed < 0.32 && dot(rel,rel) < 2.25) {
            float fwd = dot(rel, uHeading.xy);
            float side = dot(rel, vec2(-uHeading.y, uHeading.x));
            float edge = length(vec2(max(0.0, fwd - 0.22), side * 1.26)) - 0.51;
            edge += 0.12 * min(fwd, 0.0) + 0.04 * fleck;
            float power = uBow.w * (0.47 + 0.64 * uHeading.z) * (1.0 - smoothstep(0.08,0.32,elapsed));
            float bow = exp(-edge*edge*51.0) * smoothstep(-0.62,0.14,fwd) * power;
            foam = max(foam, bow);
            bands.y += exp(-pow(abs(edge - 0.17)*7.0,2.0)) * power * smoothstep(-0.45,0.12,fwd);
          }
          foam *= 0.78 + 0.22 * fleck;
        }
        gl_FragColor = vec4(min(vec2(1.0), bands), min(1.0, foam), 1.0);
      }
    `,
  });
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private player = 0;
  private fish = 0;
  private latest = -Infinity;

  constructor() {
    const quad = new THREE.Mesh(this.geometry, this.material);
    quad.frustumCulled = false;
    this.scene.add(quad);
  }

  add(x: number, z: number, time: number, fromPlayer: boolean, strength: number, dx = 0, dz = 0): void {
    const i = fromPlayer ? this.player++ % 6 : 6 + (this.fish++ % (WAKE_COUNT - 6));
    this.wakes[i]!.set(x - this.origin.x, z - this.origin.y, time, strength);
    this.drift[i]!.set(dx, dz);
    this.latest = time;
  }

  swimmer(x: number, z: number, time: number, vx: number, vz: number, flowX: number, flowZ: number): void {
    if (vx * vx + vz * vz <= 0.25 * 0.25) {
      const t = this.tread;
      if (time - t.z > 0.6 || Math.abs(x - t.x) + Math.abs(z - t.y) > 1) t.w = time;
      t.set(x, z, time, t.w);
    }
    const dx = vx - flowX, dz = vz - flowZ;
    const speed = Math.hypot(dx, dz);
    if (speed < 0.18) return;
    const strength = Math.min(1, speed / 3.5);
    const upstream = Math.max(0, -(vx * flowX + vz * flowZ) / Math.max(0.01, 1.8 * Math.hypot(vx, vz)));
    this.bow.set(x - this.origin.x, z - this.origin.y, time, strength);
    this.heading.set(dx / speed, dz / speed, Math.min(1, upstream));
    this.latest = time;
    if (time - this.stampTime < TRAIL_LIFE / TRAIL_COUNT) return;
    const i = this.trailIndex++ % TRAIL_COUNT;
    this.stampTime = time;
    this.trail[i]!.set(x - this.origin.x, z - this.origin.y, time, strength);
    this.flow[i]!.set(dx / speed, dz / speed, flowX, flowZ);
  }

  /** Allocate the water target and compile the stamp shader before the first ripple. */
  async prepare(renderer: THREE.WebGLRenderer): Promise<void> {
    const target = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(this.target);
      await renderer.compileAsync(this.scene, this.camera);
    } finally {
      renderer.setRenderTarget(target);
    }
  }

  warmUp(renderer: THREE.WebGLRenderer): void {
    const target = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(this.target);
      renderer.render(this.scene, this.camera);
    } finally {
      renderer.setRenderTarget(target);
    }
  }

  render(renderer: THREE.WebGLRenderer, eye: THREE.Vector3, time: number, origin = this.origin): boolean {
    if (time - this.latest > 2.4) return false;
    if (!this.origin.equals(origin)) {
      const dx = this.origin.x - origin.x, dz = this.origin.y - origin.y;
      const shift = (stamp: THREE.Vector4) => {
        stamp.x += dx;
        stamp.y += dz;
      };
      this.wakes.forEach(shift);
      this.trail.forEach(shift);
      shift(this.bow);
      this.origin.copy(origin);
    }
    const cell = RANGE / RESOLUTION;
    this.bounds.set(
      Math.floor((eye.x - origin.x - RANGE / 2) / cell) * cell,
      Math.floor((eye.z - origin.y - RANGE / 2) / cell) * cell,
      RANGE,
    );
    this.material.uniforms.uTime!.value = time;
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, this.camera);
    return true;
  }

  dispose(): void {
    this.target.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
