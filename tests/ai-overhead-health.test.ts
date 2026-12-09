import { expect, it } from 'vitest';
import { defaultLook } from '@/content/characters';
import type { Connection } from '@/systems/net/connection';
import { NetSystem } from '@/systems/net/net-system';
import { interpolate, type RemotePlayers } from '@/systems/net/remote-players';
import { WorldHost } from '@/world/net/host';
import { displayHealth, parseClientMessage, type Motion } from '@/world/net/protocol';
import { createWorldState } from '@/world/state';
import { headless } from './support/headless';

const scene = { kind: 'wild' } as const;
const pose: Motion = { p: [0, 0, 0], v: [0, 0, 0], yaw: 0, pitch: 0, f: 0 };
const parse = (aiHealth: unknown) =>
  parseClientMessage(JSON.stringify({ t: 'move', scene, town: null, ...pose, aiHealth }));

it('relays AI health from combat to a nearby player without adding health to human moves', () => {
  const host = new WorldHost(createWorldState('net', 7), new Map(), 4);
  const join = (id: number) => {
    const result = host.join(`player-token-${id}`, `玩家${id}`, defaultLook('boatman'));
    if (!result.ok) throw Error(result.reason);
    return result.id;
  };
  const viewer = join(1), ai = join(2);
  const { ctx, combat } = headless();
  const client = (id: number, aiPlayer: boolean) => new NetSystem(
    ctx,
    {
      welcome: { players: [], id }, closed: null, take: () => [],
      send(data: unknown) {
        const msg = parseClientMessage(JSON.stringify(data));
        if (msg?.t === 'move') host.move(id, msg, msg.scene, msg.town);
      },
    } as unknown as Connection,
    {} as RemotePlayers,
    { apply() {}, flush() {}, correct() {} },
    () => ({ item: null, painting: false, aiming: false }),
    aiPlayer,
  );
  const bot = client(ai, true);
  client(viewer, false).update(0.1);
  bot.update(0.1);
  const before = host.nearby(viewer)[0]!;
  expect(before.aiHealth).toEqual(displayHealth(combat));
  expect(host.nearby(ai)[0]).not.toHaveProperty('aiHealth');
  expect(combat.damagePlayer(28)).toBeGreaterThan(0);
  bot.update(0.1);
  const after = host.nearby(viewer)[0]!;
  expect(after.aiHealth).toEqual(displayHealth(combat));
  expect(after.aiHealth![0]).toBeLessThan(before.aiHealth![0]);
  expect(interpolate([{ m: before, t: 0 }, { m: after, t: 1 }], 0.5)?.aiHealth).toEqual(after.aiHealth);
});

it('keeps fractional life visible and validates optional display values on the wire', () => {
  expect(displayHealth({ hp: 0.2, maxHp: 135 })).toEqual([1, 135]);
  expect(parse([0, 135])).toMatchObject({ aiHealth: [0, 135] });
  expect(parse(undefined)).not.toHaveProperty('aiHealth');
  for (const value of [[0, 0], [-1, 100], [108, 100], [0.1, 50], ['1', 50], [1, 50, 2], null])
    expect(parse(value)).toBeNull();
});
