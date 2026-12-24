// Sun shadows: a depth map from the sun's side, covering a square of ground a little ahead of
// the camera, which ink-material.ts reads to darken what the sun cannot see. A tree's crown
// lets the sun through the gaps between its leaf clusters, so its shade is dappled.
import * as THREE from 'three';
import { color } from '@/content/palette';
import { crownWindGLSL } from './crown-wind';
import { TREE_FOLIAGE } from './geometry-builder';
import { shared, SHADOW_ONLY_LAYER } from './ink-material';

/** Everything as the sun sees it: depth only. Posed like the ink material's meshes (instanced,
 * skinned), without what never throws a shadow (grass sways on its own layer). */
const shadowVert = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
uniform mat4 uShadowInvViewLocal;
uniform vec3 uSunDir;
attribute float aColor;
attribute float aSurface;
attribute vec2 aPane;
uniform vec2 uWind;
uniform float uTime;
${crownWindGLSL}
varying vec2 vSpray;
varying float vPigment;
varying vec2 vSunFoot;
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
  vec4 mv = modelViewMatrix * world;
  // This projection is affine. Compute it once per vertex so leaves at
  // different heights on the same light ray share exactly the same pattern.
  vec3 local = (uShadowInvViewLocal * mv).xyz;
  vSunFoot = local.xz - uSunDir.xz * (local.y / max(uSunDir.y, 0.04));
  vSpray = aSurface == ${TREE_FOLIAGE}.0 ? aPane : vec2(0.0);
  // Legacy groves use leaf pigments. Tagged wilderness crowns can also
  // use the red, gold and pink pigments of solid roofs and walls.
  vPigment = aSurface == ${TREE_FOLIAGE}.0 && aColor != ${color('cedar')}.0 ? ${color('leaf')}.0 : aColor;
  gl_Position = projectionMatrix * mv;
}`;
const shadowFrag = /* glsl */ `
precision highp float;
uniform sampler2D uCanopyBrush;
uniform sampler2D uCrownSprays;
varying vec2 vSpray;
uniform vec2 uBoughSway;
varying float vPigment;
varying vec2 vSunFoot;
void main() {
  float pigment = floor(vPigment + 0.5);
  bool cedar = pigment == ${color('cedar')}.0;
  if (vSpray.x < -1.2 && vSpray.x > -2.3) {
    if (texture2D(uCrownSprays, vec2(vSpray.x + 2.25, vSpray.y)).r < 0.44) discard;
  } else if (cedar || pigment == ${color('leaf')}.0 || pigment == ${color('canopy')}.0) {
    // Both scales tile exactly when the render origin shifts by 512 m.
    // A broad opening breaks up the smaller leaf marks. Vary their motion
    // across the crown, while keeping the outer shadow fixed to its tree.
    vec2 bough = texture2D(uCanopyBrush, vSunFoot * (39.0 / 512.0)).rb;
    vec2 moving = vSunFoot - uBoughSway * (0.28 + 1.4 * bough.y);
    vec2 sheet = texture2D(uCanopyBrush, moving * (139.0 / 512.0)).rg;
    float density = (cedar ? sheet.g : sheet.r) + (bough.x - 0.5) * 0.54;
    if (density < (cedar ? 0.34 : 0.43)) discard;
  }
  gl_FragColor = vec4(1.0);
}`;

/** Half the side of the square of ground that gets sun shadows, metres. */
const SHADOW_REACH = 56;
const SHADOW_SIZE = 1024;
const BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _centre = new THREE.Vector3();
const _rel = new THREE.Vector3();

export class SunShadows {
  private readonly rt: THREE.WebGLRenderTarget;
  private readonly at = new THREE.Vector3(Infinity, Infinity, Infinity);
  private reusableUntil = -Infinity;
  /** Local anchor (multiples of 64 m) so texel snapping does not amplify tiny sun rotations at 1e6 m. */
  private readonly snapOrigin = new THREE.Vector2(0, 0);
  private readonly invViewLocal = new THREE.Matrix4();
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
      uCanopyBrush: shared.uCanopyBrush,
      uCrownSprays: shared.uCrownSprays,
      uWind: shared.uWind,
      uTime: shared.uTime,
      uBoughSway: { value: new THREE.Vector2() },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uShadowInvViewLocal: { value: new THREE.Matrix4() },
    },
    vertexShader: shadowVert,
    fragmentShader: shadowFrag,
    colorWrite: false,
    side: THREE.DoubleSide,
  });

  constructor(reversed = false) {
    // The depth material is shared with non-tree instanced geometry.
    Object.assign(this.material.defaultAttributeValues, { aGrowth: [0] });
    this.cam.layers.enable(SHADOW_ONLY_LAYER);
    const depth = new THREE.DepthTexture(SHADOW_SIZE, SHADOW_SIZE);
    depth.format = THREE.DepthFormat;
    depth.type = THREE.FloatType;
    // Compare before filtering. WebGL2 shadow samplers provide the same 2x2
    // PCF footprint in a single texture lookup for each shadow tap.
    depth.compareFunction = reversed ? THREE.GreaterEqualCompare : THREE.LessEqualCompare;
    depth.minFilter = depth.magFilter = THREE.LinearFilter;
    this.rt = new THREE.WebGLRenderTarget(SHADOW_SIZE, SHADOW_SIZE, {
      type: THREE.UnsignedByteType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthTexture: depth,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    shared.uShadowMap.value = depth;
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
    renderOrigin?: THREE.Vector2,
    now = performance.now(),
    flightAltitude = 0,
  ): boolean {
    // Centre the shadow frustum on the camera itself (not swung ahead along camera forward)
    // so turning the camera left/right never slides or shifts the shadow map.
    _centre.setFromMatrixPosition(cam.matrixWorld);
    // Retain the matching world-to-shadow matrix for at most one short frame.
    // The renderer still composes it with the current view on every draw.
    const sun = this.material.uniforms.uSunDir!.value as THREE.Vector3;
    // At cruising speed the camera travels over a metre per frame. The map
    // stays in world space and has an 8.96 m feather. Above nearby actors
    // allow a single frame of travel well inside that margin.
    const reuseRadius = flightAltitude >= 16 ? 2.4 : 0.35;
    if (
      now < this.reusableUntil &&
      shared.uShadowOn.value > 0 &&
      shared.uShadowMap.value === this.rt.depthTexture &&
      _centre.distanceToSquared(this.at) < reuseRadius * reuseRadius &&
      sun.distanceToSquared(dir) < 0.001 ** 2
    ) {
      this.reusableUntil = -Infinity;
      return false;
    }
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
    this.at.copy(_centre);
    const sc = this.cam;
    sc.position.copy(_centre).addScaledVector(dir, 250);
    sc.up.copy(_up);
    sc.lookAt(_centre);
    sc.updateMatrixWorld();
    const ox = renderOrigin?.x ?? this.snapOrigin.x;
    const oz = renderOrigin?.y ?? this.snapOrigin.y;
    this.invViewLocal.copy(sc.matrixWorld);
    this.invViewLocal.elements[12] = sc.position.x - ox;
    this.invViewLocal.elements[14] = sc.position.z - oz;
    (this.material.uniforms.uShadowInvViewLocal!.value as THREE.Matrix4).copy(this.invViewLocal);
    shared.uShadowMatrix.value.multiplyMatrices(BIAS, sc.projectionMatrix).multiply(sc.matrixWorldInverse);
    shared.uShadowOn.value = 1;
    sun.copy(dir);
    const wind = shared.uWind.value;
    const sway = this.material.uniforms.uBoughSway!.value as THREE.Vector2;
    const time = shared.uTime.value;
    const amplitude = 0.17 / (3 + wind.length());
    const along = Math.sin(time * 1.73) + 0.32 * Math.sin(time * 3.67);
    const side = 0.48 * Math.cos(time * 2.21);
    sway.set(wind.x * along - wind.y * side, wind.y * along + wind.x * side).multiplyScalar(amplitude);
    this.draw(gl, scene, cam);
    this.reusableUntil = now + 22;
    return scene.matrixWorldAutoUpdate;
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

  /** Draw the map from where the sun's camera stands now. */
  draw(gl: THREE.WebGLRenderer, scene: THREE.Scene, cam: THREE.Camera): void {
    // the held tool hangs off the camera; it should not throw a shadow
    const camVisible = cam.visible;
    const previous = scene.overrideMaterial;
    cam.visible = false;
    scene.overrideMaterial = this.material;
    try {
      gl.setRenderTarget(this.rt);
      // A preceding post-process can leave depth writes disabled, including for clears.
      gl.state.buffers.depth.setMask(true);
      gl.clear(false, true, false);
      gl.render(scene, this.cam);
    } finally {
      scene.overrideMaterial = previous;
      cam.visible = camVisible;
    }
  }

  dispose(): void {
    this.rt.dispose();
    this.material.dispose();
  }
}
