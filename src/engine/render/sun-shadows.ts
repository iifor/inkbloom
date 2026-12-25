// Sun shadows: a depth map from the sun's side, covering a square of ground around the camera,
// which ink-material.ts reads to darken what the sun cannot see.
//
// Performance architecture:
// 1. Depth-only proxy pass with zero `discard` or texture reads, keeping hardware Early-Z active.
// 2. Static/dynamic separation: static terrain, buildings and trees are cached in `staticRt` and
//    blitted into `rt` via WebGL2 `blitFramebuffer`, so only dynamic SkinnedMeshes redraw per frame
//    until the camera moves past STATIC_REUSE_RADIUS or STATIC_TTL_MS elapses.
import * as THREE from 'three';
import { crownWindGLSL } from './crown-wind';
import { shared, SHADOW_ONLY_LAYER } from './ink-material';

/** Depth-only vertex shader: poses instanced trees and skinned characters without fragment work. */
const shadowVert = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
uniform vec2 uWind;
uniform float uTime;
${crownWindGLSL}
void main() {
  #include <skinbase_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  vec4 world = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    if (aGrowth > 0.0) world.xyz = treeForm(transformed);
    world = instanceMatrix * world;
    world.xz += crownOffset(uWind, uTime);
  #endif
  gl_Position = projectionMatrix * (modelViewMatrix * world);
}`;
/** Empty fragment shader with colorWrite:false — no discard, so GPU Early-Z runs at full speed. */
const shadowFrag = /* glsl */ `
precision highp float;
void main() {}`;

/** Half the side of the square of ground that gets sun shadows, metres. */
const SHADOW_REACH = 56;
const SHADOW_SIZE = 1024;
/** Static shadow cache bounds (well inside the 8.96 m edge feather of the 56 m frustum). */
const STATIC_REUSE_RADIUS = 1.8;
const STATIC_TTL_MS = 400;
const BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _centre = new THREE.Vector3();
const _rel = new THREE.Vector3();

function makeShadowTarget(reversed: boolean): { rt: THREE.WebGLRenderTarget; depth: THREE.DepthTexture } {
  const depth = new THREE.DepthTexture(SHADOW_SIZE, SHADOW_SIZE);
  depth.format = THREE.DepthFormat;
  depth.type = THREE.FloatType;
  // Compare before filtering. WebGL2 shadow samplers provide the same 2x2
  // PCF footprint in a single texture lookup for each shadow tap.
  depth.compareFunction = reversed ? THREE.GreaterEqualCompare : THREE.LessEqualCompare;
  depth.minFilter = depth.magFilter = THREE.LinearFilter;
  const rt = new THREE.WebGLRenderTarget(SHADOW_SIZE, SHADOW_SIZE, {
    type: THREE.UnsignedByteType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthTexture: depth,
    depthBuffer: true,
    stencilBuffer: false,
    generateMipmaps: false,
  });
  return { rt, depth };
}

export class SunShadows {
  private readonly rt: THREE.WebGLRenderTarget;
  private readonly staticRt: THREE.WebGLRenderTarget;
  private readonly at = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly staticAt = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly sun = new THREE.Vector3(0, 1, 0);
  private readonly staticSun = new THREE.Vector3(0, 1, 0);
  private reusableUntil = -Infinity;
  private staticValidUntil = -Infinity;
  /** Local anchor (multiples of 64 m) so texel snapping does not amplify tiny sun rotations at 1e6 m. */
  private readonly snapOrigin = new THREE.Vector2(0, 0);
  private readonly cam = new THREE.OrthographicCamera(
    -SHADOW_REACH,
    SHADOW_REACH,
    SHADOW_REACH,
    -SHADOW_REACH,
    1,
    500,
  );
  private readonly material = new THREE.ShaderMaterial({
    uniforms: {
      uWind: shared.uWind,
      uTime: shared.uTime,
    },
    vertexShader: shadowVert,
    fragmentShader: shadowFrag,
    colorWrite: false,
    side: THREE.DoubleSide,
  });
  private readonly dynamicMeshes: THREE.Object3D[] = [];
  private readonly staticMeshes: THREE.Object3D[] = [];
  private lastStaticCount = -1;

  constructor(reversed = false) {
    // The depth material is shared with non-tree instanced geometry.
    Object.assign(this.material.defaultAttributeValues, { aGrowth: [0] });
    this.cam.layers.enable(SHADOW_ONLY_LAYER);
    const main = makeShadowTarget(reversed);
    this.rt = main.rt;
    this.staticRt = makeShadowTarget(reversed).rt;
    shared.uShadowMap.value = main.depth;
    shared.uShadowTexel.value = 1 / SHADOW_SIZE;
  }

  /**
   * Draw the scene's depth as the sun (from `dir`) sees it, centred on the camera.
   * Move in whole texels so edges do not crawl as the player walks. A jump, change
   * of light or long frame forces a fresh map even if the last one was reusable.
   * Returns true only when this draw also updated the scene's world matrices.
   */
  update(
    gl: THREE.WebGLRenderer,
    scene: THREE.Scene,
    cam: THREE.Camera,
    dir: THREE.Vector3,
    _renderOrigin?: THREE.Vector2,
    now = performance.now(),
    flightAltitude = 0,
  ): boolean {
    // Centre the shadow frustum on the camera itself (not swung ahead along camera forward)
    // so turning the camera left/right never slides or shifts the shadow map.
    _centre.setFromMatrixPosition(cam.matrixWorld);
    // Retain the matching world-to-shadow matrix for at most one short frame.
    // The renderer still composes it with the current view on every draw.
    const reuseRadius = flightAltitude >= 16 ? 2.4 : 0.35;
    if (
      now < this.reusableUntil &&
      shared.uShadowOn.value > 0 &&
      shared.uShadowMap.value === this.rt.depthTexture &&
      _centre.distanceToSquared(this.at) < reuseRadius * reuseRadius &&
      this.sun.distanceToSquared(dir) < 0.001 ** 2
    ) {
      this.reusableUntil = -Infinity;
      return false;
    }
    const canReuseStatic =
      this.supportsStaticSplit(gl) &&
      now < this.staticValidUntil &&
      shared.uShadowOn.value > 0 &&
      shared.uShadowMap.value === this.rt.depthTexture &&
      _centre.distanceToSquared(this.staticAt) < STATIC_REUSE_RADIUS * STATIC_REUSE_RADIUS &&
      this.staticSun.distanceToSquared(dir) < 0.001 ** 2;

    if (!canReuseStatic) {
      // Keep the texel-snap reference within 64 m of the camera so tiny per-frame sun rotations
      // cannot multiply by 1e6 m world coordinates and slide the shadow texel grid sideways.
      if (
        Math.abs(_centre.x - this.snapOrigin.x) > 64 ||
        Math.abs(_centre.z - this.snapOrigin.y) > 64
      ) {
        this.snapOrigin.set(Math.round(_centre.x / 64) * 64, Math.round(_centre.z / 64) * 64);
      }
      _rel.set(_centre.x - this.snapOrigin.x, _centre.y, _centre.z - this.snapOrigin.y);
      // light-space axes, then snap the local offset to the texel grid along them
      _right.set(0, 1, 0).cross(dir).normalize();
      _up.crossVectors(dir, _right).normalize();
      const texel = (SHADOW_REACH * 2) / SHADOW_SIZE;
      const r = Math.round(_rel.dot(_right) / texel) * texel - _rel.dot(_right);
      const u = Math.round(_rel.dot(_up) / texel) * texel - _rel.dot(_up);
      _centre.addScaledVector(_right, r).addScaledVector(_up, u);
      this.staticAt.copy(_centre);
      this.staticSun.copy(dir);
      const sc = this.cam;
      sc.position.copy(_centre).addScaledVector(dir, 250);
      sc.up.copy(_up);
      sc.lookAt(_centre);
      sc.updateMatrixWorld();
      shared.uShadowMatrix.value.multiplyMatrices(BIAS, sc.projectionMatrix).multiply(sc.matrixWorldInverse);
      this.staticValidUntil = now + STATIC_TTL_MS;
    }
    this.at.copy(_centre);
    shared.uShadowOn.value = 1;
    this.sun.copy(dir);
    const updated = this.draw(gl, scene, cam, canReuseStatic);
    this.reusableUntil = now + 22;
    return updated && scene.matrixWorldAutoUpdate;
  }

  /** Whether the renderer exposes a WebGL2 context + initialized FBOs for depth blitting. */
  private supportsStaticSplit(gl: THREE.WebGLRenderer): boolean {
    if (typeof gl.getContext !== 'function' || !gl.properties) return false;
    const raw = gl.getContext() as Partial<WebGL2RenderingContext> | null;
    return !!raw && typeof raw.blitFramebuffer === 'function';
  }

  /** Blit cached static depth from `staticRt` into `rt`. Returns false if FBOs are not yet bound. */
  private blitStaticDepth(gl: THREE.WebGLRenderer): boolean {
    const props = gl.properties;
    if (!props) return false;
    const srcFbo = (props.get(this.staticRt) as { __webglFramebuffer?: WebGLFramebuffer } | undefined)?.__webglFramebuffer;
    const dstFbo = (props.get(this.rt) as { __webglFramebuffer?: WebGLFramebuffer } | undefined)?.__webglFramebuffer;
    if (!srcFbo || !dstFbo) return false;
    const raw = gl.getContext() as WebGL2RenderingContext;
    // WebGL2 blitFramebuffer is affected by SCISSOR_TEST; temporarily disable if active.
    const hadScissor = typeof raw.isEnabled === 'function' ? raw.isEnabled(raw.SCISSOR_TEST) : false;
    if (hadScissor) raw.disable(raw.SCISSOR_TEST);
    try {
      raw.bindFramebuffer(raw.READ_FRAMEBUFFER, srcFbo);
      raw.bindFramebuffer(raw.DRAW_FRAMEBUFFER, dstFbo);
      raw.blitFramebuffer(
        0, 0, SHADOW_SIZE, SHADOW_SIZE,
        0, 0, SHADOW_SIZE, SHADOW_SIZE,
        raw.DEPTH_BUFFER_BIT, raw.NEAREST,
      );
      raw.bindFramebuffer(raw.READ_FRAMEBUFFER, null);
    } finally {
      if (hadScissor) raw.enable(raw.SCISSOR_TEST);
    }
    return true;
  }

  /** Whether a mesh moves independently (skinned rigs, held gear, deer, boats, spinning rotors). */
  private isDynamicShadowCaster(object: THREE.Object3D): boolean {
    if ((object as THREE.SkinnedMesh).isSkinnedMesh) return true;
    if (object.name === 'waterwheel:rotor' || object.name.startsWith('inkbloom-gear') || object.name.startsWith('deer:'))
      return true;
    for (let p = object.parent; p; p = p.parent) {
      if ((p as THREE.Bone).isBone || p.userData?.characterFigure || p.name.startsWith('deer:')) return true;
    }
    return false;
  }

  /** Partition visible shadow-casting meshes into static geometry and dynamic actors/props. */
  private partitionShadowCasters(scene: THREE.Scene): void {
    this.staticMeshes.length = 0;
    this.dynamicMeshes.length = 0;
    const mask = this.cam.layers.mask;
    scene.traverseVisible((object) => {
      if (!(object as THREE.Mesh).isMesh) return;
      if ((object.layers.mask & mask) === 0) return;
      if (this.isDynamicShadowCaster(object)) this.dynamicMeshes.push(object);
      else this.staticMeshes.push(object);
    });
  }

  /** compileAsync does not use scene.overrideMaterial, so substitute it only during preparation. */
  async prepare(gl: THREE.WebGLRenderer, scene: THREE.Scene): Promise<void> {
    const target = gl.getRenderTarget();
    const materials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
    scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        materials.set(object, object.material);
        object.material = this.material;
      }
    });
    try {
      gl.setRenderTarget(this.rt);
      await gl.compileAsync(scene, this.cam);
    } finally {
      for (const [mesh, material] of materials) mesh.material = material;
      gl.setRenderTarget(target);
    }
  }

  /** Draw the map from where the sun's camera stands now. Returns true if scene world matrices were updated. */
  draw(gl: THREE.WebGLRenderer, scene: THREE.Scene, cam: THREE.Camera, reuseStatic = false): boolean {
    // the held tool hangs off the camera; it should not throw a shadow
    const camVisible = cam.visible;
    const previous = scene.overrideMaterial;
    cam.visible = false;
    scene.overrideMaterial = this.material;
    let updated = false;
    try {
      // A preceding post-process can leave depth writes disabled, including for clears.
      gl.state.buffers.depth.setMask(true);
      if (!this.supportsStaticSplit(gl)) {
        gl.setRenderTarget(this.rt);
        gl.clear(false, true, false);
        gl.render(scene, this.cam);
        return true;
      }
      this.partitionShadowCasters(scene);
      const staticChanged = this.staticMeshes.length !== this.lastStaticCount;
      if (!reuseStatic || staticChanged) {
        this.lastStaticCount = this.staticMeshes.length;
        // Render static geometry only into staticRt.
        for (const m of this.dynamicMeshes) m.visible = false;
        try {
          gl.setRenderTarget(this.staticRt);
          gl.clear(false, true, false);
          gl.render(scene, this.cam);
          updated = true;
        } finally {
          for (const m of this.dynamicMeshes) m.visible = true;
        }
      }
      // Ensure rt's FBO exists, then blit static depth and overlay dynamic SkinnedMeshes only.
      gl.setRenderTarget(this.rt);
      if (this.blitStaticDepth(gl)) {
        if (this.dynamicMeshes.length) {
          for (const m of this.staticMeshes) m.visible = false;
          const auto = scene.matrixWorldAutoUpdate;
          if (updated) scene.matrixWorldAutoUpdate = false;
          try {
            gl.setRenderTarget(this.rt);
            gl.render(scene, this.cam);
            updated = true;
          } finally {
            scene.matrixWorldAutoUpdate = auto;
            for (const m of this.staticMeshes) m.visible = true;
          }
        }
      } else {
        // First-frame fallback before both FBOs are bound: render full scene once.
        gl.clear(false, true, false);
        gl.render(scene, this.cam);
        updated = true;
      }
      return updated;
    } finally {
      this.staticMeshes.length = 0;
      this.dynamicMeshes.length = 0;
      scene.overrideMaterial = previous;
      cam.visible = camVisible;
    }
  }

  dispose(): void {
    this.rt.dispose();
    this.staticRt.dispose();
    this.material.dispose();
  }
}
