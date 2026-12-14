import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { contactPhase } from '@/content/attack-motion';
import { defaultLook } from '@/content/characters';
import { roleArea } from '@/content/role-area';
import { chargeSeconds, FOLLOW_WINDOW, roleMove, type MoveVariant } from '@/content/role-combat';
import { MonsterFigures } from '@/systems/combat/monster-figure';
import { PlayerFigures } from '@/systems/figures/player-figure';
import type { Connection } from '@/systems/net/connection';
import { NetSystem } from '@/systems/net/net-system';
import { RemotePlayers } from '@/systems/net/remote-players';
import { WorldHost } from '@/world/net/host';
import { DOWNED, GROUNDED, INFECTED, parseClientMessage } from '@/world/net/protocol';
import { newSlice } from '@/world/net/slices';
import { createWorldState } from '@/world/state';
import { headless } from './support/headless';

vi.mock('@/shell/name-tags', () => ({ NameTags: class { place() {} remove() {} dispose() {} } }));
afterEach(() => vi.restoreAllMocks());

const wild = { kind: 'wild' } as const;
const painter = 'inkbloom/Yanzhou', colorist = 'inkbloom/Zhutang';

function party(model: typeof painter | typeof colorist) {
  const look = defaultLook(model === painter ? 'yanzhou' : 'zhutang');
  const profiles = ['hero', 'enemy', 'near', 'ally', 'rear', 'far', 'flank', 'down', 'watcher'].map(name => {
    const slice = newSlice();
    slice.observing = name === 'watcher';
    if (name !== 'hero' && name !== 'ally') slice.infectedAt = { scene: wild, x: 0, y: 0, z: 0 };
    return ['test-' + name, { name, look, slice, seen: 0 }] as const;
  });
  const host = new WorldHost(createWorldState('duo-role', 7), new Map(profiles), 12);
  const [hero, enemy, near, ally, rear, far, flank, down, watcher] = profiles.map(([token, profile]) => {
    const joined = host.join(token, profile.name, look);
    if (!joined.ok) throw Error(joined.reason);
    return joined.id;
  }) as [number, number, number, number, number, number, number, number, number];
  const place = (id: number, x: number, z: number) => host.move(id, {
    p: [x, 0, z], v: [0, 0, 0], yaw: 0, pitch: 0, f: GROUNDED | (id === down ? DOWNED : 0),
  }, wild, null);
  const advance = (seconds: number) => {
    host.tick(seconds);
    const z = model === painter ? -1.5 : -10;
    place(hero, 0, 0);
    place(enemy, 0, z);
    place(near, 1, z);
    place(ally, 0.2, z);
    place(rear, 0, 1);
    place(far, 4, z);
    place(flank, 1.8, model === painter ? -0.5 : z);
    place(down, 0.5, z);
    place(watcher, 0.4, z);
  };
  advance(0);
  const hit = (variant?: MoveVariant, extras?: number[], target = enemy) =>
    host.roleHit(hero, target, false, variant, extras).map(({ to, m }) => {
      if (m.t !== 'inkBlow') throw Error(m.t);
      return { to, ...m };
    });
  return { host, hero, enemy, near, ally, rear, far, flank, down, watcher, advance, hit, place };
}

it('accepts only bounded lists of player IDs, and ignores client damage and radius', () => {
  const hit = { t: 'roleHit', variant: 'follow', target: 1 };
  const parse = (extras?: unknown) => parseClientMessage(JSON.stringify({ ...hit, extras, damage: 999, radius: 99 }));
  expect(parse()).toEqual(hit);
  expect(parse([2, 3, 4, 5])).toEqual({ ...hit, extras: [2, 3, 4, 5] });
  for (const extras of [null, [2, 3, 4, 5, 6], [0], [1.2], ['2'], [-1], [2 ** 54], {}]) expect(parse(extras)).toBeNull();
});

it.each([painter, colorist] as const)('%s grants a follow only once after a confirmed normal hit', model => {
  const { host, hero, enemy, near, hit, advance } = party(model);
  const main = roleMove(model)!, follow = roleMove(model, 'follow')!;
  expect(hit('alternate')).toEqual([]);
  expect(hit('alternateHeavy')).toEqual([]);
  host.gesture(hero); // The opener missed every player.
  const fallback = [{ to: enemy, damage: main.damage }];
  expect(hit('follow', [near])).toMatchObject(fallback);
  advance(main.interval);
  expect(hit('follow', [near])).toMatchObject(fallback);
  advance(main.interval);
  expect(hit()).toMatchObject(fallback);
  expect(hit('follow')).toEqual([]);
  advance(main.interval + FOLLOW_WINDOW - 0.001);
  const blows = hit('follow', [near, near]);
  expect(blows).toMatchObject([{ to: enemy, damage: follow.damage },
    { to: near, damage: follow.damage * roleArea(model, 'follow')!.factors[0] }]);
  expect(blows[0]!.serial).not.toEqual(blows[1]!.serial);
  expect(host.inkReceipt(near, blows[1]!.serial, 1, 0, 0.9)[0]?.m).toMatchObject({ variant: 'follow', model });
  expect(host.inkReceipt(near, blows[1]!.serial, 1, 0, 0.9)).toEqual([]);
  advance(main.interval);
  expect(hit('follow', [near])).toMatchObject(fallback);
  advance(main.interval);
  expect(hit()).toMatchObject(fallback);
  advance(main.interval + FOLLOW_WINDOW + 0.001);
  expect(hit('follow', [near])).toMatchObject(fallback);
});

it('checks the sweep angle, range, faction, and target eligibility for primary and extra hits', () => {
  const { host, hero, enemy, near, hit, advance, ally, rear, far, flank, down, watcher } = party(painter);
  for (const invalid of [hero, ally, rear, far, flank, down, watcher]) {
    expect(hit(undefined, [near], invalid)).toEqual([]);
    expect(hit(undefined, [invalid]).map(b => b.to)).toEqual([enemy]);
    advance(roleMove(painter)!.interval);
  }
  expect(hit(undefined, [near, near]).map(b => b.to)).toEqual([enemy, near]);
  advance(roleMove(painter)!.interval);
  expect(hit('heavy', [flank])).toEqual([]);
  host.chargeRole(hero, true);
  advance(chargeSeconds('melee'));
  expect(hit('heavy', [flank, rear]).map(b => b.to)).toEqual([enemy, flank]);
  advance(roleMove(painter)!.interval);
  expect(hit('heavy')).toEqual([]);
});

it('centers the field on the hit player, with no chaining, friendly fire or uncharged heavy cast', () => {
  const { host, hero, enemy, near, hit, advance, flank, ally, far } = party(colorist);
  expect(hit(undefined, [near])).toHaveLength(1);
  advance(roleMove(colorist)!.interval);
  expect(hit('follow', [near, flank]).map(b => b.to)).toEqual([enemy, near]);
  advance(roleMove(colorist)!.interval);
  expect(hit('heavy', [flank])).toEqual([]);
  host.chargeRole(hero, true);
  advance(chargeSeconds('ranged'));
  expect(hit('heavy', [flank, near, far]).map(b => b.to)).toEqual([enemy, flank, near]);
  advance(roleMove(colorist)!.interval);
  expect(hit('follow', [near])).toHaveLength(1);
  advance(roleMove(colorist)!.interval);
  hit();
  advance(roleMove(colorist)!.interval);
  expect(hit('follow', [ally]).map(b => b.to)).toEqual([enemy]);
});

it.each([
  ['swordsman', painter], ['assassin', 'assassin'], ['archer', 'archer'], ['mage', colorist],
] as const)('synchronizes %s attributes independently of the character mesh', (profession, model) => {
  const move = roleMove(model)!;
  const { host, hero, hit, place, enemy } = party(move.kind === 'ranged' ? painter : colorist);
  const character = move.kind === 'ranged' ? 'yanzhou' : 'zhutang';
  const look = { ...defaultLook(character), profession };
  const update = parseClientMessage(JSON.stringify({ t: 'profile', name: 'hero', look }));
  if (update?.t !== 'profile') throw Error('invalid profile');
  expect(host.updateProfile(hero, update.name, update.look)?.look).toMatchObject({ character, profession });
  place(enemy, 0, -10);
  if (move.kind === 'melee') {
    expect(hit()).toEqual([]);
    place(enemy, 0, -1.2);
  }
  expect(hit()).toMatchObject([{ damage: move.damage, ranged: move.kind === 'ranged' }]);
  host.move(enemy, { p: [0, 0, -1.2], v: [0, 0, 0], f: GROUNDED, yaw: Math.PI, pitch: 0 }, wild, null);
  expect(host.inkTouch(enemy, hero, false)[0]?.m).toMatchObject({ duelMaxHp: move.hp });
});

it('does not carry a combo or a charge through a profession change and back', () => {
  const { host, hero, near, hit, advance } = party(colorist);
  const changeBack = () => {
    const look = defaultLook('zhutang');
    host.updateProfile(hero, 'hero', { ...look, profession: 'archer' });
    host.updateProfile(hero, 'hero', { ...look, profession: 'mage' });
  };
  hit();
  changeBack();
  advance(roleMove(colorist)!.interval);
  expect(hit('follow', [near])).toHaveLength(1);
  advance(roleMove(colorist)!.interval);
  host.chargeRole(hero, true);
  changeBack();
  advance(chargeSeconds('ranged'));
  expect(hit('heavy')).toEqual([]);
});

it('uses the wider assassin return arc only for an earned follow', () => {
  const { host, hero, enemy, place, hit, advance } = party(painter);
  host.updateProfile(hero, 'hero', { ...defaultLook('yanzhou'), profession: 'assassin' });
  place(enemy, 1, -1);
  expect(hit('follow')).toEqual([]);
  place(enemy, 0, -1);
  expect(hit()).toHaveLength(1);
  advance(roleMove('assassin')!.interval);
  place(enemy, 1, -1);
  expect(hit('follow')).toMatchObject([{ damage: roleMove('assassin', 'follow')!.damage }]);
});

it('uses archer reach and only the charged radius for nearby ink opponents', () => {
  const { host, hero, enemy, near, flank, place, advance, hit } = party(colorist);
  host.updateProfile(hero, 'hero', { ...defaultLook('zhutang'), profession: 'archer' });
  const aim = () => {
    place(enemy, 0, -30);
    place(near, 1, -30);
    place(flank, 2, -30);
  };
  aim();
  expect(hit(undefined, [near])).toHaveLength(1);
  advance(roleMove('archer')!.interval);
  aim();
  expect(hit('follow', [near])).toMatchObject([{ damage: roleMove('archer', 'follow')!.damage }]);
  advance(roleMove('archer')!.interval);
  host.chargeRole(hero, true);
  advance(chargeSeconds('ranged'));
  aim();
  expect(hit('heavy', [near, flank]).map(b => b.to)).toEqual([enemy, near]);
});

function remoteScene() {
  const h = headless();
  h.place(0, 0, 0);
  Object.assign(h.ctx, { renderer: { camera: new THREE.PerspectiveCamera(), baseFov: 65, scene: new THREE.Scene() } });
  Object.assign(h.ctx.player, { currentLook: { ...defaultLook('yanzhou'), profession: 'mage' } });
  vi.spyOn(PlayerFigures.prototype, 'draw').mockReturnValue(undefined);
  vi.spyOn(MonsterFigures.prototype, 'draw').mockReturnValue(undefined);
  const remote = new RemotePlayers(h.ctx, {} as HTMLElement);
  return { h, remote };
}

it('plays a remote assassin follow on the profession clock while retaining the Zhutang mesh', () => {
  const { h, remote } = remoteScene();
  try {
    const look = { ...defaultLook('zhutang'), profession: 'assassin' } as const;
    remote.add({ id: 2, name: 'p2', look });
    remote.push(2, { p: [0, 0, -3], v: [0, 0, 0], yaw: Math.PI, pitch: 0, f: GROUNDED });
    remote.gesture(2, 'attack', undefined, 'follow');
    const contact = roleMove('assassin', 'follow')!.interval * contactPhase('assassin', 'follow');
    remote.update(0.1 + contact - 0.01);
    const strokes = () => h.log.filter(e => e.type === 'role:stroke').map(e => e.payload);
    expect(strokes()).toMatchObject([{ model: 'assassin', variant: 'follow', stage: 'ready' }]);
    remote.update(0.02);
    expect(strokes()[1]).toMatchObject({ model: 'assassin', variant: 'follow', stage: 'release' });
    expect(vi.mocked(PlayerFigures.prototype.draw).mock.calls.at(-1)?.[0]).toEqual(look);
  } finally { remote.dispose(); }
});

it('sends only visible opposing players in a mage field from a Yanzhou avatar', () => {
  const { h, remote } = remoteScene();
  const send = vi.fn();
  const connection = { closed: null, welcome: { id: 1, players: [] }, send } as unknown as Connection;
  const net = new NetSystem(h.ctx, connection, remote, { apply() {}, flush() {}, correct() {} },
    () => ({ item: null, painting: false, aiming: false }));
  try {
    for (const [id, x] of [[2, 0], [3, 1.2], [4, 0.8], [5, -1.1]] as const) {
      remote.add({ id, name: 'p' + id, look: defaultLook('zhutang') });
      remote.push(id, { p: [x, 0, -10], v: [0, 0, 0], yaw: Math.PI, pitch: 0,
        f: GROUNDED | (id === 4 ? 0 : INFECTED), inkModel: 'feiling' });
    }
    remote.update(0.11);
    h.physics.addBox('cover', { x: -0.7, y: 0, z: -10.5 }, { x: -0.5, y: 2, z: -9.5 });
    expect(net.hitInkRole(roleMove(colorist)!.range, true, 'follow')).toBe(true);
    expect(send).toHaveBeenCalledWith({ t: 'roleHit', target: 2, extras: [3], variant: 'follow' });
  } finally { remote.dispose(); }
});
