import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultLook } from '@/content/characters';
import { PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { ROLE_ATTACKS, roleMove, type ModelKey } from '@/content/role-combat';
import { RemotePlayers } from '@/systems/net/remote-players';
import { NetSystem } from '@/systems/net/net-system';
import type { Connection } from '@/systems/net/connection';
import { PlayerFigures } from '@/systems/figures/player-figure';
import { MonsterFigures } from '@/systems/combat/monster-figure';
import { WeaponSlot } from '@/systems/tools/weapons';
import { GROUNDED, INFECTED, type Motion, type ServerMessage } from '@/world/net/protocol';
import { headless } from './support/headless';

vi.mock('@/shell/name-tags', () => ({ NameTags: class { place() {} remove() {} dispose() {} } }));
afterEach(() => vi.restoreAllMocks());

function encounter() {
  const h = headless();
  Object.assign(h.ctx, { renderer: { camera: new THREE.PerspectiveCamera(), baseFov: 65, scene: new THREE.Scene() } });
  Object.assign(h.ctx.player, { currentLook: defaultLook('rpg/Ranger') });
  vi.spyOn(PlayerFigures.prototype, 'draw').mockReturnValue(undefined);
  vi.spyOn(MonsterFigures.prototype, 'draw').mockReturnValue(undefined);
  const remote = new RemotePlayers(h.ctx, {} as HTMLElement);
  remote.add({ id: 2, name: 'opponent', look: defaultLook('knight') });
  const move = (distance: number, infected: boolean) => {
    const motion: Motion = { p: [0, 0, -distance], v: [0, 0, 0], yaw: Math.PI, pitch: 0,
      f: GROUNDED | (infected ? INFECTED : 0), inkModel: 'mage' };
    remote.push(2, motion);
    remote.update(0.11);
  };
  return { h, remote, move };
}

it('checks each native reach against an opponent at 2, 12 and 26 metres, with and without cover', () => {
  const { h, remote, move } = encounter();
  function canReach(key: ModelKey, targetIsInk: boolean) {
    return [ROLE_ATTACKS[key], roleMove(key, 'alternate')].some(move =>
      move && remote.inkTarget(targetIsInk, move.range, move.kind === 'ranged')?.id === 2);
  }
  for (const [distance, humans, inks] of [[2,5,4], [12,2,2], [26,1,0]] as const) {
    for (const side of ['human', 'ink'] as const) {
      const targetIsInk = side === 'human';
      move(distance, targetIsInk);
      const eligible = () => PLAYER_MODEL_ROSTER[side].filter(role => canReach(role.key, targetIsInk));
      expect(eligible()).toHaveLength(targetIsInk ? humans : inks);
      h.physics.addBox('cover', { x: -1, y: 0, z: -distance/2-0.1 }, { x: 1, y: 3, z: -distance/2+0.1 });
      expect(eligible()).toHaveLength(0);
      h.physics.removeGroup('cover');
    }
  }
  remote.dispose();
});

it('judges a ranged peer from eye height and reports its intersection on the sight line', () => {
  const {h, remote, move} = encounter();
  try {
    move(5, true);
    h.place(0, 0, 0, new THREE.Vector3(0, 0.12, -1));
    expect(remote.inkTarget(true, 15, true)).toBeNull();
    h.place(0, 0, 0, new THREE.Vector3(0, -0.22, -1));
    const hit = remote.inkTarget(true, 15, true);
    expect(hit?.id).toBe(2);
    const point = h.ctx.player.eye.clone().addScaledVector(h.ctx.player.forward, hit!.dist);
    expect(point.distanceTo(new THREE.Vector3(0, 1.1, -5))).toBeCloseTo(0.8, 5);
  } finally { remote.dispose(); }
});

it.each(['rifle', 'katana'] as const)('limits %s mobility before first contact and while disengaging', weapon => {
  const { h, remote, move } = encounter();
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const messages: ServerMessage[] = [];
  const send = vi.fn();
  const conn = { closed: null, welcome: { id: 1, players: [] }, take: () => messages.splice(0), send };
  const patches = { apply() {}, flush() {}, correct() {} };
  const net = new NetSystem(h.ctx, conn as unknown as Connection, remote, patches,
    () => ({ item: null, painting: false, aiming: false }));
  Object.assign(h.ctx, { net });
  h.ctx.state.inventory.weapons = [weapon];
  Object.assign(h.ctx.input, { takeWheel: () => 0, pressed: (key: string) => key === 'skill' });
  const slot = new WeaponSlot(h.ctx);
  const dash = vi.spyOn(h.ctx.player, 'dash');
  move(33, true); // A dash could cross the ranger's 30 m firing boundary.
  slot.tick(0);
  slot.update();
  expect(dash).not.toHaveBeenCalled();
  expect(h.combat.shieldLeft).toBe(0);
  h.combat.shield(40, 4);
  messages.push({ t: 'inkBlow', serial: 7, damage: 17, duelMaxHp: 85, from: [0,0,-2], ranged: true });
  net.update(0.01);
  expect(send).toHaveBeenCalledWith({ t: 'inkReceipt', serial: 7, amount: 17, absorbed: 0, hp: 0.8 });
  expect(h.combat.shieldLeft).toBe(40);
  move(60, true);
  slot.update();
  expect(dash).not.toHaveBeenCalled();
  now = 5000;
  move(2, false); // A nearby ally does not keep the skill locked.
  slot.update();
  expect(dash).toHaveBeenCalledOnce();
  slot.dispose();
  remote.dispose();
});
