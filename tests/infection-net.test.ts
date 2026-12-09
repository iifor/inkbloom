import { useResidentPlayers } from './support/identified-player';
import { expect, it, vi } from 'vitest';
import * as slices from '@/world/net/slices';
import { defaultLook } from '@/content/characters';
import { WorldHost } from '@/world/net/host';
import { applyFix } from '@/world/net/fix';
import { GROUNDED, FLYING, GLIDING, type Motion } from '@/world/net/protocol';
import { validPatch } from '@/world/net/validate';
import { createWorldState } from '@/world/state';

import { inkForm } from '@/world/infection';
import { deserializeSlice } from '@/world/net/slices';

const wild = { kind: 'wild' } as const;
const town = { kind: 'city', id: 'c0_0' } as const;
const motion = (x: number): Motion => ({ p: [x, 0, 0], v: [0, 0, 0], yaw: 0, pitch: 0, f: GROUNDED });
const site = { scene: wild, x: 0, y: 0, z: 0 };
const defeat = { kind: 'defeatInfected', person: 'resident:7' } as const;

it('credits lethal blows without converting victims and rejects brush faction changes', () => {
  const host = new WorldHost(createWorldState('ink-evolution', 7));
  const join = (key: string) => {
    const result = host.join(key, key, defaultLook('courier'));
    if (!result.ok) throw new Error(result.reason);
    return result.id;
  };
  const fresh = slices.newSlice();
  vi.mocked(slices.newSlice).mockReturnValueOnce({ ...fresh, infectedAt: { ...site } });
  const monster = join('monster-token'), friend = join('friend-token');
  const death = { ...site, kind: 'death', inkMonster: true } as const;
  const move = (id: number, z: number, yaw: number, brush = false) =>
    host.move(id, { ...motion(0), p: [0, 0, z], yaw, ...(brush ? { h: 'brush' as const } : {}) }, wild, null);
  move(monster, 0, 0);
  const conversion = { kind: 'infectNpc', byPlayer: true, thrown: true, person: 'resident:17', site: { ...site, z: -8 } } as const;
  expect(validPatch(conversion)).toEqual(conversion);
  move(friend, -2, Math.PI);
  for (const f of [0, FLYING | GROUNDED, GLIDING | GROUNDED]) {
    host.move(monster, { ...motion(0), f }, wild, null);
    expect(host.inkTouch(monster, friend, false)).toEqual([]);
    expect(host.patch(monster, conversion).ok).toBe(false);
  }
  move(monster, 0, 0);
  expect(host.patch(monster, conversion).ok).toBe(false);
  const melee = { ...conversion, thrown: undefined, site: { ...site, z: -1 } };
  host.move(monster, { ...motion(0), inkModel: 'outbreak/Zombie_Ribcage' }, wild, null);
  expect(host.inkTouch(monster, friend, false)).toEqual([]);
  expect(host.patch(monster, melee).ok).toBe(false);
  move(monster, 0, 0);
  expect(host.patch(monster, melee).ok).toBe(true);
  expect(host.patch(monster, melee).ok).toBe(true);
  expect(deserializeSlice(host.sliceOf(monster)!).infectedAt?.infections).toBe(1);
  for (let kills = 1; kills <= 5; kills++) {
    host.tick(1.08);
    move(monster, 0, 0);
    move(friend, -2, Math.PI);
    const blow = host.inkTouch(monster, friend, false)[0]?.m;
    if (blow?.t !== 'inkBlow') throw new Error('expected a confirmed blow');
    if (kills === 1) expect(blow.damage).toBe(17);
    expect(host.inkTouch(monster, friend, false)).toEqual([]);
    expect(host.patch(friend, { ...death, z: -2, inkBlow: blow.serial }).ok).toBe(true);
    host.patch(friend, { ...death, z: -2, inkBlow: blow.serial });
    const saved = deserializeSlice(host.sliceOf(monster)!).infectedAt;
    expect(saved?.kills).toBe(kills + 1);
    expect(inkForm(saved?.kills)).toBe(inkForm(kills + 1));
    const helper = join('helper-token');
    move(helper, -4, Math.PI);
    expect(host.inkTouch(helper, friend, true)).toEqual([]);
    move(helper, -20, Math.PI, true);
    expect(host.inkTouch(helper, friend, true)).toEqual([]);
    move(helper, -4, Math.PI, true);
    expect(host.inkTouch(helper, helper, true)).toEqual([]);
    expect(host.inkTouch(helper, friend, true)).toEqual([]);
    expect(host.inkTouch(helper, monster, true)).toEqual([]);
    expect(deserializeSlice(host.sliceOf(monster)!).infectedAt).not.toBeNull();
    expect(deserializeSlice(host.sliceOf(friend)!).infectedAt).toBeNull();
    host.leave(helper);
  }
  const loaded = WorldHost.load(host.save());
  const returning = loaded.join('monster-token', 'monster', defaultLook('courier'));
  if (!returning.ok) throw new Error(returning.reason);
  expect(deserializeSlice(loaded.sliceOf(returning.id)!).infectedAt?.kills).toBe(6);
});

function setup() {
  const host = new WorldHost(createWorldState('infection-net', 7));
  const joined = host.join('infection-test-token', '测试', defaultLook('courier'));
  if (!joined.ok) throw new Error(joined.reason);
  host.move(joined.id, motion(0), wild, null);
  expect(host.patch(joined.id, { kind: 'infectNpc', person: defeat.person, site }).ok).toBe(true);
  return { host, id: joined.id };
}

it('synchronizes and saves an infected defeat across a town border', () => {
  const { host, id } = setup();
  host.move(id, motion(1), town, null);
  const result = host.patch(id, defeat);
  expect(result).toMatchObject({
    ok: true,
    shared: true,
    fix: { infectedPerson: [defeat.person, { defeated: true }] },
  });
  const client = createWorldState('peer', 7);
  applyFix(client, result.fix);
  expect(client.infectedPeople.get(defeat.person)?.defeated).toBe(true);
  expect(WorldHost.load(host.save()).state.infectedPeople.get(defeat.person)?.defeated).toBe(true);
  expect(host.patch(id, defeat).ok).toBe(false);
  expect(host.patch(id, { kind: 'overrun', person: defeat.person, site }).ok).toBe(false);
});

it('rejects distant or unknown infected defeats and supplies authoritative state', () => {
  const { host, id } = setup();
  host.move(id, motion(1000), wild, null);
  expect(host.patch(id, defeat)).toMatchObject({ ok: false, fix: { infectedPerson: [defeat.person, site] } });
  expect(host.patch(id, { ...defeat, person: 'resident:missing' }).ok).toBe(false);
});

it('counts healthy players across town borders when judging infection spread', () => {
  const { host, id } = setup();
  host.move(id, motion(1), town, null);
  expect(host.patch(id, { kind: 'overrun', person: defeat.person, site })).toMatchObject({
    ok: false,
    reason: '附近还有未感染的玩家',
  });
});

it('validates only an infected NPC identity in defeat requests', () => {
  expect(validPatch({ ...defeat, extra: true })).toEqual(defeat);
  for (const person of ['player', '', 'resident:', {}, 'resident:' + 'x'.repeat(101)])
    expect(validPatch({ kind: 'defeatInfected', person })).toBeNull();
});

useResidentPlayers();
