import { readFile } from 'node:fs/promises';
import { DoubleSide, Mesh, MeshStandardMaterial, ShaderMaterial } from 'three';
import { expect, it } from 'vitest';
import { defaultLook } from '@/content/characters';
import { PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { characterAlbedoMaterial, cloneCharacterGeometry } from '@/engine/render/character-paint';
import { portraitScale, studioPortrait } from '@/engine/render/duo-portrait';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { makeInkMaterial } from '@/engine/render/ink-material';
import { NativeOutfit } from '@/systems/figures/native-outfit';

async function load(name: string) {
  const bytes = await readFile(new URL('../public/models/inkbloom/' + name + '.glb', import.meta.url));
  const gltf = await sharedGltfLoader.parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    '',
  );
  const mesh = gltf.scene.getObjectByName(name);
  if (!(mesh instanceof Mesh) || !(mesh.material instanceof MeshStandardMaterial)) throw Error(name);
  return mesh;
}

it.each(PLAYER_MODEL_ROSTER.human)(
  '$look shares the atlas, preserves the skin and isolates dyes',
  async (hero) => {
    const name = hero.look[0]!.toUpperCase() + hero.look.slice(1);
    const original = await load(name);
    const source = original.material as MeshStandardMaterial;
    const sample = new Mesh(cloneCharacterGeometry(original.geometry), source);
    sample.userData = original.userData;
    const portrait = studioPortrait(sample)!;
    const base = makeInkMaterial();
    try {
      expect(portrait).not.toBe(source);
      expect(portrait.map).toBe(source.map);
      const ao = sample.geometry.getAttribute('color').array.slice();
      const outfit = new NativeOutfit([sample]);
      const look = defaultLook(hero.look);
      outfit.apply({ ...look, coat: 3 });
      const tint = sample.geometry.getAttribute('aCharacterTint');
      expect(tint.array.some((v: number) => v !== 1)).toBe(true);
      outfit.apply(look);
      expect(tint.array.every((v: number) => v === 1)).toBe(true);
      expect(original.geometry.hasAttribute('aCharacterTint')).toBe(false);
      expect(sample.geometry.getAttribute('color').array.every((v: number, i: number) => v === ao[i])).toBe(
        true,
      );
      const material = characterAlbedoMaterial(original, base) as ShaderMaterial;
      expect(material.defines.DUO_PORTRAIT).toBeDefined();
      expect(material.side).toBe(DoubleSide);
      expect(material.uniforms.uPortraitFinish!.value).toBe(source.roughnessMap);
      expect(material.uniforms.uPortraitGlow!.value).toBe(source.emissiveMap);
      expect(material.uniforms.uIrisScale!.value).toBe(portraitScale(sample));
      expect(portraitScale(sample)).toBeGreaterThan(0);
      expect(base.defines.DUO_PORTRAIT).toBeUndefined();
      expect(original.material).toBe(source);
    } finally {
      base.dispose();
      portrait.dispose();
      sample.geometry.dispose();
    }
  },
);

it('leaves the paired spirit on its original finish and eyelids', async () => {
  const spirit = await load('Zhutang-Ink');
  const base = makeInkMaterial();
  try {
    expect(studioPortrait(spirit)).toBeUndefined();
    const material = characterAlbedoMaterial(spirit, base) as ShaderMaterial;
    expect(material.defines.DUO_FINISH).toBeDefined();
    expect(material.defines.DUO_PORTRAIT).toBeUndefined();
    expect(material.uniforms.uPortraitFinish).toBeUndefined();
  } finally {
    base.dispose();
  }
});
