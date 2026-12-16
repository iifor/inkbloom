// Static transforms are grouped by chunk and palette. Only trees within a short walk
// carry individual leaf sprays, and trees a long way off are a few dozen triangles; switching a
// tree moves its matrix between the three batches.
import * as THREE from 'three';
import { color } from '@/content/palette';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { makeInkMaterial, NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import type { WildChunk } from '@/world/wilderness/chunk';
import { setBatchOrigin } from './batch-origin';
import { appendRemoteTree, appendTree, treeMatrix, treePalette } from './tree-geometry';

const ENTER = 31,
  LEAVE = 39;
/** Beyond this (metres, give or take MARGIN) a tree is drawn in a few dozen triangles. */
const REMOTE = 120;
const MARGIN = 6;
/** Added to a palette to key specialized tree kinds' batches apart from ordinary trees. */
const KIND_LOOK = { great: 1000, bamboo: 2000, palm: 3000, willow: 4000, blossom: 5000 } as const;
const LOOK_SPAN = 1000;

// The same local height and branch position produce the same bend at all
// three distances. Bake the taper once per template, not once per tree.
function growthWeights(geometry: THREE.BufferGeometry, strength: number): void {
  const p = geometry.getAttribute('position');
  const weights = new Uint8Array(p.count);
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    const tip = Math.min(1, Math.hypot(p.getX(i), p.getZ(i)) * 0.65);
    const height = THREE.MathUtils.smoothstep(y, 0.29, 1.32);
    const fork = THREE.MathUtils.smoothstep(y, 0.29, 0.74) * tip;
    weights[i] = Math.round(255 * strength * (0.64 * height + 0.36 * fork));
  }
  geometry.setAttribute('aGrowth', new THREE.Uint8BufferAttribute(weights, 1, true));
  // Culling uses the undeformed geometry, including in the depth pass.
  geometry.boundingSphere!.radius += 0.58 * strength;
}

class TreeBatch {
  /** Near (leaf sprays), far, and remote (a few dozen triangles). */
  private readonly meshes: (THREE.InstancedMesh | undefined)[] = [];
  private readonly tier: Uint8Array;
  private readonly slots: Uint32Array;
  private readonly owners: number[][] = [[], [], []];
  private readonly bounds = new THREE.Box2();

  constructor(
    private readonly transforms: THREE.Matrix4[],
    private readonly template: (tier: number) => THREE.BufferGeometry,
    private readonly material: THREE.Material,
    private readonly root: THREE.Group,
    player: THREE.Vector3,
    private readonly originX: number,
    private readonly originZ: number,
  ) {
    // These matrices are private to the batch. Localize once in Float64,
    // so the instance buffers and distance checks share one set of positions.
    const point = new THREE.Vector2();
    for (const m of transforms) {
      m.elements[12] -= originX;
      m.elements[14] -= originZ;
      this.bounds.expandByPoint(point.set(m.elements[12], m.elements[14]));
    }
    this.slots = new Uint32Array(transforms.length);
    this.tier = new Uint8Array(transforms.length).fill(255);
    this.update(player);
  }

  /** Most chunks never approach the player. Allocate a tier on first use. */
  private create(tier: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(this.template(tier), this.material, this.transforms.length);
    mesh.name = ['tree-sprays', 'distant-trees', 'remote-trees'][tier]!;
    setBatchOrigin(mesh, this.originX, this.originZ);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    if (tier === 2) mesh.layers.set(NO_SHADOW_LAYER);
    this.root.add(mesh);
    return mesh;
  }

  // Compact the active prefix by moving only the last resident. Keep
  // pending GPU writes across updates while a batch is off camera.
  private write(mesh: THREE.InstancedMesh, slot: number, id: number): void {
    this.slots[id] = slot;
    mesh.setMatrixAt(slot, this.transforms[id]!);
    const buffer = mesh.instanceMatrix;
    const range = buffer.updateRanges[0];
    const offset = slot * 16;
    if (!range) buffer.addUpdateRange(offset, 16);
    else {
      const end = Math.max(range.start + range.count, offset + 16);
      range.start = Math.min(range.start, offset);
      range.count = end - range.start;
    }
  }

  update(p: THREE.Vector3): void {
    const b = this.bounds,
      x = p.x - this.originX,
      z = p.z - this.originZ;
    const nearest = Math.max(b.min.x - x, x - b.max.x, 0) ** 2 + Math.max(b.min.y - z, z - b.max.y, 0) ** 2;
    const all = this.transforms.length;
    if (this.meshes[2]?.count === all && nearest >= (REMOTE - MARGIN) ** 2) return;
    const farthest =
      Math.max(Math.abs(x - b.min.x), Math.abs(x - b.max.x)) ** 2 +
      Math.max(Math.abs(z - b.min.y), Math.abs(z - b.max.y)) ** 2;
    if (this.meshes[1]?.count === all && nearest > ENTER ** 2 && farthest < (REMOTE + MARGIN) ** 2) return;
    if (this.meshes[0]?.count === all && farthest <= LEAVE ** 2) return;

    let dirty = 0;
    for (let i = 0; i < all; i++) {
      const m = this.transforms[i]!.elements;
      const d2 = (x - m[12]) ** 2 + (z - m[14]) ** 2;
      const was = this.tier[i]!;
      const near = d2 <= (was === 0 ? LEAVE : ENTER) ** 2;
      const remote = d2 >= (was === 2 ? REMOTE - MARGIN : REMOTE + MARGIN) ** 2;
      const tier = near ? 0 : remote ? 2 : 1;
      if (tier !== was) {
        if (was !== 255) {
          const old = this.meshes[was]!;
          const residents = this.owners[was]!;
          const slot = this.slots[i]!;
          const last = residents.pop()!;
          if (slot < --old.count) {
            residents[slot] = last;
            this.write(old, slot, last);
          }
        }
        const next = (this.meshes[tier] ??= this.create(tier));
        this.owners[tier]!.push(i);
        this.write(next, next.count++, i);
        this.tier[i] = tier;
        dirty |= 1 << tier;
        if (was !== 255) dirty |= 1 << was;
      }
    }
    if (!dirty) return;
    // A change from near to far never touches the remote buffer.
    for (let k = 0; k < 3; k++) {
      if (!(dirty & (1 << k))) continue;
      const mesh = this.meshes[k]!;
      mesh.visible = mesh.count > 0;
      if (!mesh.visible) continue;
      if (mesh.instanceMatrix.updateRanges.length) mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }

  dispose(): void {
    for (const mesh of this.meshes) {
      if (!mesh) continue;
      mesh.removeFromParent();
      mesh.dispose();
    }
  }
}

export class WildTrees {
  private readonly material = makeInkMaterial({ tree: true });
  private readonly batches = new Set<TreeBatch>();
  private readonly templates = new Map<number, (tier: number) => THREE.BufferGeometry>();
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private lastX = Infinity;
  private lastZ = Infinity;

  constructor(private readonly root: THREE.Group) {}

  add(chunk: Pick<WildChunk, 'trees' | 'x0' | 'z0'>, player: THREE.Vector3): () => void {
    // batched by look: a palette, and whether a great tree
    const byLook = new Map<number, THREE.Matrix4[]>();
    for (const tree of chunk.trees) {
      const palette = treePalette(tree);
      const look = palette + (tree.kind ? KIND_LOOK[tree.kind] : 0);
      let group = byLook.get(look);
      if (!group) byLook.set(look, (group = []));
      group.push(treeMatrix(tree, palette));
    }
    const batches: TreeBatch[] = [];
    for (const [look, transforms] of byLook) {
      let templates = this.templates.get(look);
      if (!templates) {
        const kind = (['great', 'bamboo', 'palm', 'willow', 'blossom'] as const).find(
          (k) => KIND_LOOK[k] === look - (look % LOOK_SPAN),
        );
        // A palette first seen across the valley needs only its silhouette.
        // Share one lazy template factory across chunks and detail changes.
        const cache: THREE.BufferGeometry[] = [];
        templates = (tier) => {
          const cached = cache[tier];
          if (cached) return cached;
          const g = new GeometryBuilder();
          if (tier === 2) appendRemoteTree(g, look % LOOK_SPAN, new THREE.Matrix4(), kind);
          else appendTree(g, look % LOOK_SPAN, new THREE.Matrix4(), tier === 1, kind);
          const geometry = g.build();
          const upright = kind === 'bamboo' || look % LOOK_SPAN === color('cedar');
          growthWeights(geometry, kind === 'great' ? 0 : upright ? 0.35 : 1);
          this.geometries.add(geometry);
          cache[tier] = geometry;
          return geometry;
        };
        this.templates.set(look, templates);
      }
      const batch = new TreeBatch(
        transforms,
        templates,
        this.material,
        this.root,
        player,
        chunk.x0,
        chunk.z0,
      );
      batches.push(batch);
      this.batches.add(batch);
    }
    return () => {
      for (const batch of batches) {
        this.batches.delete(batch);
        batch.dispose();
      }
    };
  }

  update(player: THREE.Vector3): void {
    if ((player.x - this.lastX) ** 2 + (player.z - this.lastZ) ** 2 < 4) return;
    this.lastX = player.x;
    this.lastZ = player.z;
    for (const batch of this.batches) batch.update(player);
  }

  dispose(): void {
    for (const batch of this.batches) batch.dispose();
    this.batches.clear();
    for (const g of this.geometries) g.dispose();
    this.geometries.clear();
    this.templates.clear();
    this.material.dispose();
  }
}
