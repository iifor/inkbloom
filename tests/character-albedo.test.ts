import { readFile } from 'node:fs/promises';
import { BufferGeometry, Float32BufferAttribute, Mesh, MeshStandardMaterial, type Object3D, ShaderMaterial } from 'three';
import { expect, it, vi } from 'vitest';
import { cloneCharacterGeometry, updateCharacterTint } from '@/engine/render/character-paint';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { makeInkMaterial } from '@/engine/render/ink-material';
import { InkAnimal } from '@/systems/combat/ink-animal';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { residentMotions } from '@/systems/figures/resident-models';
import { CourierActor } from '@/systems/figures/quaternius-courier';
import { defaultLook } from '@/content/characters';
import { humanGarmentSlots, PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { color } from '@/content/palette';

async function model(name: string) {
  return loadAsset(`quaternius/rpg/${name}`);
}

async function loadAsset(path: string) {
  const bytes = await readFile(new URL(`../public/models/${path}.glb`, import.meta.url));
  return sharedGltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '');
}

function meshes(root: Object3D) {
  const result: Mesh[] = [];
  root.traverse(part => { if (part instanceof Mesh) result.push(part); });
  return result;
}

it('indexes shared atlas seams once and keeps each clone’s garment dye independent', () => {
  const source = new BufferGeometry();
  source.setAttribute('position', new Float32BufferAttribute(new Float32Array(9), 3));
  source.setAttribute('uv', new Float32BufferAttribute([0, 0, 0, 0, 1, 1], 2));
  source.setAttribute('_inkcolor', new Float32BufferAttribute(Array(3).fill(color('cream')), 1));
  const first = cloneCharacterGeometry(source);
  const next = cloneCharacterGeometry(source);
  const wear = (g: BufferGeometry, pigment: number) => {
    g.setAttribute('aColor', new Float32BufferAttribute([pigment, color('cream'), color('cream')], 1));
    updateCharacterTint(g);
    return g.getAttribute('aCharacterTint');
  };
  const red = wear(first, color('red'));
  const snapshot = Array.from(red.array);
  const scan = vi.spyOn(next.getAttribute('position'), 'getX');
  const blue = wear(next, color('blue'));
  expect(scan).not.toHaveBeenCalled();
  expect(blue.getX(0)).toBe(blue.getX(1));
  expect(blue.getX(2)).toBe(1);
  expect(Array.from(blue.array)).not.toEqual(snapshot);
  expect(Array.from(red.array)).toEqual(snapshot);
  expect(source.hasAttribute('aCharacterTint')).toBe(false);
  for (const g of [first, next, source]) g.dispose();
});

it.each(PLAYER_MODEL_ROSTER.human)('applies each offered garment on $name and restores the original equipment', async role => {
  const path = role.key;
  const source = await loadAsset(path);
  const actor = new ResidentFigure(source, 0, residentMotions(role.key));
  const look = defaultLook(role.look);
  const dye = color('pink');
  const parts = meshes(actor.model);
  const changed = (part: Mesh) => {
    const g = part.geometry, pigment = g.getAttribute('aColor'), original = g.getAttribute('_inkcolor');
    let count = 0;
    for (let i = 0; i < pigment.count; i++) if (pigment.getX(i) !== original.getX(i)) count++;
    return count;
  };
  try {
    for (const slot of ['coat', 'pants', 'boots'] as const) {
      actor.applyPlayerLook({ ...look, [slot]: dye });
      expect(parts.some(part => changed(part) > 0)).toBe(humanGarmentSlots(role.look).includes(slot));
      for (const fixed of parts.filter(p => /Staff|Bow|Sword|Axe|Shield|Helmet|Pouch|ArmGuard|ShoulderPads|Head/.test(p.name))) {
        expect(changed(fixed), fixed.name).toBe(0);
      }
      actor.applyPlayerLook(look);
      expect(parts.every(part => changed(part) === 0)).toBe(true);
      for (const part of parts) {
        const tint = part.geometry.getAttribute('aCharacterTint');
        if (tint) expect(Array.from(tint.array).every(value => value === 1)).toBe(true);
      }
    }
  } finally {
    actor.dispose();
  }
});

it.each([
  'cyber/Character', 'platformer/Character', 'rpg/Cleric', 'rpg/Monk',
  'rpg/Ranger', 'rpg/Rogue', 'rpg/Warrior', 'rpg/Wizard',
] as const)('keeps unmarked parts of %s in their authored colours when dyeing an NPC', async key => {
  const source = await loadAsset(`quaternius/${key}`);
  const actor = new ResidentFigure(source, 0, residentMotions(key), 1);
  try {
    const parts = meshes(actor.model);
    const fixed = parts.filter(part => !part.geometry.hasAttribute('_inkdye'));
    expect(fixed.length).toBeGreaterThan(0);
    for (const { geometry } of fixed) {
      expect(geometry.getAttribute('aColor')).toBe(geometry.getAttribute('_inkcolor'));
      expect(geometry.hasAttribute('aCharacterTint')).toBe(false);
    }
    expect(parts.some(({ geometry }) => {
      const base = geometry.getAttribute('_inkcolor');
      const dyed = geometry.getAttribute('aColor');
      return dyed !== base && Array.from(dyed.array).some((value, i) => value !== base.getX(i));
    })).toBe(true);
  } finally {
    actor.dispose();
  }
});

it('joins a dyed robe across split atlas vertices and keeps its gold pattern continuous', async () => {
  const source = await model('Wizard');
  const actor = new ResidentFigure(source, 0, residentMotions('rpg/Wizard'), 1);
  try {
    let transitions = 0;
    for (const { geometry } of meshes(actor.model)) {
      const tint = geometry.getAttribute('aCharacterTint');
      if (!tint) continue;
      const pos = geometry.getAttribute('position'), uv = geometry.getAttribute('uv');
      const orig = geometry.getAttribute('_inkcolor'), dyed = geometry.getAttribute('aColor');
      const first = new Map<string, number>();
      for (let i = 0; i < pos.count; i++) {
        const key = [pos.getX(i), pos.getY(i), pos.getZ(i), uv.getX(i), uv.getY(i)].join(',');
        const j = first.get(key);
        if (j === undefined) first.set(key, i);
        else if (orig.getX(j) !== orig.getX(i) || dyed.getX(j) !== dyed.getX(i)) {
          transitions++;
          expect([tint.getX(i), tint.getY(i), tint.getZ(i)]).toEqual([tint.getX(j), tint.getY(j), tint.getZ(j)]);
        }
      }
    }
    expect(transitions).toBeGreaterThan(0);
  } finally {
    actor.dispose();
  }
});

it.each(['Warrior', 'Wizard', 'Cleric', 'Rogue', 'Ranger', 'Monk'] as const)(
  'keeps the authored texture and UVs on every %s mesh in the player renderer',
  async name => {
    const source = await model(name);
    const actor = new ResidentFigure(source, 0, residentMotions(`rpg/${name}`));
    const parts = meshes(actor.root);
    expect(parts.length).toBeGreaterThan(0);
    for (const part of parts) {
      const original = source.scene.getObjectByName(part.name) as Mesh;
      const map = (original.material as MeshStandardMaterial).map;
      expect(map).toBeTruthy();
      expect(part.geometry.getAttribute('uv').count).toBe(part.geometry.getAttribute('position').count);
      expect((part.material as ShaderMaterial).uniforms.uCharacterAlbedo!.value).toBe(map);
    }
    actor.dispose();
  },
);

it.each(PLAYER_MODEL_ROSTER.ink)('restores the original texture on $name after a whole-body hit flash', async role => {
  const base = makeInkMaterial();
  const path = 'inkbloom/' + role.file;
  const actor = new InkAnimal(role.key, await loadAsset(path), base);
  const parts = meshes(actor.root);
  const textured = parts.map(part => part.material);
  const pose = { x: 0, y: 0, z: 0, t: 0, yaw: 0, walk: 0, stride: 0, attack: -1, hurt: 0, air: false, dying: -1, colors: [1] };
  actor.pose({ ...pose, flash: true }, 1.65);
  expect(parts.every(part => part.material === base)).toBe(true);
  actor.pose(pose, 1.65);
  parts.forEach((part, i) => {
    expect(part.material).toBe(textured[i]);
    expect((part.material as ShaderMaterial).uniforms.uCharacterAlbedo!.value).toBeTruthy();
  });
  actor.dispose();
  base.dispose();
});

it.each(['kaykit/player-mage', 'quaternius/players/rpg/Ranger', 'kenney/players/character-alien'])(
  'preserves the source atlas when switching looks on %s',
  async path => {
    const source = await loadAsset(path);
    const base = makeInkMaterial();
    const actor = new CourierActor(source.scene, base, source.animations);
    try {
      const look = defaultLook('courier');
      actor.applyLook(look);
      const parts = meshes(actor.model);
      const tints = () => parts.map(({ geometry }) => {
        const tint = geometry.getAttribute('aCharacterTint');
        return tint ? Array.from(tint.array) : Array(geometry.getAttribute('position').count * 3).fill(1);
      });
      const initial = tints();
      for (const part of parts) {
        expect((part.material as ShaderMaterial).uniforms.uCharacterAlbedo?.value).toBeTruthy();
      }
      actor.applyLook({ ...look, accent: 5, coat: 5, pants: 5, boots: 5 });
      expect(tints()).not.toEqual(initial);
      actor.applyLook(look);
      expect(tints()).toEqual(initial);
    } finally {
      actor.dispose();
      base.dispose();
    }
  },
);
