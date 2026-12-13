import { Vector3 } from 'three';
import { TUNING } from '@/content/tuning';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { PLAYER_MODEL_ROSTER, NPC_MODEL_ROSTER, pairedInk, inkPlayerModel, humanPlayerModel } from '@/content/player-model-roster';
import { ROLE_ATTACKS } from '@/content/role-combat';
import { characterModelPath, defaultLook } from '@/content/characters';
import { RESIDENT_MODELS, residentModelForCharacter, residentMotions } from '@/systems/figures/resident-models';
import { animalModelUrl } from '@/systems/combat/ink-animal';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { loadProfile, saveProfile } from '@/world/profile';
import { MemoryKeyValue } from '@/world/store';
import clips from '@/content/ink-clips';

it('keeps every former player in the NPC pool and excludes both heroes from resident generation', () => {
  for (const model of [...NPC_MODEL_ROSTER.human, ...NPC_MODEL_ROSTER.ink]) {
    expect(RESIDENT_MODELS).toContain(model.key);
    expect(inkPlayerModel(model.key)).toBeUndefined();
    if ('look' in model) expect(humanPlayerModel(model.look)).toBeUndefined();
  }
  expect(PLAYER_MODEL_ROSTER.human.map(h => h.look)).toEqual(['yanzhou', 'zhutang']);
  for (const hero of PLAYER_MODEL_ROSTER.human) expect(RESIDENT_MODELS).not.toContain(hero.key);
});

it.each(PLAYER_MODEL_ROSTER.human)('$name loads both native rigs, their clips and the paired profile', async hero => {
  const kv = new MemoryKeyValue();
  const look = { ...defaultLook(hero.look), coat: 3 };
  saveProfile(kv, { name: hero.name, look, inkModel: 'mage' });
  expect(loadProfile(kv)).toEqual({ name: hero.name, look, inkModel: hero.ink });
  expect(pairedInk(hero.look)).toBe(hero.ink);
  expect(residentModelForCharacter(hero.look)).toBe(hero.key);
  const url = animalModelUrl(hero.ink).replace(/^\.?\//, '');
  for (const [key, path] of [[hero.key, characterModelPath(hero.look)!], [hero.ink, url]] as const) {
    const data = await readFile(new URL('../public/' + path, import.meta.url));
    const gltf = await sharedGltfLoader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
    const names = gltf.animations.map(a => a.name);
    expect(names).toContain(ROLE_ATTACKS[key].clip);
    const menu = key === hero.key ? Object.values(residentMotions(hero.key)).map(m => m!.clip) : Object.keys(clips[hero.ink]);
    expect(menu.sort()).toEqual(names.sort());
    if (key === hero.ink) {
      for (const clip of gltf.animations) expect(clips[hero.ink][clip.name]).toBeCloseTo(clip.duration);
    }
  }
});

it.each(PLAYER_MODEL_ROSTER.human)('$name holds a planted foot in world space at walking speed', async hero => {
  const data = await readFile(new URL('../public/' + characterModelPath(hero.look), import.meta.url));
  const gltf = await sharedGltfLoader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
  const actor = new ResidentFigure(gltf, 0, residentMotions(hero.key));
  actor.applyPlayerLook(defaultLook(hero.look));
  const foot = actor.model.getObjectByName('Foot_L')!;
  const cycle = TUNING.player.walkCycleMetres[hero.look];
  const planted: number[] = [];
  for (let i = 0; i <= 140; i++) {
    const t = i * cycle / (100 * TUNING.player.walkSpeed);
    actor.root.position.z = t * TUNING.player.walkSpeed;
    actor.poseAt(['Walk'], t, {
      x: 0, y: 0, z: actor.root.position.z, yaw: Math.PI, pitch: 0, walk: 0, stride: 1,
      air: false, glide: false, hurt: 0, dying: -1, t,
    });
    if (i >= 110) planted.push(foot.getWorldPosition(new Vector3()).z);
  }
  actor.dispose();
  expect(Math.max(...planted) - Math.min(...planted)).toBeLessThan(0.01);
});

it.each(PLAYER_MODEL_ROSTER.human)('$name keeps jump height in physics through repeated takeoffs', async hero => {
  const data = await readFile(new URL('../public/' + characterModelPath(hero.look), import.meta.url));
  const gltf = await sharedGltfLoader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
  const actor = new ResidentFigure(gltf, 0, residentMotions(hero.key));
  actor.applyPlayerLook(defaultLook(hero.look));
  const height = (name: string) => actor.model.getObjectByName(name)!.getWorldPosition(new Vector3()).y - actor.root.position.y;
  const head = height('Head');
  const foot = height('Foot_L');
  try {
    for (let i = 0; i <= 120; i++) {
      const air = i % 40 !== 0;
      actor.root.position.y = air ? 2.3 : 0;
      actor.poseAt([air ? 'Jump_Loop' : 'Idle'], i / 60);
      expect(Math.abs(height('Head') - head)).toBeLessThan(0.06);
      if (i % 40 === 30) expect(height('Foot_L') - foot).toBeGreaterThan(0.08);
    }
  } finally { actor.dispose(); }
});

it.each(PLAYER_MODEL_ROSTER.human)('$name keeps the hands relaxed and clear of sudden kicks through a full stride', async hero => {
  const data = await readFile(new URL('../public/' + characterModelPath(hero.look), import.meta.url));
  const gltf = await sharedGltfLoader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
  const actor = new ResidentFigure(gltf, 0, residentMotions(hero.key));
  actor.applyPlayerLook(defaultLook(hero.look));
  const cycle = TUNING.player.walkCycleMetres[hero.look] / TUNING.player.walkSpeed;
  const at = (name: string) => actor.model.getObjectByName(name)!.getWorldPosition(new Vector3());
  const phases = 65;
  try {
    for (const side of ['_L', '_R']) {
      const wrists: Vector3[] = [];
      const flex: number[] = [];
      const fingers: number[] = [];
      const elbowWidth: number[] = [];
      const wristWidth: number[] = [];
      const shoulderDrop: number[] = [];
      const opposite = side === '_L' ? '_R' : '_L';
      const start = side === '_L' ? 0 : 2;
      for (let i = 0; i <= phases * 2; i++) {
        actor.poseAt(['Walk'], (start + i / phases) * cycle);
        if (i < phases) continue;
        const wrist = at('Fist' + side), elbow = at('LowerArm' + side);
        const index = at('IndexFinger1' + side).sub(at('LittleFinger1' + side));
        expect(index.normalize().z).toBeGreaterThan(0.72);
        wrists.push(wrist);
        const shoulder = at('UpperArm' + side);
        const other = at('UpperArm' + opposite);
        elbowWidth.push(Math.abs(elbow.x - shoulder.x));
        wristWidth.push(Math.abs(wrist.x - shoulder.x));
        shoulderDrop.push(shoulder.y - other.y);
        // At contact the forward foot and the advancing shoulder are on opposite sides.
        if (i === phases || i === phases + Math.floor(phases / 2)) {
          const stride = at('Foot' + side).z - at('Foot' + opposite).z;
          expect((shoulder.z - other.z) * Math.sign(stride)).toBeLessThan(-0.025);
          expect((wrist.z - at('Fist' + opposite).z) * Math.sign(stride)).toBeLessThan(-0.2);
        }
        flex.push(wrist.clone().sub(elbow).angleTo(elbow.sub(shoulder)));
        fingers.push(actor.model.getObjectByName('MiddleFinger2' + side)!.quaternion.z);
      }
      const span = (a: number[]) => Math.max(...a) - Math.min(...a);
      expect(span(wrists.map(w => w.z))).toBeGreaterThan(0.24);
      // Measure relative to the moving shoulder, so a weight shift cannot
      // masquerade as arm swing or make an abducted arm look relaxed.
      expect(Math.max(...elbowWidth)).toBeLessThan(0.08);
      expect(Math.max(...wristWidth)).toBeLessThan(0.125);
      expect(span(wristWidth)).toBeGreaterThan(0.022);
      expect(span(shoulderDrop)).toBeGreaterThan(0.024);
      expect(span(flex)).toBeGreaterThan(0.23);
      expect(span(fingers)).toBeGreaterThan(0.04);
      expect(wrists[0]!.distanceTo(wrists[phases]!)).toBeLessThan(0.0001);
      // Include the seam between cycles. A one-frame belt correction used
      // to deflect the wrist by almost 2 cm against the incoming trajectory.
      for (let i = 0; i < phases; i++) {
        const delta = wrists[i + 1]!.clone().add(wrists[(i + phases - 1) % phases]!)
          .addScaledVector(wrists[i]!, -2);
        expect(delta.length()).toBeLessThan(0.006);
      }
    }
  } finally {
    actor.dispose();
  }
});
