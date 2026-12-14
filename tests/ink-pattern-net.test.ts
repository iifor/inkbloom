import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { defaultLook } from '@/content/characters';
import { WorldHost } from '@/world/net/host';
import { DOWNED, GROUNDED, parseClientMessage, type Vec3 } from '@/world/net/protocol';
import { newSlice } from '@/world/net/slices';
import { createWorldState } from '@/world/state';

const wild = {kind:'wild'} as const;
const origin: Vec3 = [0,0,0];
function party(character: 'yanzhou' | 'zhutang' = 'yanzhou') {
  const look = defaultLook(character);
  const profiles = ['caster', 'other', 'ally', 'wall', 'down', 'observer'].map(name => {
    const slice = newSlice();
    slice.observing = name === 'observer';
    if (name === 'caster' || name === 'ally') slice.infectedAt = { scene: wild, x: 0, y: 0, z: 0 };
    return ['test-ink-' + name, { name, look, slice, seen: 0 }] as const;
  });
  const host = new WorldHost(createWorldState('ink-geometry', 7), new Map(profiles), 12);
  const [a,b,c,d,e,f] = profiles.map(([token, profile]) => {
    const joined = host.join(token, profile.name, look);
    if (!joined.ok) throw Error(joined.reason);
    return joined.id;
  }) as [number,number,number,number,number,number];
  const move = (id: number, p: Vec3, flags=GROUNDED) =>
    host.move(id, { p, v: origin, yaw: 0, pitch: 0, f: flags }, wild, null);
  const advance = (dt: number, feet: Vec3 = origin) => {
    host.tick(dt);
    move(a, feet);
    for (const target of [b,c,e,f]) move(target, [0,0,-4], target === e ? DOWNED|GROUNDED : GROUNDED);
    move(d,[6,0,-4]);
  };
  advance(0);
  const place = (at: Vec3, id=a) => host.inkPattern(id,{ t: 'inkPlace', at });
  const cast = (id=a) => host.inkPattern(id,{ t: 'inkCast' });
  const pulse = (targets=[b,c,d,e,f]) => host.inkPattern(a,{ t: 'inkPulse', targets });
  return { host, look, a,b,c,d,e,f, advance, move, place, cast, pulse };
}

it('only parses bounded placement and distinct positive contact ids, ignoring claimed multipliers', () => {
  const parse = (m: unknown) => parseClientMessage(JSON.stringify(m));
  for (const targets of [[1,1],[0],[1,2,3,4,5,6],['4'],[-1],[1.2],null])
    expect(parse({t:'inkPulse',targets})).toBeNull();
  expect(parse({t:'inkPulse',targets:[5],damage:999})).toEqual({t:'inkPulse',targets:[5]});
  expect(parse({t:'inkPlace',at:[1,2]})).toBeNull();
  expect(parse({t:'inkPlace',at:[1,1e30,2]})).toBeNull();
  expect(parse({t:'inkCast',marks:[[0,0,0]]})).toEqual({t:'inkCast'});
});

it('rejects human casts, remote springs, rapid marks and backward or distant shots', () => {
  const p = party();
  p.place([0,0,-4],p.b);
  expect(p.cast(p.b)).toEqual([]);
  p.place([0,0,-5]);
  expect(p.cast()).toEqual([]);
  const r = party('zhutang');
  r.place([0,0,8]);
  r.place([0,0,-21]);
  expect(r.cast()).toEqual([]);
  r.place([0,0,-5]);
  r.place([0,0,-10]);
  expect(r.cast()[0]?.m).toMatchObject({t:'inkWarning',field:{model:'feiling',marks:[[0,0,-5]]}});
});

it('warns first, checks current player positions and faction, and authorizes exactly one pulse', () => {
  const p = party();
  p.move(p.a,[0,0,-8]);
  p.place([0,0,-8]);
  p.advance(0.98);
  p.place(origin);
  expect(p.cast().find(o => o.to === p.b)?.m).toMatchObject({
    t:'inkWarning',field:{model:'yongchao',origin,marks:[[0,0,-8],origin]},
  });
  expect(p.pulse()).toEqual([]);
  p.advance(0.55);
  const hits = p.pulse();
  expect(hits).toHaveLength(1);
  expect(hits[0]?.to).toBe(p.b);
  expect(hits[0]?.m).toMatchObject({ t:'inkBlow', damage:27 * 1.4, human:false });
  expect(p.pulse()).toEqual([]);
  p.advance(0.98);
  p.place(origin);
  expect(p.cast()).toEqual([]);
  p.advance(4.6);
  expect(p.cast().length).toBeGreaterThan(0);
});

it('cancels on leaving the ground and never awards a late or replayed contact', () => {
  for (const cancel of [true,false]) {
    const p = party('zhutang');
    p.place([0,0,-4]);
    p.cast();
    if (cancel) p.move(p.a,origin,0);
    p.advance(cancel ? 0.6 : 1.3);
    expect(p.pulse([p.b,p.b])).toEqual([]);
  }
});

it('confirms distant NPC defeats only inside the recent field, with a finite budget and no double spending', () => {
  const p = party();
  const defeat = (index: number, x = 0) => p.host.patch(p.a, {
    kind:'defeatNpc', byPlayer:true, person:'resident:field-' + index, site:{ x, y:0, z:-5, scene:wild },
  }).ok;
  p.move(p.a,[0,0,-8]);
  p.place([0,0,-8]);
  p.advance(1);
  p.cast();
  expect(defeat(0)).toBe(false);
  p.advance(0.55);
  p.pulse([]);
  expect(defeat(0,4)).toBe(false);
  expect(defeat(0)).toBe(true);
  expect(defeat(0)).toBe(false);
  for (let i = 1; i < 5; i++) expect(defeat(i)).toBe(true);
  expect(defeat(5)).toBe(false);
});

it('withdraws an interrupted warning once, even if movement arrived first', () => {
  const p = party('zhutang');
  p.place([0,0,-4]);
  expect(p.cast()[0]?.m).toMatchObject({t:'inkWarning',from:p.a});
  p.move(p.a,origin,0);
  const stop = () => p.host.inkPattern(p.a,{t:'inkCancel'});
  expect(stop()[0]?.m).toEqual({t:'inkInterrupted',from:p.a});
  expect(stop()).toEqual([]);
  p.advance(0.56);
  expect(p.pulse()).toEqual([]);
});

it('hits only opponents still in the completed flower triangle', () => {
  const p = party('zhutang');
  p.place([-4,0,-4]); p.advance(1);
  p.place([4,0,-4]); p.advance(1);
  p.place([0,0,-12]);
  p.cast(); p.advance(0.57);
  p.move(p.b,[0,0,-6]);
  p.move(p.d,[0,0,-2]);
  const hits = p.pulse([p.b,p.b,p.d]);
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({to:p.b,m:{t:'inkBlow',damage:17 * 1.8}});
});

it('runs the same command sequence through the multiplayer server’s embedded rules', () => {
  const p = party('zhutang');
  const js = readFileSync(new URL('../internal/multiplayer/rules.js', import.meta.url),'utf8');
  const rules = runInNewContext(js + '\nRules') as typeof import('../internal/multiplayer/rules');
  rules.init('ink-geometry', 7, 12, p.host.save());
  const join = (name: string) => JSON.parse(rules.join('test-ink-' + name, JSON.stringify({ name, look:p.look }), '')).id;
  const a = join('caster'), b = join('other');
  const send = (id: number, m: unknown) => rules.command(id,JSON.stringify(m));
  const move = {t:'move', scene:wild, town:null, yaw:0, pitch:0, v:origin, f:GROUNDED};
  send(a,{...move,p:origin,inkModel:'feiling'});
  send(b,{...move,p:[0,0,-4]});
  send(a,{t:'inkPlace',at:[0,0,-4]});
  expect(JSON.parse(send(a,{t:'inkCast'}))[0].message.t).toBe('inkWarning');
  rules.tick(0.56,false);
  expect(JSON.parse(send(a,{t:'inkPulse',targets:[b]}))[0].message.damage).toBe(17);
});
