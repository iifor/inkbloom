import * as THREE from 'three';
import { expect, it } from 'vitest';
import type { GLTF } from '@/engine/render/gltf-loader';
import { bakeVatTemplate, VAT_FRAMES_PER_CLIP, VatCrowdBatch } from '@/engine/render/vat-crowd';
import { NO_SHADOW_LAYER } from '@/engine/render/ink-material';

function mockGltf(): GLTF {
  const scene = new THREE.Group();
  const geo = new THREE.BoxGeometry(1, 2, 1);
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ name: 'Body' }));
  mesh.name = 'Body';
  scene.add(mesh);
  const track = new THREE.VectorKeyframeTrack('Body.position', [0, 0.5, 1], [0, 0, 0, 0, 1, 0, 0, 0, 0]);
  const idle = new THREE.AnimationClip('Idle', 1, [track]);
  const walk = new THREE.AnimationClip('Walk', 0.8, [track]);
  const run = new THREE.AnimationClip('Run', 0.5, [track]);
  return { scene, animations: [idle, walk, run] } as unknown as GLTF;
}

it('bakes Idle/Walk/Run frames into a cached VAT texture and batches hordes into one InstancedMesh', () => {
  const gltf = mockGltf();
  const first = bakeVatTemplate('test-imp', gltf);
  const second = bakeVatTemplate('test-imp', gltf);
  expect(first).not.toBeNull();
  expect(second).toBe(first);
  expect(first!.texture.image.height).toBe(first!.rowsPerFrame * VAT_FRAMES_PER_CLIP * 3);
  expect(first!.material.defines.VAT_ANIM).toBe('');
  expect(first!.geometry.getAttribute('aVatVertex').count).toBeGreaterThan(0);

  const root = new THREE.Group();
  const batch = new VatCrowdBatch(root, first!, 4);
  batch.begin();
  for (let i = 0; i < 10; i++) {
    batch.add(i * 2, 0, 0, i * 0.3, 1.8, (i % 3) as 0 | 1 | 2, i * 0.13, i === 0 ? 1 : 0, i === 9 ? 0.5 : -1);
  }
  batch.end();
  expect(batch.count).toBe(10);
  expect(root.children).toHaveLength(1);
  const instanced = root.children[0] as THREE.InstancedMesh;
  expect(instanced.isInstancedMesh).toBe(true);
  expect(instanced.count).toBe(10);
  expect(instanced.visible).toBe(true);
  expect(instanced.layers.isEnabled(NO_SHADOW_LAYER)).toBe(true);
  const animAttr = instanced.geometry.getAttribute('aVatAnim') as THREE.InstancedBufferAttribute;
  expect(animAttr.getW(0)).toBe(1);
  expect(animAttr.getW(1)).toBe(0);
  const dyingMat = new THREE.Matrix4();
  instanced.getMatrixAt(9, dyingMat);
  const dyingScale = new THREE.Vector3();
  dyingMat.decompose(new THREE.Vector3(), new THREE.Quaternion(), dyingScale);
  expect(dyingScale.x).toBeGreaterThan(dyingScale.y);

  batch.begin();
  batch.end();
  expect(instanced.count).toBe(0);
  expect(instanced.visible).toBe(false);

  batch.dispose();
  expect(root.children).toHaveLength(0);
  first!.geometry.dispose();
  first!.texture.dispose();
  first!.material.dispose();
});
