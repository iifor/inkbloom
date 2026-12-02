import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { expect, it, vi } from 'vitest';
import { canReuseSolePose, sampleSolePose } from '@/systems/figures/sole-pose';
import { SoleSupport } from '@/systems/figures/sole-support';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';

const load = async (path: string) => {
  const b = await readFile(new URL('../public/models/' + path + '.glb', import.meta.url));
  return new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), '');
};

/** Original selection, independently measured after fitting; later poses use native skinning. */
function referenceSoles(model: THREE.Object3D) {
  model.updateWorldMatrix(true, false);
  model.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(model, true);
  const ankle = bounds.min.y + (bounds.max.y - bounds.min.y) * 0.15;
  const samples: { mesh: THREE.Mesh; indices: number[] }[] = [];
  const point = new THREE.Vector3();
  model.traverse((mesh) => {
    if (!(mesh instanceof THREE.Mesh)) return;
    const position = mesh.geometry.getAttribute('position'),
      skin = mesh.geometry.getAttribute('skinIndex'),
      weight = mesh.geometry.getAttribute('skinWeight');
    const indices: number[] = [],
      seen = new Set<string>();
    for (let i = 0; i < position.count; i++) {
      mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
      if (point.y > ankle) continue;
      const values = [position.getX(i), position.getY(i), position.getZ(i)];
      if (skin)
        values.push(
          skin.getX(i),
          skin.getY(i),
          skin.getZ(i),
          skin.getW(i),
          weight.getX(i),
          weight.getY(i),
          weight.getZ(i),
          weight.getW(i),
        );
      const key = values.join(',');
      if (!seen.has(key)) {
        seen.add(key);
        indices.push(i);
      }
    }
    samples.push({ mesh, indices });
  });
  return (floor: number, ground: (x: number, z: number) => number) => {
    model.updateWorldMatrix(true, false);
    model.updateMatrixWorld(true);
    let lift = 0;
    for (const { mesh, indices } of samples) {
      if (!mesh.visible) continue;
      for (const i of indices) {
        mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
        const terrain = ground(point.x, point.z);
        lift = Math.max(lift, (terrain <= floor + 0.55 ? Math.max(floor, terrain) : floor) - point.y);
      }
    }
    return lift;
  };
}

it.each([
  'kaykit/rogue',
  'kaykit/knight',
  'kaykit/mage',
  'kaykit/barbarian',
  'kaykit/rogue-hooded',
  'quaternius/animated/CasualFemale',
  'quaternius/rpg/Wizard',
  'quaternius/cube/Character_Female_2',
  'quaternius/platformer/Character',
])('%s keeps exact fitted boot support across starting phases and motion changes', async (key) => {
  const source = await load(key);
  if (key.includes('/animated/'))
    source.animations = (await load('quaternius/animated/BaseCharacter')).animations;
  for (const phase of [0, 0.37, 0.91]) {
    const model = clone(source.scene),
      root = new THREE.Group();
    root.add(model);
    const mixer = new THREE.AnimationMixer(model);
    const idle = mixer.clipAction(source.animations.find((c) => c.name === 'Idle')!).play();
    mixer.update(phase);
    const pose = sampleSolePose(model),
      expected = new THREE.Box3().setFromObject(model, true);
    expect(pose.bounds.min.distanceTo(expected.min)).toBeLessThan(1e-10);
    expect(pose.bounds.max.distanceTo(expected.max)).toBeLessThan(1e-10);
    const scale = 1.65 / (expected.max.y - expected.min.y);
    const reuse = canReuseSolePose(pose, scale, (1 - scale) * model.position.y - expected.min.y * scale);
    model.scale.multiplyScalar(scale);
    model.position.y -= expected.min.y * scale;
    model.updateMatrixWorld(true);
    const support = new SoleSupport(model, reuse ? pose : undefined),
      reference = referenceSoles(model);
    const walk = mixer.clipAction(source.animations.find((c) => /^(Walk|Walking_A)$/.test(c.name))!);
    idle.crossFadeTo(walk.play(), 0.25, false);
    for (let i = 0; i < 40; i++) {
      root.position.set(8 + i * 0.05, 3, -5);
      root.rotation.y = i * 0.1;
      mixer.update(1 / 30);
      const ground = (x: number, z: number) => 3 + 0.2 * Math.sin(x + z);
      expect(support.lift(3, ground)).toBeCloseTo(reference(3, ground), 10);
    }
    mixer.stopAllAction();
    mixer.uncacheRoot(model);
  }
});

function synthetic(bindMode: THREE.SkinnedMesh['bindMode'] = THREE.AttachedBindMode) {
  const root = new THREE.Group(),
    bone = new THREE.Bone();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-0.2, 0, 0, 0.2, 0.1, 0, 0, 2, 0], 3));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(12), 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  g.morphTargetsRelative = true;
  g.morphAttributes.position = [new THREE.Float32BufferAttribute([0, -0.1, 0, 0, 0.1, 0, 0, 0.2, 0], 3)];
  const mesh = new THREE.SkinnedMesh(g, new THREE.MeshBasicMaterial());
  root.add(mesh);
  mesh.add(bone);
  mesh.bind(new THREE.Skeleton([bone]));
  mesh.bindMode = bindMode;
  mesh.morphTargetInfluences![0] = 0.4;
  return { root, bone, mesh };
}

it('skins each vertex only once for bounds and boot selection in an unchanged pose', () => {
  const { root, mesh } = synthetic(),
    spy = vi.spyOn(mesh, 'getVertexPosition');
  const pose = sampleSolePose(root);
  expect(pose.rescalable).toBe(true);
  new SoleSupport(root, pose);
  expect(spy).toHaveBeenCalledTimes(mesh.geometry.getAttribute('position').count);
});

it('reuses rounded weights away from the ankle, but remeasures uncertain boundary vertices', () => {
  const { root, mesh } = synthetic();
  mesh.morphTargetInfluences![0] = 0;
  mesh.geometry.getAttribute('skinWeight').setX(1, 1 - 2 ** -24);
  const clear = sampleSolePose(root);
  expect(clear.rescalable).toBe(true);
  expect(canReuseSolePose(clear, 0.7, 2)).toBe(true);
  mesh.geometry.getAttribute('position').setY(1, 0.3);
  const boundary = sampleSolePose(root);
  expect(boundary.rescalable).toBe(true);
  expect(canReuseSolePose(boundary, 0.7, 2)).toBe(false);
  root.scale.multiplyScalar(0.7);
  root.position.y = 2;
  const support = new SoleSupport(root),
    reference = referenceSoles(root);
  expect(support.lift(3, () => 3)).toBeCloseTo(
    reference(3, () => 3),
    10,
  );
});

it.each(['detached', 'external', 'weights'] as const)(
  'remeasures fitted %s rigs instead of reusing invalid heights',
  (kind) => {
    const { root, mesh, bone } = synthetic(
      kind === 'detached' ? THREE.DetachedBindMode : THREE.AttachedBindMode,
    );
    if (kind === 'external') {
      root.remove(mesh);
      const outside = new THREE.Group();
      outside.add(root, bone);
      root.add(mesh);
      outside.updateMatrixWorld(true);
    }
    if (kind === 'weights') mesh.geometry.getAttribute('skinWeight').setX(1, 0.8);
    const pose = sampleSolePose(root);
    expect(pose.rescalable).toBe(false);
    root.scale.multiplyScalar(0.7);
    root.position.y += 2;
    const support = new SoleSupport(root, pose.rescalable ? pose : undefined),
      reference = referenceSoles(root);
    for (let i = 0; i < 10; i++) {
      bone.position.y = i * 0.02;
      mesh.morphTargetInfluences![0] = i / 10;
      const ground = (x: number) => 2 + 0.1 * Math.sin(x);
      expect(support.lift(2, ground)).toBeCloseTo(reference(2, ground), 10);
    }
  },
);

it('includes non-mesh geometry in the original height threshold', () => {
  const { root } = synthetic();
  root.add(new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 5, 0)])));
  const pose = sampleSolePose(root);
  expect(pose.rescalable).toBe(false);
  expect(pose.bounds.max.y).toBe(5);
  const support = new SoleSupport(root, pose),
    reference = referenceSoles(root);
  expect(support.lift(1, () => 1)).toBeCloseTo(
    reference(1, () => 1),
    10,
  );
});

it.each([THREE.AttachedBindMode, THREE.DetachedBindMode])(
  'uses only the necessary full scans when a resident with %s binding is created',
  (mode) => {
    const { root, mesh } = synthetic(mode);
    mesh.geometry.setAttribute('_inkcolor', new THREE.Float32BufferAttribute([1, 1, 1], 1));
    const spy = vi.spyOn(THREE.SkinnedMesh.prototype, 'getVertexPosition');
    const actor = new ResidentFigure(
      { scene: root, animations: [new THREE.AnimationClip('Idle', 1, [])] },
      0.37,
    );
    try {
      expect(spy).toHaveBeenCalledTimes(mode === THREE.AttachedBindMode ? 3 : 6);
      actor.root.updateMatrixWorld(true);
      const floor = new THREE.Box3().setFromObject(actor.root, true).min.y;
      actor.update(1 / 60, true);
      actor.root.updateMatrixWorld(true);
      expect(Number.isFinite(floor)).toBe(true);
      expect(new THREE.Box3().setFromObject(actor.root, true).min.y).toBeGreaterThanOrEqual(-1e-8);
    } finally {
      spy.mockRestore();
      actor.dispose();
    }
  },
);
