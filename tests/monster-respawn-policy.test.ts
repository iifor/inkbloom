import { expect, it, vi } from 'vitest';
import { WildMonsterCamps } from '@/systems/wilderness/wild-monster-camps';
import { wildMonsterBack, deserializeWorld, serializeWorld } from '@/world/state';
import { TUNING } from '@/content/tuning';
import { headless } from './support/headless';
import { inkWellInChunk, wellSeeping } from '@/world/wilderness/ink-wells';
import { chunkMinglanInfluence, wildMonstersInChunk } from '@/world/wilderness/wild-monsters';
import { wildReturnDelay } from '@/world/wilderness/ink-spread';
import { applyPatch } from '@/world/patch';
import { createWilderness } from '@/world/wilderness/generator';
import { worldPatchContext } from '@/world/net/patch-context';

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

it('brings ordinary kills back only while a well seeps nearby, sooner the closer it is', () => {
  const { ctx } = headless();
  const w = createWilderness(ctx.state.seed);
  const size = TUNING.world.chunkSize;
  const progress = () => 0;
  let well: ReturnType<typeof inkWellInChunk> = null;
  for (let cx = -20; cx <= 20 && !well; cx++)
    for (let cz = -20; cz <= 20 && !well; cz++) {
      const found = inkWellInChunk(w, cx, cz);
      if (found && wellSeeping(chunkMinglanInfluence(w, cx, cz, progress))) well = found;
    }
  expect(well).not.toBeNull();
  const near = `${well!.cx},${well!.cz}:0`;
  const delay = wildReturnDelay(w, ctx.state, near, progress)!;
  const rule = TUNING.combat.wildReturn;
  expect(delay).toBeGreaterThanOrEqual(rule.base);
  expect(delay).toBeLessThanOrEqual(rule.base + rule.perMetre * size);
  const back = (id: string) => wildMonsterBack(ctx.state, id, i => wildReturnDelay(w, ctx.state, i, progress));
  ctx.state.hunted.set(near, ctx.state.clock);
  ctx.state.clock += delay - 1;
  expect(back(near)).toBe(false);
  ctx.state.clock += 1;
  expect(back(near)).toBe(true);
  ctx.state.cleansed.set(well!.id, ctx.state.clock);
  const other = wildReturnDelay(w, ctx.state, near, progress);
  if (other !== null) expect(other).toBeGreaterThan(delay);
  ctx.state.rescueHomes.set('wild:' + near, { city: 'c0_0', since: ctx.state.clock });
  expect(back(near)).toBe(false);
});

it('the server accepts another kill of a monster that has come back, and refuses it before then', () => {
  const { ctx } = headless();
  const w = createWilderness(ctx.state.seed);
  const progress = () => 0;
  let monster: { id: string } | undefined;
  for (let cx = -12; cx <= 12 && !monster; cx++)
    for (let cz = -12; cz <= 12 && !monster; cz++) {
      const id = `${cx},${cz}:0`;
      if (wildReturnDelay(w, ctx.state, id, progress) === null) continue;
      monster = wildMonstersInChunk(w, cx, cz, chunkMinglanInfluence(w, cx, cz, progress))
        .find(m => !m.id.endsWith(':50') && Number(m.id.split(':')[1]) < 50);
    }
  expect(monster).toBeDefined();
  const hunt = { kind: 'hunt', monster: monster!.id } as const;
  const rules = worldPatchContext(w, () => null, progress);
  expect(applyPatch(ctx.state, hunt, rules).ok).toBe(true);
  expect(applyPatch(ctx.state, hunt, rules).ok).toBe(false);
  ctx.state.clock += wildReturnDelay(w, ctx.state, monster!.id, progress)!;
  expect(applyPatch(ctx.state, hunt, rules).ok).toBe(true);
});
