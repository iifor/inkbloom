// Runtime Vertex Animation Texture (VAT) baker and GPU-instanced crowd renderer for hordes of
// identical monsters. Each monster model is baked once on first use into a compact Float32
// DataTexture (Idle / Walk / Run, 16 frames each); every distant or excess instance of that
// species then renders in a single InstancedMesh draw call with zero CPU skeleton updates.
import * as THREE from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { GLTF } from './gltf-loader';
import { color } from '@/content/palette';
import { ALWAYS_COLOR } from './geometry-builder';
import { makeVatAnimalMaterial, NO_SHADOW_LAYER } from './ink-material';

export const VAT_FRAMES_PER_CLIP = 16;
const VAT_CLIPS = 3; // 0 = Idle, 1 = Walk, 2 = Run
const MAX_TEX_WIDTH = 1024;
const INITIAL_CAPACITY = 32;

export interface VatTemplate {
  readonly geometry: THREE.BufferGeometry;
  readonly texture: THREE.DataTexture;
  readonly material: THREE.ShaderMaterial;
  readonly texWidth: number;
  readonly rowsPerFrame: number;
  readonly restHeight: number;
  readonly clipDurations: readonly [number, number, number];
}

function pickClip(clips: readonly THREE.AnimationClip[], patterns: readonly RegExp[]): THREE.AnimationClip | undefined {
  for (const pattern of patterns) {
    const found = clips.find((c) => pattern.test(c.name.slice(c.name.lastIndexOf('_') + 1)));
    if (found) return found;
  }
  return undefined;
}

const templateCache = new WeakMap<GLTF, VatTemplate | null>();

/** Bake Idle / Walk / Run skinned vertex positions of `gltf` into a single VAT DataTexture. */
export function bakeVatTemplate(key: string, gltf: GLTF): VatTemplate | null {
  if (templateCache.has(key ? gltf : gltf)) return templateCache.get(gltf) ?? null;
  const model = clone(gltf.scene);
  const mixer = new THREE.AnimationMixer(model);
  const clips = gltf.animations;
  const idle = pickClip(clips, [/^idle$/i, /^idle/i, /^fly/i, /^hover/i]) ?? clips[0];
  const walk = pickClip(clips, [/^walk/i, /^crawl|slither/i, /^fly/i, /^run/i, /^jump/i]) ?? idle;
  const run = pickClip(clips, [/^run|sprint|gallop|fast|charge/i, /^walk/i, /^jump/i]) ?? walk;
  const chosen = [idle, walk, run] as const;

  const meshes: THREE.Mesh[] = [];
  model.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.geometry?.attributes.position) meshes.push(obj);
  });
  if (!meshes.length) {
    templateCache.set(gltf, null);
    return null;
  }

  // Evaluate rest pose to measure height and center offset.
  const restAction = idle ? mixer.clipAction(idle) : undefined;
  restAction?.play();
  mixer.update(0);
  model.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(model, true);
  const floor = bounds.min.y;
  const restHeight = Math.max(0.05, bounds.max.y - bounds.min.y);
  const centerX = (bounds.min.x + bounds.max.x) * 0.5;
  const centerZ = (bounds.min.z + bounds.max.z) * 0.5;

  // Merge all sub-meshes into one flat BufferGeometry with stable vertex indices.
  let totalVerts = 0;
  let totalIndices = 0;
  for (const m of meshes) {
    const pos = m.geometry.getAttribute('position');
    totalVerts += pos.count;
    totalIndices += m.geometry.index ? m.geometry.index.count : pos.count;
  }
  if (totalVerts === 0) {
    templateCache.set(gltf, null);
    return null;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const aColor = new Float32Array(totalVerts);
  const aSurface = new Float32Array(totalVerts).fill(ALWAYS_COLOR);
  const aPane = new Float32Array(totalVerts * 2);
  const aVatVertex = new Float32Array(totalVerts);
  const indices = totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices);

  const inkIdx = color('ink');
  const trimIdx = color('teal');
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const normalMat = new THREE.Matrix3();

  let vOff = 0;
  let iOff = 0;
  for (const m of meshes) {
    const geo = m.geometry;
    const pos = geo.getAttribute('position');
    const norm = geo.getAttribute('normal');
    const baked = geo.getAttribute('_inkcolor');
    const slot = (Array.isArray(m.material) ? m.material[0]?.name : m.material?.name) ?? '';
    const low = slot.toLowerCase();
    const isEye = slot === 'EyeWhite' || /eye|pupil|iris/.test(low) || /Eyes/.test(m.name);
    const isTrim = /bone|skull|horn|claw|beak|wing|armor|armour|metal|steel|gold|crown|weapon|staff|sword|blade/.test(low);
    normalMat.getNormalMatrix(m.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      const dst = vOff + i;
      m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld);
      positions[dst * 3] = v.x - centerX;
      positions[dst * 3 + 1] = v.y - floor;
      positions[dst * 3 + 2] = v.z - centerZ;
      if (norm) {
        n.fromBufferAttribute(norm, i).applyMatrix3(normalMat).normalize();
        normals[dst * 3] = n.x;
        normals[dst * 3 + 1] = n.y;
        normals[dst * 3 + 2] = n.z;
      } else {
        normals[dst * 3 + 1] = 1;
      }
      aColor[dst] = baked ? baked.getX(i) : isTrim ? trimIdx : inkIdx;
      if (isEye) aPane[dst * 2 + 1] = 1;
      aVatVertex[dst] = dst;
    }
    const idx = geo.index;
    if (idx) {
      for (let i = 0; i < idx.count; i++) indices[iOff + i] = idx.getX(i) + vOff;
      iOff += idx.count;
    } else {
      for (let i = 0; i < pos.count; i++) indices[iOff + i] = vOff + i;
      iOff += pos.count;
    }
    vOff += pos.count;
  }

  // Bake animation frames into RGBA FloatType DataTexture.
  const texWidth = Math.min(MAX_TEX_WIDTH, totalVerts);
  const rowsPerFrame = Math.ceil(totalVerts / texWidth);
  const totalFrames = VAT_CLIPS * VAT_FRAMES_PER_CLIP;
  const texHeight = rowsPerFrame * totalFrames;
  const texData = new Float32Array(texWidth * texHeight * 4);

  for (let c = 0; c < VAT_CLIPS; c++) {
    const clip = chosen[c];
    mixer.stopAllAction();
    const action = clip ? mixer.clipAction(clip) : undefined;
    action?.play();
    const duration = clip?.duration || 1;
    for (let f = 0; f < VAT_FRAMES_PER_CLIP; f++) {
      if (action) {
        action.time = (f / VAT_FRAMES_PER_CLIP) * duration;
        mixer.update(0);
      }
      model.updateMatrixWorld(true);
      const frameIndex = c * VAT_FRAMES_PER_CLIP + f;
      const frameBaseRow = frameIndex * rowsPerFrame;
      let cursor = 0;
      for (const m of meshes) {
        const count = m.geometry.getAttribute('position').count;
        for (let i = 0; i < count; i++) {
          m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld);
          const row = frameBaseRow + Math.floor(cursor / texWidth);
          const col = cursor % texWidth;
          const p = (row * texWidth + col) * 4;
          texData[p] = v.x - centerX;
          texData[p + 1] = v.y - floor;
          texData[p + 2] = v.z - centerZ;
          texData[p + 3] = 1;
          cursor++;
        }
      }
    }
  }

  // Dispose temporary cloned skeletons.
  model.traverse((obj) => {
    if (obj instanceof THREE.SkinnedMesh) obj.skeleton.dispose();
  });

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('aColor', new THREE.BufferAttribute(aColor, 1));
  geometry.setAttribute('aSurface', new THREE.BufferAttribute(aSurface, 1));
  geometry.setAttribute('aPane', new THREE.BufferAttribute(aPane, 2));
  geometry.setAttribute('aVatVertex', new THREE.BufferAttribute(aVatVertex, 1));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();

  const texture = new THREE.DataTexture(texData, texWidth, texHeight, THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;

  const material = makeVatAnimalMaterial(texture, texWidth, rowsPerFrame);
  const template: VatTemplate = {
    geometry,
    texture,
    material,
    texWidth,
    rowsPerFrame,
    restHeight,
    clipDurations: [idle?.duration || 1, walk?.duration || 1, run?.duration || 1],
  };
  templateCache.set(gltf, template);
  return template;
}

const _mat = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

/** Single GPU-instanced draw batch for all VAT monsters sharing one template. */
export class VatCrowdBatch {
  private mesh: THREE.InstancedMesh;
  private animAttr: THREE.InstancedBufferAttribute;
  private animData: Float32Array;
  private capacity: number;
  private used = 0;

  constructor(
    private readonly parent: THREE.Object3D,
    readonly template: VatTemplate,
    capacity = INITIAL_CAPACITY,
  ) {
    this.capacity = capacity;
    this.animData = new Float32Array(capacity * 4);
    this.animAttr = new THREE.InstancedBufferAttribute(this.animData, 4);
    this.animAttr.setUsage(THREE.DynamicDrawUsage);
    this.mesh = this.createMesh(capacity);
    this.parent.add(this.mesh);
  }

  private createMesh(cap: number): THREE.InstancedMesh {
    const geo = this.template.geometry.clone();
    geo.setAttribute('aVatAnim', this.animAttr);
    const mesh = new THREE.InstancedMesh(geo, this.template.material, cap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.layers.set(NO_SHADOW_LAYER);
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.visible = false;
    return mesh;
  }

  private grow(): void {
    const nextCap = this.capacity * 2;
    const oldMatrices = this.mesh.instanceMatrix.array as Float32Array;
    const nextAnim = new Float32Array(nextCap * 4);
    nextAnim.set(this.animData);
    this.animData = nextAnim;
    this.animAttr = new THREE.InstancedBufferAttribute(this.animData, 4);
    this.animAttr.setUsage(THREE.DynamicDrawUsage);
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
    this.capacity = nextCap;
    this.mesh = this.createMesh(nextCap);
    (this.mesh.instanceMatrix.array as Float32Array).set(oldMatrices);
    this.parent.add(this.mesh);
  }

  begin(): void {
    this.used = 0;
  }

  /** Append one monster instance. `clipIndex`: 0 = Idle, 1 = Walk, 2 = Run; `phase`: 0..1. */
  add(
    x: number,
    y: number,
    z: number,
    yaw: number,
    height: number,
    clipIndex: 0 | 1 | 2,
    phase: number,
    flash = 0,
    dying = -1,
  ): void {
    if (this.used >= this.capacity) this.grow();
    const s = height / this.template.restHeight;
    _pos.set(x, y, z);
    _quat.setFromAxisAngle(_up, yaw);
    if (dying >= 0) {
      const d = Math.min(1, dying);
      _scale.set(s * (1 + 0.8 * d), s * Math.max(0.05, 1 - 0.95 * d), s * (1 + 0.8 * d));
    } else {
      _scale.set(s, s, s);
    }
    _mat.compose(_pos, _quat, _scale);
    const idx = this.used++;
    this.mesh.setMatrixAt(idx, _mat);
    const wrapped = ((phase % 1) + 1) % 1;
    const f = wrapped * VAT_FRAMES_PER_CLIP;
    const f0 = Math.floor(f) % VAT_FRAMES_PER_CLIP;
    const f1 = (f0 + 1) % VAT_FRAMES_PER_CLIP;
    const base = clipIndex * VAT_FRAMES_PER_CLIP;
    const o = idx * 4;
    this.animData[o] = base + f0;
    this.animData[o + 1] = base + f1;
    this.animData[o + 2] = f - Math.floor(f);
    this.animData[o + 3] = flash;
  }

  end(): void {
    this.mesh.count = this.used;
    this.mesh.visible = this.used > 0;
    if (this.used > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.animAttr.needsUpdate = true;
    }
  }

  get count(): number {
    return this.used;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }
}
