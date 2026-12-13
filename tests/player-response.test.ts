import { readFile } from 'node:fs/promises';
import { Bone, Group, Mesh, Quaternion, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import { characterModelPath, defaultLook } from '@/content/characters';
import { PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { characterWetness } from '@/engine/render/character-paint';
import { sceneKey } from '@/game/types';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { residentMotions } from '@/systems/figures/resident-models';
import { InteractionSystem } from '@/systems/interaction/interaction';
import { PlayerResponse } from '@/systems/player/player-response';
import { PoseFrames } from '@/systems/player/pose-frames';
import { headless } from './support/headless';

const dt = 1 / 60;
const damage = { amount: 16, absorbed: 0, melee: true, from: { x: 2, y: 0, z: -1 } };

function setup() {
  const { ctx, held, count } = headless();
  const interactions = new InteractionSystem(ctx);
  Object.assign(ctx, { interactions });
  const response = new PlayerResponse(ctx);
  const activate = vi.fn();
  const item = { label: () => '拾取', holdSeconds: 0.5, activate };
  interactions.add({
    ...item, scene: sceneKey(ctx.scenes.active.ref), pos: ctx.player.position.clone(), radius: 2,
    alt: item, talk: { label: () => '对话', activate },
  });
  let pressed = '';
  Object.assign(ctx.input, { pressed: (key: string) => pressed === key });
  function advance(ticks: number, busy = false) {
    for (let i = 0; i < ticks; i++) {
      interactions.update(dt);
      response.update(dt, busy);
      pressed = '';
    }
  }
  function press(key: string) {
    held.add(key);
    pressed = key;
    advance(1);
  }
  function pose(name: string) {
    const bone = new Bone();
    bone.name = name;
    response.offset(bone, bone.position, bone.quaternion);
    return { y: bone.position.y, angle: bone.quaternion.angleTo(new Quaternion()) };
  }
  return { ctx, held, count, interactions, response, activate, press, advance, pose };
}

it('reaches with the requested hand, releases on cancel and completes without snapping back', () => {
  const { held, count, interactions, activate, press, advance, pose } = setup();
  press('interact');
  advance(15);
  expect(pose('Shoulder_R').angle).toBeGreaterThan(0.7);
  expect(pose('Shoulder_L').angle).toBeLessThan(0.2);
  held.clear();
  advance(1);
  expect(interactions.holdProgress).toBe(0);
  expect(pose('Shoulder_R').angle).toBeGreaterThan(0.35);
  advance(25);
  expect(activate).not.toHaveBeenCalled();
  expect(pose('Shoulder_R').angle).toBeLessThan(0.001);
  press('secondary');
  advance(29);
  expect(pose('Shoulder_L').angle).toBeGreaterThan(1);
  expect(pose('Shoulder_R').angle).toBeLessThan(0.2);
  advance(3);
  expect(activate).toHaveBeenCalledOnce();
  expect(pose('Shoulder_L').angle).toBeGreaterThan(1);
  advance(50);
  expect(count('interaction:activated')).toBe(1);
  expect(pose('Shoulder_L').angle).toBeLessThan(0.001);
});

it('crossfades the two arms when the interaction key changes mid-reach', () => {
  const { held, advance, press, pose } = setup();
  press('interact');
  advance(18);
  held.clear();
  press('secondary');
  advance(1);
  expect(pose('Shoulder_R').angle).toBeGreaterThan(0.25);
  expect(pose('Shoulder_L').angle).toBeLessThan(0.3);
  advance(18);
  expect(pose('Shoulder_L').angle).toBeGreaterThan(0.8);
  expect(pose('IndexFinger2_L').angle).toBeGreaterThan(0.06);
  expect(pose('IndexFinger2_R').angle).toBeLessThan(0.001);
});

it('nods during conversation, cancels a hold on damage and leaves the attack pose in control', () => {
  const { ctx, response, interactions, count, press, advance, pose } = setup();
  press('talk');
  advance(8);
  expect(pose('Neck').angle).toBeGreaterThan(0.15);
  expect(response.joy).toBeGreaterThan(0.7);
  press('interact');
  advance(10);
  ctx.events.emit('player:hurt', damage);
  advance(4);
  expect(response.pain).toBeGreaterThan(0.7);
  expect(response.joy).toBe(0);
  expect(pose('EarL').angle).toBeGreaterThan(0.2);
  expect(interactions.holdProgress).toBe(0);
  advance(45);
  expect(count('interaction:activated')).toBe(1);
  expect(response.pain).toBe(0);
  ctx.events.emit('interaction:activated', { key: 'interact' });
  advance(8, true);
  expect(pose('Shoulder_R').angle).toBe(0);
  response.dispose();
  interactions.dispose();
  ctx.events.emit('player:hurt', damage);
  response.update(dt, false);
  expect(response.pain).toBe(0);
});

it('absorbs a landing in proportion to impact, keeping foot targets planted and water separate', () => {
  const { ctx, advance, pose } = setup();
  function landing(impact: number, water = false) {
    ctx.events.emit('player:land', { impact, water });
    advance(5);
    expect(pose('Foot_L')).toEqual({ y: 0, angle: 0 });
    return -pose('Body').y;
  }
  const light = landing(0.35);
  expect(light).toBeGreaterThan(0);
  expect(landing(0.9)).toBeGreaterThan(2 * light);
  advance(30);
  expect(pose('LowerLeg_R').angle).toBe(0);
  expect(landing(1, true)).toBeCloseTo(0);
});

it('interpolates blink and joint samples without feeding rendered transforms back into the rig', () => {
  const frames = new PoseFrames();
  const root = new Group(), eyes = new Bone();
  eyes.name = 'Eyes';
  root.add(eyes);
  const sample = () => frames.capture(root, undefined, root.position, '', dt);
  sample();
  eyes.scale.y = 0.04;
  eyes.rotation.x = 0.6;
  sample();
  frames.apply(0.5);
  expect(eyes.scale.y).toBeCloseTo(0.52);
  expect(eyes.rotation.x).toBeCloseTo(0.3);
  frames.restore();
  expect(eyes.scale.y).toBeCloseTo(0.04);
  expect(eyes.rotation.x).toBeCloseTo(0.6);
});

it.each(PLAYER_MODEL_ROSTER.human)('$name animates through takeoff, double jump, swimming, drying and preview changes', async hero => {
  const data = await readFile(new URL('../public/' + characterModelPath(hero.look), import.meta.url));
  const gltf = await sharedGltfLoader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
  const actor = new ResidentFigure(gltf, 0, residentMotions(hero.key));
  actor.applyPlayerLook(defaultLook(hero.look));
  try {
    let wet = 0;
    const readWet = () => {
      actor.model.traverse(node => {
        if (node instanceof Mesh && node.geometry.hasAttribute('_inkweather')) wet = characterWetness.get(node) ?? 0;
      });
      return wet;
    };
    const at = (name: string) => actor.model.getObjectByName(name)!.getWorldPosition(new Vector3());
    const head = at('Head');
    const path: Vector3[] = [];
    let t = 0, step = 0, deviation = 0;
    actor.poseAt(['Idle'], t);
    for (let i = 0; i < 76; i++) {
      const vy = i < 34 ? 7.6 - 0.39 * i : 6.84 - 0.39 * (i - 34);
      actor.poseAt(['Jump_Loop'], t += dt, undefined, vy);
      const hand = at('Fist_R');
      if (i) step = Math.max(step, hand.distanceTo(path[i - 1]!));
      deviation = Math.max(deviation, Math.abs(at('Head').y - head.y));
      path.push(hand);
    }
    const swing = path[10]!.distanceTo(path[33]!);
    expect(swing).toBeGreaterThan(0.07);
    expect(step).toBeLessThan(0.13);
    expect(deviation).toBeLessThan(0.06);
    for (let i = 0; i < 60; i++) actor.poseAt(['Swim'], t += dt);
    expect(readWet()).toBeGreaterThan(0.95);
    for (let i = 0; i < 60; i++) actor.poseAt(['Idle'], t += dt);
    expect(readWet()).toBeGreaterThan(0.6);
    expect(readWet()).toBeLessThan(0.88);
    for (let i = 0; i < 30; i++) actor.previewMotion('walk', false, dt);
    const foot = at('Foot_L');
    for (let i = 0; i < 12; i++) actor.previewMotion('walk', false, dt);
    expect(foot.distanceTo(at('Foot_L'))).toBeGreaterThan(0.05);
  } finally {
    actor.dispose();
  }
});
