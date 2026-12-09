import { readFileSync } from 'node:fs';
import { ShaderMaterial, Vector3, Bone } from 'three';
import { expect, it } from 'vitest';
import { CHARACTER_KEYS, characterModelPath, defaultLook } from '@/content/characters';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { residentModelForCharacter } from '@/systems/figures/resident-models';
import { NativeCourierClip } from '@/systems/figures/quaternius-courier';

const characters = CHARACTER_KEYS.filter(key => characterModelPath(key) && !residentModelForCharacter(key));
const motions = ['Idle', 'Walk', 'Run', 'Jump', 'Attack', 'Hit', 'Death'];

it('covers all remaining 64 NPC outfits', () => expect(characters).toHaveLength(64));
it.each(characters)('%s plays all seven distinct motions in the character preview', async key => {
  const file = new URL('../public/' + characterModelPath(key), import.meta.url);
  const bytes = readFileSync(file);
  const source = await sharedGltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const material = new ShaderMaterial();
  const preview = new NativeCourierClip(source.scene, source.animations, material);
  const signatures = new Set<string>();
  try {
    for (const name of motions) {
      const clip = source.animations.find(c => c.name === name)!;
      expect(clip?.validate(), name).toBe(true);
      const look = defaultLook(key), at = new Vector3();
      const pose = () => {
        preview.actor.model.updateMatrixWorld(true);
        const values: number[] = [];
        preview.actor.model.traverse(node => { if (node instanceof Bone) values.push(...node.matrixWorld.elements); });
        expect(values.every(Number.isFinite)).toBe(true);
        return values.map(n => n.toFixed(5)).join(',');
      };
      preview.play(name, 0, look, at, 0);
      const start = pose();
      preview.play(name, clip.duration * 0.37, look, at, 0);
      const active = pose();
      expect(active === start, name).toBe(false);
      signatures.add(active);
    }
    expect(signatures.size).toBe(7);
  } finally {
    preview.dispose();
    material.dispose();
  }
});
