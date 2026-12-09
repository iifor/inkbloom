import { PerspectiveCamera, Scene, Vector3 } from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultLook } from '@/content/characters';
import { PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { TUNING } from '@/content/tuning';
import { InfectionSystem } from '@/systems/combat/infection';
import { MonsterFigures } from '@/systems/combat/monster-figure';
import { PlayerFigures } from '@/systems/figures/player-figure';
import { InkTransition, localInk } from '@/systems/figures/ink-transition';
import { RemotePlayers } from '@/systems/net/remote-players';
import { PlayerSystem } from '@/systems/player/player';
import { PlayerFollowView } from '@/systems/player/spectator';
import type { ToolBelt } from '@/systems/tools/tool';
import { INFECTED, PAINTING, SWIMMING } from '@/world/net/protocol';
import { WATER_LEVEL } from '@/world/wilderness/generator';
import { headless } from './support/headless';

vi.mock('@/shell/name-tags', () => ({ NameTags: class { place() {} remove() {} dispose() {} } }));
afterEach(() => vi.restoreAllMocks());

function pool(thirdPerson = true) {
  const h = headless();
  const heightAt = () => WATER_LEVEL - 4;
  h.physics.ground = heightAt;
  Object.assign(h.ctx, {
    wilderness: { heightAt, entrancesNear: () => [] },
    renderer: { camera: new PerspectiveCamera(), scene: new Scene() },
  });
  Object.assign(h.ctx.input, { takeLook: () => ({ yaw: 0, pitch: 0 }) });
  const player = new PlayerSystem(h.ctx, false, thirdPerson);
  Object.assign(h.ctx, { player });
  player.teleport(new Vector3(0, WATER_LEVEL - TUNING.player.swimBodyDepth, 0), 0);
  return { ...h, player };
}

it('keeps a short ink model’s first-person eye above water when treading and swimming', () => {
  const { player, ctx, held, run } = pool(false);
  ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0, kills: 0 };
  const ink = new InkTransition(true);
  ink.view = { height: 1.1, forward: 0.3 };
  localInk.set(ctx, ink);
  try {
    for (const moving of [false, true]) {
      if (moving) held.add('forward');
      run(1, dt => player.update(dt));
      expect(player.waterMode).toBe('swimming');
      expect(player.eye.y).toBeGreaterThan(WATER_LEVEL);
      expect(player.eye.y).toBeLessThan(WATER_LEVEL + 0.35);
    }
  } finally {
    localInk.delete(ctx);
    player.dispose();
  }
});

it.each([30, 60, 120])('turns without swimming backwards at %i Hz, including reversals and diagonal input', hz => {
  const { player, held, run } = pool();
  const step = (dt: number) => {
    const { x, z } = player.position;
    const yaw = player.walkYaw;
    player.update(dt);
    expect(player.waterMode).toBe('swimming');
    expect(Math.abs(player.walkYaw - yaw)).toBeLessThanOrEqual(4 * Math.PI * dt + 1e-8);
    const dx = player.position.x - x, dz = player.position.z - z;
    const along = -Math.sin(player.walkYaw) * dx - Math.cos(player.walkYaw) * dz;
    expect(along).toBeCloseTo(Math.hypot(dx, dz), 7);
    expect(player.yaw).toBe(0);
  };
  try {
    held.add('forward');
    run(0.5, step, 1 / hz);
    held.delete('forward');
    held.add('back');
    run(0.8, step, 1 / hz);
    expect(player.body.vel.z).toBeCloseTo(TUNING.player.swimSpeed);
    held.add('right');
    held.add('sprint');
    run(0.6, step, 1 / hz);
    expect(player.body.vel.x).toBeCloseTo(player.body.vel.z);
    expect(player.speed).toBeCloseTo(TUNING.player.swimSpeed * 1.25);
    held.clear();
    run(0.5, step, 1 / hz);
    expect(player.speed).toBe(0);
  } finally { player.dispose(); }
});

it('keeps the approach direction when dropping into water with the camera looking back', () => {
  const { player, held, run } = pool();
  try {
    player.teleport(new Vector3(0, WATER_LEVEL + 2, 0), 0, false);
    held.add('back');
    run(1.2, dt => {
      const z = player.position.z;
      player.update(dt);
      if (player.waterMode !== 'swimming') return;
      expect(player.position.z).toBeGreaterThan(z);
      expect(Math.cos(player.walkYaw)).toBeCloseTo(-1);
    });
    expect(player.waterMode).toBe('swimming');
  } finally { player.dispose(); }
});

it.each([...PLAYER_MODEL_ROSTER.human, ...PLAYER_MODEL_ROSTER.ink])(
  '$key faces its stroke and keeps that heading when the camera turns at rest', model => {
    const { player, ctx, held, run } = pool();
    const human = vi.spyOn(PlayerFigures.prototype, 'draw').mockReturnValue(undefined);
    const ink = vi.spyOn(MonsterFigures.prototype, 'draw').mockReturnValue(undefined);
    if ('look' in model) player.setLook(defaultLook(model.look));
    else ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0, kills: 0 };
    const view = 'look' in model
      ? new PlayerFollowView(ctx, player, { inHand: () => ({ item: null, aiming: false, painting: false }) } as ToolBelt)
      : new InfectionSystem(ctx, undefined, true, () => model.key);
    const tick = (dt: number) => { player.update(dt); view.update(dt); };
    const pose = () => 'look' in model ? human.mock.lastCall?.[1] : ink.mock.lastCall?.[1];
    try {
      held.add('back');
      run(0.8, tick);
      expect(pose()).toMatchObject('look' in model ? { swim: true } : { swimming: true });
      expect(Math.cos(pose()!.yaw)).toBeCloseTo(-1);
      expect(pose()!.stride).toBeGreaterThan(0);
      held.clear();
      player.yaw = Math.PI / 2;
      run(0.5, tick);
      expect(Math.cos(pose()!.yaw)).toBeCloseTo(-1);
      expect(pose()!.stride).toBe(0);
    } finally { view.dispose(); player.dispose(); }
  },
);

it.each([false, true])('uses peer swim velocity instead of camera yaw, including at rest (infected=%s)', infected => {
  const { ctx, player } = pool();
  const human = vi.spyOn(PlayerFigures.prototype, 'draw').mockReturnValue(undefined);
  const ink = vi.spyOn(MonsterFigures.prototype, 'draw').mockReturnValue(undefined);
  const remote = new RemotePlayers(ctx, {} as HTMLElement);
  remote.add({ id: 2, name: 'swimmer', look: defaultLook('knight') });
  try {
    remote.gesture(2, 'attack');
    for (const vz of [3, 0]) {
      remote.push(2, { p: [0, player.position.y, 5], v: [0, 0, vz], yaw: vz ? 0 : Math.PI / 2,
        pitch: 0, f: SWIMMING | (infected ? INFECTED : PAINTING), inkModel: 'mage', prep: { fraction: 0.4 } });
      remote.update(0.12);
      const pose = infected ? ink.mock.lastCall?.[1] : human.mock.lastCall?.[1];
      expect(Math.cos(pose!.yaw)).toBeCloseTo(-1);
      expect(pose!.stride === 0).toBe(vz === 0);
      expect(pose).toMatchObject(infected ? { attack: -1 } : { action: null, paint: 0, prep: undefined });
    }
  } finally { remote.dispose(); player.dispose(); }
});

it('retains camera-relative reverse movement in first person', () => {
  const { player, held, run } = pool(false);
  try {
    held.add('back');
    run(0.5, dt => player.update(dt));
    expect(player.walkYaw).toBe(player.yaw);
    expect(player.body.vel.z).toBeCloseTo(TUNING.player.swimSpeed);
  } finally { player.dispose(); }
});
