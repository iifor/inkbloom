import { readFile } from 'node:fs/promises';
import { Bone, Group, MeshBasicMaterial, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { characterModelPath, defaultLook } from '@/content/characters';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { residentMotions } from '@/systems/figures/resident-models';
import { InkAnimal, animalModelUrl } from '@/systems/combat/ink-animal';
import { PoseFrames } from '@/systems/player/pose-frames';

it.each(PLAYER_MODEL_ROSTER.human)('$name keeps limbs continuous through interrupted fades', async hero => {
  const data = await readFile(new URL('../public/' + characterModelPath(hero.look), import.meta.url));
  const gltf = await sharedGltfLoader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
  const actor = new ResidentFigure(gltf, 0, residentMotions(hero.key));
  actor.applyPlayerLook(defaultLook(hero.look));
  const point = (name: string) => actor.model.getObjectByName(name)!.getWorldPosition(new Vector3());
  let t = 0;
  try {
    for (const [a, b, limit] of [
      ['Idle', 'Walk', 0.05], ['Walk', 'Run', 0.11], ['Jump_Loop', 'Walk', 0.06],
      ['Swim', 'TreadWater', 0.1], ['Flying', 'Hover', 0.05],
    ] as const) {
      let foot = point('Foot_L'), hand = point('Fist_L');
      for (let i = 0; i < 75; i++) {
        const name = (i >= 30 && i < 34) || (i >= 40 && i < 44) ? b : a;
        const stride = name === 'Run' ? 1.7 : name === 'Walk' ? 1 : 0;
        actor.poseAt([name], t, stride || name === 'Idle' ? {
          x: 0, y: 0, z: 0, yaw: 0, pitch: 0, walk: 0, stride, air: false, glide: false, hurt: 0, dying: -1, t,
        } : undefined);
        const nextFoot = point('Foot_L'), nextHand = point('Fist_L');
        if ([30, 34, 40, 44].includes(i)) {
          expect(foot.distanceTo(nextFoot), name).toBeLessThan(limit);
          expect(hand.distanceTo(nextHand), name).toBeLessThan(limit);
        }
        foot = nextFoot;
        hand = nextHand;
        t += 1 / 60;
      }
      const outgoing = gltf.animations.find(clip => clip.name === b)!;
      expect(actor.mixer.existingAction(outgoing)?.isScheduled()).toBe(false);
    }
  } finally { actor.dispose(); }
});

it('interpolates between fixed ticks without modifying the next simulation pose', () => {
  const frames = new PoseFrames();
  const root = new Group(), player = new Group(), bone = new Bone();
  root.visible = false;
  player.userData.characterFigure = true;
  root.add(player);
  player.add(bone);
  const sample = (action = '') => frames.capture(root, undefined, player.position, action, 1 / 60);
  sample();
  player.position.z = 0.16;
  bone.rotation.x = 0.5;
  sample();
  for (const alpha of [0.25, 0.5, 0.75, 1]) {
    frames.apply(alpha);
    expect(player.position.z).toBeCloseTo(0.16 * alpha);
    expect(bone.rotation.x).toBeCloseTo(0.5 * alpha);
    frames.restore();
    expect(bone.rotation.x).toBeCloseTo(0.5);
    expect(player.position.z).toBeCloseTo(0.16);
  }
  bone.rotation.x = -1;
  sample('attack');
  frames.apply(1);
  expect(bone.rotation.x).toBeGreaterThan(0);
  frames.restore();
  expect(bone.rotation.x).toBeCloseTo(-1);
  player.position.z = 100;
  sample();
  frames.apply(0.5);
  expect(player.position.z).toBe(100);
  expect(bone.rotation.x).toBeCloseTo(-1);
});

it.each(PLAYER_MODEL_ROSTER.ink)('$name can reverse an ink gait transition without snapping', async hero => {
  const url = animalModelUrl(hero.key).replace(/^\.?\//, '');
  const data = await readFile(new URL('../public/' + url, import.meta.url));
  const gltf = await sharedGltfLoader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
  const material = new MeshBasicMaterial();
  const actor = new InkAnimal(hero.key, gltf, material);
  const bones = actor.root.getObjectsByProperty('isBone', true);
  const pose = { x: 0, y: 0, z: 0, yaw: 0, walk: 0, attack: -1, hurt: 0, air: false, dying: -1, colors: [], nativeOnly: true };
  try {
    expect(bones.length).toBeGreaterThan(0);
    actor.pose({ ...pose, stride: 0, t: 0 }, 1.65);
    actor.pose({ ...pose, stride: 1.7, t: 0.06 }, 1.65);
    const before = bones.map(bone => bone.quaternion.clone());
    actor.pose({ ...pose, stride: 0, t: 0.06 }, 1.65);
    bones.forEach((bone, i) => expect(bone.quaternion.angleTo(before[i]!)).toBeLessThan(0.002));
    actor.pose({ ...pose, stride: 0, t: 0.25 }, 1.65);
    expect(bones.some((bone, i) => bone.quaternion.angleTo(before[i]!) > 0.02)).toBe(true);
  } finally {
    actor.dispose();
    material.dispose();
  }
});
