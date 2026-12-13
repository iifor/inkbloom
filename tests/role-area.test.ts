import { expect, it } from 'vitest';
import { extraHits, roleArea } from '@/content/role-area';
import { defaultLook } from '@/content/characters';
import { roleMove } from '@/content/role-combat';
import { WorldHost } from '@/world/net/host';
import { GROUNDED, parseClientMessage } from '@/world/net/protocol';
import { newSlice } from '@/world/net/slices';
import { createWorldState } from '@/world/state';

it('skips occluded and duplicate targets, respects the jump radius and extends a charged chain', () => {
  const hits = extraHits(roleArea('mage','heavy')!, 0, [0,1,2,2,6,10,14,15], n => n,
    (a,b) => Math.abs(a-b), (_, b) => b !== 1, 0);
  expect(hits.map(hit => hit.target)).toEqual([2,6,10,14]);
  expect(roleArea('rpg/Wizard','alternateHeavy')).toBeUndefined();
  expect(roleArea('rpg/Wizard','heavy')?.radius).toBe(4);
  expect(roleArea('rpg/Ranger','heavy')).toBeUndefined();
  expect(roleMove('mage')?.clip).not.toMatch(/shoot|bow/i);
  expect(roleMove('rpg/Rogue','follow')?.damage).toBeCloseTo(26);
});

function party(model: 'mage' | 'rpg/Wizard' | 'rpg/Warrior') {
  const look = defaultLook('zhutang');
  const wild = { kind: 'wild' } as const;
  const positions = [[0,0], [0,-2], [2,-2], [5,-2], [14,-2], [1,-2], [0,1]] as const;
  const players = positions.map((_,i) => {
    const slice = newSlice();
    slice.observing = false;
    if (i === 0 || i === 5) slice.infectedAt = {scene:wild, x:0, y:0, z:0};
    return ['party-token-' + i, {name:'player' + i, look, slice, seen:0}] as const;
  });
  const host = new WorldHost(createWorldState('party',7), new Map(players), 8);
  const ids = players.map(([token, profile], i) => {
    const joined = host.join(token, profile.name, look);
    if (!joined.ok) throw Error(joined.reason);
    const [x,z] = positions[i]!;
    host.move(joined.id, {p:[x,0,z], v:[0,0,0], yaw:0, pitch:0, f:GROUNDED,
      ...(i === 0 ? {inkModel:model} : {})}, wild, null);
    return joined.id;
  });
  return (extras: number[]) => host.inkTouch(ids[0]!, ids[1]!, false, undefined, extras.map(i => ids[i]!))
    .map(out => out.m.t === 'inkBlow' ? out.m.damage : NaN);
}

it('checks chain order, radii, faction, uniqueness, cooldown and ignores forged NPC models on the host', () => {
  const cast = party('mage');
  expect(cast([2,3,4])).toEqual([17,17*0.55,17*0.35]);
  expect(cast([2])).toEqual([]);
  for (const invalid of [0,1,3,4,5]) expect(party('mage')([invalid])).toEqual([17]);
  expect(party('mage')([2,2])).toEqual([17,17*0.55]);
  expect(party('rpg/Wizard')([2,3])).toEqual([17,17*0.55,17*0.35]);
  expect(party('rpg/Warrior')([6])).toEqual([17,17*0.55]);
});

it('bounds optional target lists at the protocol boundary', () => {
  const message = { t:'inkTouch', target:1, cure:false };
  expect(parseClientMessage(JSON.stringify(message))).toEqual(message);
  for (const extras of [[2,3,4,5,6],[-1],[0],[1.5],['x'],{}])
    expect(parseClientMessage(JSON.stringify({...message,extras}))).toBeNull();
});
