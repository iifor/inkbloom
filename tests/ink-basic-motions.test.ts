import { readFileSync, readdirSync } from 'node:fs';
import { AnimationMixer, PropertyBinding } from 'three';
import { expect, it } from 'vitest';
import { WILD_MODELS } from '@/content/wild-models';
import { shortClipName } from '@/systems/figures/clip-labels';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';

const root = new URL('../public/models/', import.meta.url);
const legacy = readdirSync(new URL('quaternius/', root)).filter(file => /^ink-.*\.glb$/.test(file));
const files = [...WILD_MODELS.map(({key}) => 'wild/' + key + '.glb'), ...legacy.map(file => 'quaternius/' + file)];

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
