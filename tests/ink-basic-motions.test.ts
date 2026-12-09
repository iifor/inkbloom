import { readFileSync, readdirSync } from 'node:fs';
import { AnimationMixer, MeshBasicMaterial, PropertyBinding } from 'three';
import { expect, it } from 'vitest';
import { WILD_MODELS } from '@/content/wild-models';
import { labelForClip, shortClipName } from '@/systems/figures/clip-labels';
import { InkAnimal } from '@/systems/combat/ink-animal';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';

const root = new URL('../public/models/', import.meta.url);
const legacy = readdirSync(new URL('quaternius/', root)).filter(file => /^ink-.*\.glb$/.test(file));
const files = [...WILD_MODELS.map(({key}) => 'wild/' + key + '.glb'), ...legacy.map(file => 'quaternius/' + file)];

it.each(['mage', 'rogue-hooded'] as const)('%s selects running and jumping poses in the world', async key => {
  const bytes = readFileSync(new URL('kaykit/' + key + '.glb', root));
  const asset = await sharedGltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const material = new MeshBasicMaterial();
  const actor = new InkAnimal(key, asset, material);
  const pose = { x: 0, y: 0, z: 0, yaw: 0, t: 0, walk: 0, stride: 1, attack: -1,
    hurt: 0, air: false, dying: -1, colors: [], nativeOnly: true, worldActor: 1 };
  const bones = actor.root.getObjectsByProperty('isBone', true);
  const snapshot = () => bones.flatMap(bone => bone.quaternion.toArray());
  try {
    expect(labelForClip('1H_Melee_Attack_Chop')).toBe('挥斩');
    for (const [air, clipName] of [[false, 'Running_A'], [true, 'Jump_Full_Short']] as const) {
      actor.pose({ ...pose, air }, 1.65);
      actor.pose({ ...pose, air, t: 0.18 }, 1.65);
      const actual = snapshot();
      actor.pose({ ...pose, air, t: 0.18, clipName, worldActor: 2 }, 1.65);
      const reference = snapshot();
      const maxError = Math.max(...actual.map((value, i) => Math.abs(value - reference[i]!)));
      expect(maxError, clipName).toBeLessThan(1e-6);
    }
  } finally {
    actor.dispose();
    material.dispose();
  }
});

it.each(files)('%s binds and samples every basic ink motion', async file => {
  const bytes = readFileSync(new URL(file, root));
  const asset = await sharedGltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const mixer = new AnimationMixer(asset.scene);
  for (const name of ['Idle', 'Walk', 'Run', 'Jump', 'Attack', 'Hit', 'Death']) {
    const clip = asset.animations.find(c => shortClipName(c.name) === name)!;
    expect(clip?.duration, name).toBeGreaterThan(0);
    expect(clip.validate()).toBe(true);
    for (const track of clip.tracks) {
      const target = PropertyBinding.parseTrackName(track.name).nodeName;
      expect(PropertyBinding.findNode(asset.scene, target), track.name).toBeTruthy();
    }
    const action = mixer.clipAction(clip).play();
    mixer.setTime(clip.duration * 0.4);
    asset.scene.updateMatrixWorld(true);
    asset.scene.traverse(node => expect(node.matrixWorld.elements.every(Number.isFinite)).toBe(true));
    action.stop();
  }
});
