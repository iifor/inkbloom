import * as THREE from 'three';
import { disposeTree } from '@/engine/resources';
import { shared } from '@/engine/render/ink-material';
import { OVERLAY_DEPTH } from '@/engine/render/precipitation';

const scene = new THREE.Scene();
const beacons = new Set<LandmarkBeacon>();
const depth = {
  uDepth: { value: null as THREE.Texture | null },
  uRes: { value: new THREE.Vector2() },
  uNear: { value: 0.08 }, uFar: { value: 500 },
  uReversedDepth: shared.uReversedDepth,
  uPlanetBend: shared.uPlanetBend,
  uTime: shared.uTime,
};

/** Only visits loaded landmarks, never traverses the entire world a second time. */
export function renderLandmarkBeacons(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera,
  texture: THREE.Texture): void {
  if (!beacons.size) return;
  depth.uDepth.value = texture;
  const target = renderer.getRenderTarget();
  if (target) depth.uRes.value.set(target.width, target.height);
  else renderer.getDrawingBufferSize(depth.uRes.value);
  depth.uNear.value = camera.near;
  depth.uFar.value = camera.far;
  for (const beacon of beacons) beacon.sync();
  renderer.render(scene, camera);
}

/** Unlit landmarks, composited after painting with terrain occlusion. */
export class LandmarkBeacon {
  // Keep a reference for each renderer: disposing the last beacon must not release
  // its programs and make the next streamed landmark compile during gameplay.
  private static readonly warmups = new WeakMap<THREE.WebGLRenderer, LandmarkBeacon>();
  readonly root = new THREE.Group();
  private readonly visual = new THREE.Group();
  private readonly tint = { value: new THREE.Color() };
  private readonly gem: THREE.Mesh;
  private ink: boolean | undefined;

  /** Prepare both overlay programs and their first draw while the loading screen is up. */
  static async prepare(
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera,
    texture: THREE.Texture,
  ): Promise<void> {
    if (this.warmups.has(renderer)) return;
    const probe = new LandmarkBeacon();
    beacons.delete(probe);
    const warmScene = new THREE.Scene();
    warmScene.add(probe.visual);
    camera.updateWorldMatrix(true, false);
    probe.visual.matrix
      .copy(camera.matrixWorld)
      .multiply(new THREE.Matrix4().makeTranslation(0, -4, -12));
    for (const child of probe.visual.children) child.frustumCulled = false;
    depth.uDepth.value = texture;
    const target = renderer.getRenderTarget();
    if (target) depth.uRes.value.set(target.width, target.height);
    else renderer.getDrawingBufferSize(depth.uRes.value);
    depth.uNear.value = camera.near;
    depth.uFar.value = camera.far;
    try {
      await renderer.compileAsync(warmScene, camera);
      renderer.render(warmScene, camera);
      this.warmups.set(renderer, probe);
    } finally {
      probe.visual.removeFromParent();
      for (const child of probe.visual.children) {
        const mesh = child as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
        mesh.geometry.dispose();
        if (!this.warmups.has(renderer)) mesh.material.dispose();
      }
    }
  }

  constructor() {
    this.root.name = 'landmark-beacon';
    const material = (beam: boolean) => new THREE.ShaderMaterial({
      uniforms: { ...depth, tint: this.tint },
      vertexShader: `uniform float uPlanetBend; varying vec2 vUv; varying float vDepth;
        void main() {
          vUv = uv;
          vec4 world = modelMatrix * vec4(position, 1.0);
          ${beam ? `vec4 center = modelMatrix * vec4(0.0, position.y, 0.0, 1.0);
          vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          world = vec4(center.xyz + right * position.x, 1.0);` : ''}
          vec2 offset = world.xz - cameraPosition.xz;
          world.y -= dot(offset, offset) * uPlanetBend;
          vec4 view = viewMatrix * world;
          vDepth = -view.z;
          gl_Position = projectionMatrix * view;
        }`,
      fragmentShader: `${OVERLAY_DEPTH}
        uniform vec3 tint; uniform float uTime; varying vec2 vUv;
        void main() {
          float light = 0.0;
          // Each strand has a bright moving tip and a long, tapering tail.
          // Offsets and differing speeds avoid a ladder of equally spaced blocks.
          for (int i = 0; i < 4; i++) {
            float seed = float(i);
            float head = fract(uTime * (0.075 + seed * 0.009) + seed * 0.237) * 1.5 - 0.1;
            float behind = head - vUv.y;
            float length = 0.24 + seed * 0.035;
            float tail = 1.0 - smoothstep(0.0, length, max(behind, 0.0));
            float tip = smoothstep(-0.012, 0.012, behind);
            float center = 0.23 + seed * 0.18 + sin(vUv.y * 5.0 + seed * 2.0 + uTime * 0.25) * 0.045;
            float width = 0.006 + 0.009 * tail;
            float d = abs(vUv.x - center) / width;
            float core = exp(-d * d * 1.5);
            float glow = exp(-d * d * 0.12) * 0.24;
            light += (core + glow) * tail * tip;
          }
          float breathe = 0.78 + 0.22 * sin(uTime * 1.4);
          float alpha = ${beam ? 'min(0.85, light * 0.8) * smoothstep(0.0, 0.04, vUv.y) * (1.0 - smoothstep(0.78, 1.0, vUv.y))' : '0.65 * breathe'};
          alpha *= visible();
          if (alpha < 0.003) discard;
          gl_FragColor = vec4(${beam ? 'mix(tint, vec3(1.0), min(0.55, light * 0.4))' : 'tint'}, alpha);
        }`,
      transparent: true, depthTest: false, depthWrite: false,
      side: beam ? THREE.DoubleSide : THREE.FrontSide,
      blending: THREE.NormalBlending, toneMapped: false,
    });
    const column = new THREE.Mesh(new THREE.PlaneGeometry(3, 8), material(true));
    column.position.y = 4;
    const emblem = material(false);
    const gem = this.gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.3), emblem);
    gem.position.y = 2;
    this.visual.add(column, gem);
    this.visual.matrixAutoUpdate = false;
    scene.add(this.visual);
    beacons.add(this);
    this.setInk(false);
  }

  setInk(ink: boolean): void {
    if (this.ink === ink) return;
    this.ink = ink;
    this.tint.value.setHex(ink ? 0xbb74ff : 0xffdf91);
    this.root.userData.faction = ink ? 'ink' : 'villager';
  }

  sync(): void {
    let shown = true, attached = false;
    for (let node: THREE.Object3D | null = this.root; node; node = node.parent) {
      if (!node.visible) shown = false;
      if ((node as THREE.Scene).isScene) attached = true;
    }
    shown &&= attached;
    this.visual.visible = shown;
    if (shown) {
      const t = shared.uTime.value;
      this.gem.position.y = 2 + Math.sin(t * 1.2) * 0.15;
      this.gem.rotation.set(Math.sin(t * 0.6) * 0.14, t * 0.45, 0);
      this.root.updateWorldMatrix(true, false);
      this.visual.matrix.copy(this.root.matrixWorld);
      this.visual.matrixWorldNeedsUpdate = true;
    }
  }

  dispose(): void {
    beacons.delete(this);
    disposeTree(this.visual);
    this.root.removeFromParent();
  }
}
