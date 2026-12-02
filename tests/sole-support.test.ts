import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { expect, it } from 'vitest';
import { characterModelPath, defaultLook } from '@/content/characters';
import { makeInkMaterial } from '@/engine/render/ink-material';
import { CourierActor } from '@/systems/figures/quaternius-courier';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { residentMotions } from '@/systems/figures/resident-models';
import { PavingHeight } from '@/world/city/paving-height';

const load = async (file: string) => {
  const b = await readFile(new URL('../public/' + file, import.meta.url));
  return new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), '');
};
const floor = (root: THREE.Object3D) => {
  root.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(root, true).min.y;
};
const pose = {
  x: 8,
  y: 3,
  z: -5,
  yaw: 0.7,
  pitch: 0,
  walk: 0,
  stride: 0,
  air: false,
  glide: false,
  hurt: 0,
  dying: -1,
  t: 0,
};

it('keeps both boots above a raised street as the NPC walks across its verge', async () => {
  const surface = new PavingHeight();
  surface.add([0,0.06,-2, 2,0.12,-2, 2,0.18,2, 0,0.06,2]);
  expect(surface.height(-0.01,0,0)).toBe(0);
  expect(surface.height(1,0,0)).toBeCloseTo(0.12);
  const actor = new ResidentFigure(await load('models/kaykit/rogue.glb'), 0.4,
    residentMotions('rogue'), 17, (x,z) => surface.height(x,z,0));
  const point = new THREE.Vector3();
  let worst = Infinity;
  for (let frame = 0; frame < 90; frame++) {
    actor.root.position.x = -0.5 + frame/60;
    actor.root.rotation.y = Math.PI/2;
    actor.update(1/60,false,'walk');
    actor.root.updateMatrixWorld(true);
    actor.root.traverse(mesh => {
      if (!(mesh instanceof THREE.Mesh) || !mesh.visible) return;
      for (let i=0; i<mesh.geometry.getAttribute('position').count; i++) {
        mesh.getVertexPosition(i,point).applyMatrix4(mesh.matrixWorld);
        worst = Math.min(worst, point.y - surface.height(point.x,point.z,0));
      }
    });
  }
  actor.dispose();
  expect(worst).toBeGreaterThanOrEqual(-1e-5);
});

it('supports the uphill boot on a slope', async () => {
  const source = await load(characterModelPath('ranger')!);
  const material = makeInkMaterial({ cloth: true });
  const actor = new CourierActor(source.scene, material);
  const ground = (x: number) => 3 + (x - 8) * 0.35;
  const vertex = new THREE.Vector3();
  for (let frame = 0; frame < 64; frame++) {
    actor.pose(defaultLook('ranger'), {
      ...pose,
      ground,
      stride: 1,
      walk: (frame / 64) * Math.PI * 2,
      t: frame / 60,
    });
    actor.model.updateMatrixWorld(true);
    let clearance = Infinity;
    actor.model.traverse((mesh) => {
      if (!(mesh instanceof THREE.Mesh)) return;
      for (let i = 0; i < mesh.geometry.getAttribute('position').count; i++) {
        mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld);
        clearance = Math.min(clearance, vertex.y - ground(vertex.x));
      }
    });
    expect(clearance).toBeGreaterThanOrEqual(-1e-5);
  }
  actor.dispose();
  material.dispose();
});

it.each(['courier', 'ranger', 'casual', 'cube/Character_Female_2', 'platformer/Character'] as const)(
  '%s sits on a farm bench with boots clear of the floor and ahead of the seat', async key => {
    const source = await load(characterModelPath(key)!);
    const material = makeInkMaterial({ cloth: true });
    const actor = new CourierActor(source.scene, material);
    actor.pose(defaultLook(key), { ...pose, yaw: 0,
      rest: { sitting: 1, lying: 0, groundPitch: 0, groundRoll: 0, bench: true } });
    const aboveFloor = floor(actor.model) - (pose.y - 0.395);
    const ankles = [actor.rig.footL, actor.rig.footR].map(foot => foot.getWorldPosition(new THREE.Vector3()));
    actor.dispose();
    material.dispose();
    expect(aboveFloor).toBeLessThan(0.395);
    if (key === 'courier' || key === 'casual') expect(aboveFloor).toBeLessThan(0.1);
    expect(aboveFloor).toBeGreaterThanOrEqual(-0.005);
    for (const ankle of ankles) expect(pose.z - ankle.z).toBeGreaterThan(0.28);
  });

it.each(['courier', 'ranger', 'casual', 'cube/Character_Female_2', 'platformer/Character'] as const)(
  '%s keeps animated soles above its feet position without accumulating a vertical offset',
  async (key) => {
    const source = await load(characterModelPath(key)!);
    const material = makeInkMaterial({ cloth: true });
    const actor = new CourierActor(source.scene, material);
    for (const stride of [0, 1, 1.7, 0])
      for (let frame = 0; frame < 64; frame++) {
        actor.pose(defaultLook(key), { ...pose, stride, walk: (frame / 64) * Math.PI * 2, t: frame / 60 });
        expect(floor(actor.model)).toBeGreaterThanOrEqual(pose.y - 1e-5);
      }
    expect(floor(actor.model)).toBeCloseTo(pose.y, 4);
    actor.pose(defaultLook(key), { ...pose, air: true, t: 10 });
    const airborne = floor(actor.model);
    const fresh = new CourierActor(source.scene, material);
    fresh.pose(defaultLook(key), { ...pose, air: true, t: 10 });
    expect(airborne).toBeCloseTo(floor(fresh.model), 5);
    actor.dispose();
    fresh.dispose();
    material.dispose();
  },
);

it.each([
  'rogue',
  'animated/CasualFemale',
  'rpg/Wizard',
  'cube/Character_Female_2',
  'platformer/Character',
] as const)(
  '%s keeps native idle and walking soles above the NPC position across animation fades',
  async (key) => {
    const source = await load('models/' + (key === 'rogue' ? 'kaykit/' : 'quaternius/') + key + '.glb');
    if (key.startsWith('animated/'))
      source.animations = (await load('models/quaternius/animated/BaseCharacter.glb')).animations;
    const actor = new ResidentFigure(source, 0.37, residentMotions(key));
    actor.root.position.set(8, 3, -5);
    actor.root.rotation.y = 0.7;
    for (const motion of ['idle', 'walk', 'idle'] as const)
      for (let frame = 0; frame < 120; frame++) {
        actor.update(1 / 60, false, motion);
        expect(floor(actor.root)).toBeGreaterThanOrEqual(3 - 1e-5);
      }
    expect(floor(actor.root)).toBeLessThan(3.01);
    actor.dispose();
  },
);

it('plants the spectated courier on a flat platform while idle', async () => {
  const source = await load(characterModelPath('courier')!);
  const actor = new CourierActor(source.scene, makeInkMaterial({ cloth: true }));
  for (let frame = 0; frame < 8; frame++) {
    actor.pose(defaultLook('courier'), { ...pose, t: frame / 60, ground: () => pose.y - 1 });
    expect(floor(actor.model)).toBeCloseTo(pose.y, 3);
  }
  actor.dispose();
});
