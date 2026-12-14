import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultLook } from '@/content/characters';
import type { InkField } from '@/content/ink-pattern';
import { MonsterFigures } from '@/systems/combat/monster-figure';
import { PlayerFigures } from '@/systems/figures/player-figure';
import type { Connection } from '@/systems/net/connection';
import { NetSystem } from '@/systems/net/net-system';
import { RemotePlayers } from '@/systems/net/remote-players';
import { GROUNDED, INFECTED, type ServerMessage } from '@/world/net/protocol';
import { headless } from './support/headless';

vi.mock('@/shell/name-tags', () => ({ NameTags: class { place() {} remove() {} dispose() {} } }));
afterEach(() => vi.restoreAllMocks());

function client() {
  const h = headless();
  h.place(0,0,0);
  Object.assign(h.ctx, { renderer: { camera: new THREE.PerspectiveCamera(), baseFov: 65, scene: new THREE.Scene() } });
  vi.spyOn(PlayerFigures.prototype,'draw').mockReturnValue(undefined);
  vi.spyOn(MonsterFigures.prototype,'draw').mockReturnValue(undefined);
  const remote = new RemotePlayers(h.ctx, {} as HTMLElement);
  const incoming: ServerMessage[] = [];
  const send = vi.fn();
  const connection = { closed:null, welcome:{ id:1, players:[] }, send, take:() => incoming.splice(0) } as unknown as Connection;
  const net = new NetSystem(h.ctx,connection,remote,{ apply() {}, flush() {}, correct() {} },
    () => ({ item:null, painting:false, aiming:false }));
  for (const [id,x] of [[2,0],[3,1.1],[4,0.5],[5,-1.1],[6,3.3]] as const) {
    remote.add({ id, name:'p' + id, look:defaultLook('zhutang') });
    remote.push(id, { p:[x,0,-6], v:[0,0,0], yaw:Math.PI, pitch:0,
      f:GROUNDED | (id === 4 ? INFECTED : 0), inkModel:'feiling' });
  }
  remote.update(0.11);
  const field: InkField = { model:'feiling', marks:[[0,0,-6]], origin:[0,0,0] };
  return { h, remote, incoming, send, net, field };
}

it('submits only visible opponents in the live footprint, never client damage', () => {
  const { h, remote, send, field } = client();
  try {
    h.physics.addBox('cover',{x:-0.7,y:0,z:-3.5},{x:-0.5,y:2,z:-2.5});
    h.ctx.events.emit('ink:pattern',{stage:'mark',model:'feiling',at:field.marks[0]!,count:1});
    h.ctx.events.emit('ink:pattern',{stage:'cast',field});
    h.ctx.events.emit('ink:pattern',{stage:'pulse',field});
    expect(send.mock.calls.map(([msg]) => msg)).toEqual([
      {t:'inkPlace',at:[0,0,-6]}, {t:'inkCast'}, {t:'inkPulse',targets:[2,3]},
    ]);
  } finally { remote.dispose(); }
});

it('plays and withdraws a remote warning without echoing the other player’s inputs', () => {
  const { h, remote, incoming, send, net, field } = client();
  try {
    const signals: unknown[] = [];
    h.ctx.events.on('ink:pattern', signal => signals.push(signal));
    incoming.push({t:'inkWarning',from:4,field});
    net.update(0.01);
    remote.update(0.16);
    expect(vi.mocked(MonsterFigures.prototype.draw).mock.calls.at(-1)?.[1].attack).toBeGreaterThan(0);
    incoming.push({t:'inkInterrupted',from:4});
    net.update(0.01);
    remote.update(0.01);
    expect(vi.mocked(MonsterFigures.prototype.draw).mock.calls.at(-1)?.[1].attack).toBe(-1);
    expect(signals).toEqual([{stage:'cast',remote:4,field},{stage:'cancel',remote:4}]);
    expect(send.mock.calls.every(([m]) => m.t === 'move')).toBe(true);
  } finally { remote.dispose(); }
});
