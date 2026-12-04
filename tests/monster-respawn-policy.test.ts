import { expect, it, vi } from 'vitest';
import { WildMonsterCamps } from '@/systems/wilderness/wild-monster-camps';
import { wildMonsterBack, deserializeWorld, serializeWorld } from '@/world/state';
import { TUNING } from '@/content/tuning';
import { headless } from './support/headless';

it('defers well spawns near local or remote players, including chunk reloads', () => {
  const { ctx } = headless();
  const spawn = vi.fn();
  const camps = Object.assign(Object.create(WildMonsterCamps.prototype), {
    ctx, group: { spawn }, colors: new Map(),
  });
  const guard = { id: '1,2:50', type: 0, x: 0, y: 0, z: 0 };
  ctx.player.position.set(59, 0, 0);
  camps.spawn(guard, '1,2');
  expect(spawn).not.toHaveBeenCalled();
  ctx.player.position.set(100, 0, 0);
  const clear = vi.fn(() => false);
  Object.assign(ctx, { net: { spawnAreaClear: clear } });
  camps.spawn(guard, '1,2');
  expect(spawn).not.toHaveBeenCalled();
  expect(clear).toHaveBeenCalledWith(0, 0, 60);
  clear.mockReturnValue(true);
  camps.spawn(guard, '1,2');
  expect(spawn).toHaveBeenCalledOnce();
});

it('keeps ordinary kills defeated across time and save reloads', () => {
  const { ctx } = headless();
  ctx.state.hunted.set('1,2:0', ctx.state.clock);
  ctx.state.clock += 36000;
  expect(wildMonsterBack(ctx.state, '1,2:0')).toBe(false);
  expect(wildMonsterBack(deserializeWorld(serializeWorld(ctx.state)), '1,2:0')).toBe(false);
});

it('only replenishes well slots after the long cooldown, never rescued villagers', () => {
  const { ctx } = headless();
  const id = '1,2:50';
  ctx.state.hunted.set(id, ctx.state.clock);
  const site = { scene: { kind: 'wild' as const }, x: 0, y: 0, z: 0 };
  ctx.state.inkPools.set('wild:' + id, { ...site, spring: site, type: 0, since: ctx.state.clock });
  ctx.state.clock += TUNING.combat.wildRespawnSeconds - 1;
  expect(wildMonsterBack(ctx.state, id)).toBe(false);
  ctx.state.clock++;
  expect(wildMonsterBack(ctx.state, id)).toBe(true);
  ctx.state.rescueHomes.set('wild:' + id, { city: 'c0_0', since: ctx.state.clock });
  expect(wildMonsterBack(ctx.state, id)).toBe(false);
});
