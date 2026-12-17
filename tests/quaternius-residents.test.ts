import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { kaykitDyeRole, residentDyes } from '@/systems/figures/resident-dyes';
import { PALETTE, color } from '@/content/palette';
import {
  ResidentFigure,
  type VillagerMotion,
  VILLAGER_MODELS,
  VILLAGER_ROLES,
} from '@/systems/figures/kaykit-villager';
import {
  RESIDENT_MODELS,
  isKayKit,
  loadResident,
  modelForResident,
  residentInfo,
  residentMotions,
} from '@/systems/figures/resident-models';

async function readModel(key: string, folder = 'quaternius') {
  const bytes = await readFile(new URL(`../public/models/${folder}/${key}.glb`, import.meta.url));
  return sharedGltfLoader.parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    '',
  );
}
beforeAll(() => {
  vi.spyOn(sharedGltfLoader, 'loadAsync').mockImplementation(async url => {
    const [, folder, key] = /models\/(kaykit|quaternius)\/(.+)\.glb$/.exec(url)!;
    return readModel(key!, folder);
  });
});
afterAll(() => { vi.restoreAllMocks(); });

it.each(RESIDENT_MODELS)('%s binds all seven basic village actions', async key => {
  const source = await loadResident(key);
  const motions = residentMotions(key);
  const clips = new Map(source.animations.map(clip => [clip.name, clip]));
  const required = (['idle', 'walk', 'run', 'jump', 'slash'] as const).map(action => motions[action]!.clip);
  required.push(clips.has('Hit_React') ? 'Hit_React' : 'RecieveHit', 'Death');
  for (const name of required) {
    const clip = clips.get(name);
    expect(clip?.duration, name).toBeGreaterThan(0);
    expect(clip!.tracks.length, name).toBeGreaterThan(0);
    for (const track of clip!.tracks) {
      const target = THREE.PropertyBinding.parseTrackName(track.name).nodeName;
      expect(THREE.PropertyBinding.findNode(source.scene, target), track.name).toBeTruthy();
    }
  }
});
it.each([
  'rogue',
  'animated/CasualFemale',
  'rpg/Wizard',
  'cube/Character_Female_2',
  'platformer/Character',
] as const)('%s stops working to look at a visitor without accumulating head rotation', async (key) => {
  const source = await loadResident(key);
  const actor = new ResidentFigure(source, 0, residentMotions(key));
  const control = new ResidentFigure(source, 0, residentMotions(key));
  let head: THREE.Bone | undefined;
  actor.model.traverse((o) => {
    if (o instanceof THREE.Bone && /^head$/i.test(o.name)) head = o;
  });
  expect(head).toBeDefined();
  actor.update(0.1, false, 'slash');
  control.update(0.1, false, 'slash');
  for (let frame = 0; frame < 180; frame++) {
    actor.update(1 / 60, true, 'slash', { x: 2, y: 1.7, z: 2 });
    control.update(1 / 60, true, 'slash');
  }
  const controlHead = control.model.getObjectByName(head!.name)!;
  const angle = head!.quaternion.angleTo(controlHead.quaternion);
  expect(angle).toBeGreaterThan(0.1);
  expect(angle).toBeLessThan(0.7);
  expect(
    actor.mixer
      .existingAction(source.animations.find((c) => c.name === residentMotions(key).idle.clip)!)
      ?.getEffectiveWeight(),
  ).toBeCloseTo(1);
  for (let frame = 0; frame < 120; frame++) {
    actor.update(1 / 60, false, 'walk');
    control.update(1 / 60, false, 'walk');
  }
  expect(head!.quaternion.angleTo(controlHead.quaternion)).toBeLessThan(0.001);
  actor.dispose();
  control.dispose();
});

it('gives every resident a reachable model while keeping the occupation of its existing home', () => {
  const seen = new Set<string>();
  for (let seed = 0; seed < 500; seed++) {
    const key = modelForResident(seed);
    seen.add(key);
    expect(residentInfo(key).profession).toBe(VILLAGER_ROLES[VILLAGER_MODELS[seed % 5]!].profession);
  }
  expect(seen).toEqual(new Set(RESIDENT_MODELS));
  expect(RESIDENT_MODELS.filter((k) => k.startsWith('animated/'))).toHaveLength(52);
  expect(RESIDENT_MODELS.filter((k) => k.startsWith('rpg/'))).toHaveLength(6);
});

it.each(RESIDENT_MODELS.filter((key) => !isKayKit(key)))(
  '%s has visible pigments and properly fitted, bound native actions',
  async (key) => {
    const source = await loadResident(key);
    const animations = source.animations;
    const motions = residentMotions(key);
    expect(
      Object.values(motions)
        .map((m) => m!.clip)
        .sort(),
    ).toEqual(animations.map((c) => c.name).sort());
    const actor = new ResidentFigure({ ...source, animations }, 0, motions);
    const pigments = new Set<number>();
    actor.model.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const attr = obj.geometry.getAttribute('aColor');
      for (let i = 0; i < attr.count; i++) pigments.add(attr.getX(i));
    });
    expect(pigments.size).toBeGreaterThan(1);
    for (const idx of pigments) expect(PALETTE[idx]).toBeDefined();
    for (const clip of animations) {
      for (const track of clip.tracks) {
        const target = THREE.PropertyBinding.parseTrackName(track.name).nodeName;
        if (!THREE.PropertyBinding.findNode(actor.model, target)) throw Error(`Missing ${target} in ${key}`);
      }
    }
    expect(new THREE.Box3().setFromObject(actor.root, true).min.y).toBeCloseTo(0, 2);
    for (const motion of Object.keys(motions) as VillagerMotion[]) {
      actor.previewMotion(motion, false, 0.5);
      actor.root.updateMatrixWorld(true);
      const bounds = new THREE.Box3().setFromObject(actor.root, true);
      const size = bounds.getSize(new THREE.Vector3());
      expect(size.length(), motion).toBeGreaterThan(0.45);
      expect(size.length(), motion).toBeLessThan(3.6);
      expect(size.y, motion).toBeLessThan(2.4);
    }
    actor.dispose();
  },
);

it.each([
  'cube/Character_Female_2',
  'animated/CasualFemale',
  'rpg/Wizard',
  'platformer/Character',
  'rogue',
] as const)('%s dyes only the marked faces and reproduces the same outfit after unloading', async (key) => {
  const source = await loadResident(key);
  const sample = (seed?: number) => {
    const actor = new ResidentFigure(source, 0, residentMotions(key), seed);
    const values: number[] = [],
      fixed: number[] = [],
      hair: number[] = [];
    actor.model.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const a = o.geometry.attributes;
      for (let i = 0; i < a.aColor!.count; i++) {
        const tile = a._swatch?.getX(i);
        const role = tile === undefined ? (a._inkdye?.getX(i) ?? 0) : kaykitDyeRole(o.name, tile);
        const pigment = a.aColor!.getX(i);
        values.push(pigment);
        if (!role) fixed.push(pigment - a._inkcolor!.getX(i));
        if (role === 3) hair.push(pigment);
      }
    });
    actor.dispose();
    return { values, fixed, hair };
  };
  const original = sample(),
    first = sample(0),
    second = sample(1);
  expect(first.values).not.toEqual(second.values);
  expect(first.values).not.toEqual(original.values);
  expect(new Set(first.fixed)).toEqual(new Set([0]));
  if (key === 'cube/Character_Female_2' || key === 'animated/CasualFemale' || key === 'rogue') {
    expect(new Set(first.hair)).toEqual(new Set([residentDyes(0)[3]]));
  }
  expect(sample(0).values).toEqual(first.values);
  expect(sample().values).toEqual(original.values);
});

it.each([['guard', 'sword'], ['mage', 'staff']] as const)(
  '%s equipment keeps its authored length when equipped during recovery', async (job, weapon) => {
    const { NpcFighter, NpcBattles } = await import('@/systems/combat/npc-combat');
    const { PhysicsWorld } = await import('@/engine/physics/world');
    const source = await readModel('animated/BaseCharacter');
    const actor = new ResidentFigure(source, 0, residentMotions('animated/BaseCharacter'));
    const fighter = new NpcFighter(new NpcBattles(), new PhysicsWorld(), actor.root.position, undefined, job);
    fighter.swing = 0.5;
    actor.showInfection(0.998);
    actor.combatPose(1 / 60, fighter);
    actor.showInfection(0);
    const prop = actor.model.getObjectByName('NPC_' + weapon) as THREE.Mesh;
    prop.geometry.computeBoundingBox();
    const bounds = prop.geometry.boundingBox!;
    for (let i = 0; i < 20; i++) {
      actor.combatPose(1 / 60, fighter);
      const base = prop.localToWorld(new THREE.Vector3(0, bounds.min.y, 0));
      const tip = prop.localToWorld(new THREE.Vector3(0, bounds.max.y, 0));
      expect(tip.distanceTo(base)).toBeCloseTo(bounds.max.y - bounds.min.y, 3);
    }
    fighter.dispose();
    actor.dispose();
  },
);

it('returns to routine animation after a held combat or down pose', async () => {
  const { NpcFighter, NpcBattles } = await import('@/systems/combat/npc-combat');
  const { PhysicsWorld } = await import('@/engine/physics/world');
  const source = await readModel('rogue', 'kaykit');
  const actor = new ResidentFigure(source);
  const fighter = new NpcFighter(new NpcBattles(), new PhysicsWorld(), actor.root.position);
  fighter.swing = 0.2;
  for (let i = 0; i < 90; i++) actor.combatPose(1 / 60, fighter);
  for (let i = 0; i < 30; i++) actor.update(1 / 60, false, 'idle');
  expect(
    actor.mixer.existingAction(source.animations.find((c) => c.name === 'Idle')!)?.getEffectiveWeight(),
  ).toBeCloseTo(1);
  fighter.damage(1000);
  actor.combatPose(0.2, fighter);
  for (let i = 0; i < 30; i++) actor.update(1 / 60, false, 'walk');
  expect(actor.root.rotation.z).toBe(0);
  expect(
    actor.mixer.existingAction(source.animations.find((c) => c.name === 'Walking_A')!)?.getEffectiveWeight(),
  ).toBeCloseTo(1);
  fighter.dispose();
  actor.dispose();
});

it.each(['rogue', 'animated/CasualFemale', 'rpg/Wizard'] as const)(
  '%s lifts the hoe then draws its cutting edge along sloping soil', async key => {
    const source = await loadResident(key);
    const ground = (x: number, z: number) => 2 + 0.09 * x + 0.05 * z;
    const actor = new ResidentFigure(source, 0, residentMotions(key), 3, ground);
    actor.root.position.set(10, ground(10, 8), 8);
    actor.root.rotation.y = 0.8;
    const sample = (phase: number) => {
      actor.update(1 / 60, false);
      actor.workPose('farm', phase * 2.65);
      const tool = actor.root.children[1]!;
      const shaft = tool.children[0]!;
      for (const [side, axial] of [['r', -0.51 / 1.34], ['l', -0.09 / 1.34]] as const) {
        const hand = actor.model.getObjectByProperty('name', isKayKit(key) ? 'handslot' + side : 'Fist_' + side.toUpperCase()) ??
          actor.model.getObjectByName('Fist' + side.toUpperCase());
        expect(hand).toBeDefined();
        const grip = shaft.localToWorld(new THREE.Vector3(0, axial, 0));
        expect(hand!.getWorldPosition(new THREE.Vector3()).distanceTo(grip), key + side + phase).toBeLessThan(0.09);
      }
      const edge = tool.children[1]!.localToWorld(new THREE.Vector3(0, -0.5, 0));
      return { edge, height: edge.y - ground(edge.x, edge.z) };
    };
    const high = sample(0.42), contact = sample(0.62), pulled = sample(0.84);
    expect(high.height).toBeGreaterThan(1);
    expect(contact.height).toBeGreaterThanOrEqual(0);
    expect(contact.height).toBeLessThan(0.09);
    expect(pulled.edge.distanceTo(actor.root.position)).toBeLessThan(contact.edge.distanceTo(actor.root.position));
    actor.workPose(undefined, 3);
    expect(actor.root.children[1]!.visible).toBe(false);
    actor.dispose();
  },
);

// Ink-black skin reads as a person taken by the tide. tools/dress_quaternius_residents.mjs paints it.
it.each(RESIDENT_MODELS.filter((key) => key.startsWith('animated/') && !/\/(Cow|Pug|Goblin.*|Zombie.*)$/.test(key)))(
  '%s has skin instead of a body painted like ink',
  async (key) => {
    for (const folder of ['quaternius', 'quaternius/players']) {
      const model = await readModel(key, folder);
      let ink = 0, skin = 0, total = 0;
      model.scene.traverse((part) => {
        if (!(part instanceof THREE.Mesh)) return;
        const pigment = part.geometry.getAttribute('_inkcolor');
        const dye = part.geometry.getAttribute('_inkdye');
        for (let i = 0; i < pigment.count; i++) {
          total++;
          if (pigment.getX(i) === color('ink')) ink++;
          if (pigment.getX(i) !== color('skinWarm')) continue;
          skin++;
          if (dye && !key.includes('Cowboy') && !key.includes('Viking')) expect(dye.getX(i)).toBe(5);
        }
      });
      expect(skin).toBeGreaterThan(300);
      expect(ink / total).toBeLessThan(0.2);
    }
  },
);
