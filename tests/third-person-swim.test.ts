import { readFileSync } from 'node:fs';
import { AnimationMixer, Object3D, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { previewStage } from '@/systems/figures/preview-stage';

it.each(['quaternius/animated/BaseCharacter', 'quaternius/rpg/Ranger', 'quaternius/rpg/Wizard'])(
  '%s keeps the boot on the lower leg through a swim stroke and flight',
  async (path) => {
    const bytes = readFileSync(new URL('../public/models/' + path + '.glb', import.meta.url));
    const { scene, animations } = await sharedGltfLoader.parseAsync(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
      '',
    );
    const bones = new Map<string, Object3D>();
    scene.traverse((node) => bones.set(node.name.toLowerCase().replace(/[_\.]/g, ''), node));
    const foot = bones.get('footl')!,
      shin = bones.get('lowerlegl')!;
    const mixer = new AnimationMixer(scene);
    const offset = () => shin.worldToLocal(foot.getWorldPosition(new Vector3()));
    mixer.clipAction(animations.find((c) => c.name === 'Idle')!).play();
    mixer.update(0);
    const rest = offset();
    for (const name of ['Swim', 'Flying', 'TreadWater', 'Hover']) {
      mixer.stopAllAction();
      const action = mixer.clipAction(animations.find((c) => c.name === name)!).play();
      for (const phase of [0, 0.17, 0.4, 0.63, 0.85]) {
        action.time = phase * action.getClip().duration;
        mixer.update(0);
        expect(offset().distanceTo(rest)).toBeLessThan(0.005);
      }
    }
  },
);

it('gives swim and flight clips clearance in every preview entry', () => {
  for (const action of ['swim', 'rmot:swim', 'hclip:Swim', 'clip:TreadWater', 'hover', 'fly', 'clip:Flying'])
    expect(previewStage(action).lift).toBeGreaterThan(0);
  expect(previewStage('walk').lift).toBe(0);
});
