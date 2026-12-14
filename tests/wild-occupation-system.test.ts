import * as THREE from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { WildMonsterCamps } from '@/systems/wilderness/wild-monster-camps';
import { npcBattles } from '@/systems/combat/npc-combat';
import { shared } from '@/engine/render/ink-material';
import { applyPatch } from '@/world/patch';
import { savedProgress } from '@/world/state';
import { createWilderness } from '@/world/wilderness/generator';
import { worldPatchContext, layoutCache } from '@/world/net/patch-context';
import { occupationAmount } from '@/world/wilderness/occupation';
import { wildMonstersInChunk } from '@/world/wilderness/wild-monsters';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { headless } from './support/headless';
import { findOccupationPack } from './support/occupation';

afterEach(() => vi.restoreAllMocks());

it('reloads surviving occupation guards even when a restored town stops ordinary spawns', () => {
  const h = headless(),
    w = createWilderness(1);
  let guard;
  for (let x = -3; x <= 3 && !guard; x++)
    for (let z = -3; z <= 3 && !guard; z++)
      guard = wildMonstersInChunk(w, x, z, 0).find((m) => Number(m.id.split(':')[1]) < 100);
  if (!guard) throw new Error('missing guard');
  const [cx, cz] = guard.id.split(':')[0]!.split(',').map(Number);
  expect(wildMonstersInChunk(w, cx!, cz!, 1).some((m) => m.id === guard.id)).toBe(false);
  h.ctx.state.wildOccupations.set(guard.id, {
    x: guard.x,
    z: guard.z,
    radius: 24,
    startedAt: 0,
    members: [guard.id],
  });
  Object.assign(h.ctx, { wilderness: w, cities: { progress: () => 1 } });
  const rules = worldPatchContext(
    w,
    layoutCache(w),
    () => 1,
    (id) => id === guard.id,
  );
  expect(rules.wildMonsterOf(guard.id)?.id).toBe(guard.id);
  const material = new THREE.MeshBasicMaterial();
  const camps = new WildMonsterCamps(h.ctx, h.physics, new THREE.Group(), material);
  const unload = camps.add(generateWildChunk(w, cx!, cz!));
  expect(camps.group.has(guard.id)).toBe(true);
  unload();
  expect(h.ctx.state.wildOccupations.get(guard.id)!.clearedAt).toBeUndefined();
  camps.dispose();
  material.dispose();
});

it.each([false, true])(
  'roaming monsters establish and release territorial control after combat (NPC=%s)',
  (npc) => {
    const h = headless();
    const w = createWilderness(h.ctx.state.seed, [], h.ctx.state.terrainVersion);
    const progress = (id: string) => savedProgress(h.ctx.state, id);
    Object.assign(h.ctx, { wilderness: w, cities: { progress } });
    const rules = worldPatchContext(w, layoutCache(w), progress);
    h.ctx.apply = (patch) => {
      const result = applyPatch(h.ctx.state, patch, rules);
      if (result.ok) h.ctx.events.emit('patch:applied', { patch });
      return result;
    };
    const pack = findOccupationPack(w, progress);
    const first = pack[0]!;
    // Exercise occupation by a pack that stays together during its patrol.
    vi.spyOn(Math, 'random').mockReturnValue(0.12);
    h.physics.ground = (x, z) => w.heightAt(x, z);
    h.place(first.x + 150, first.y, first.z + 150);
    const material = new THREE.MeshBasicMaterial();
    const camps = new WildMonsterCamps(h.ctx, h.physics, new THREE.Group(), material);
    camps.group.nav = null;
    for (const m of pack) camps['spawn'](m, 'test');
    const initial = camps.group.living().map((p) => p.clone());
    h.run(59, (dt) => camps.update(dt));
    expect(h.ctx.state.wildOccupations.size).toBe(0);
    expect(camps.group.living().some((p, i) => p.distanceTo(initial[i]!) > 1)).toBe(true);
    h.run(22, (dt) => camps.update(dt));
    expect(h.ctx.state.wildOccupations.size).toBe(1);
    expect(shared.uWildOccupationCount.value).toBe(1);
    expect(shared.uWildOccupations.value[0]!.w).toBe(1);
    // Unloading figures does not clear an occupation or pay rewards.
    camps.group.clear('test');
    h.run(1, (dt) => camps.update(dt));
    expect(shared.uWildOccupations.value[0]!.w).toBe(1);
    for (const m of pack) camps['spawn'](m, 'test');
    const targets = npc
      ? [...npcBattles(h.ctx).enemies]
      : camps.group.inArc(
          new THREE.Vector3(first.x, first.y + 1, first.z + 30),
          new THREE.Vector3(0, 0, -1),
          100,
          Math.PI,
        );
    const from = new THREE.Vector3(first.x, first.y, first.z);
    for (const target of targets.slice(0, 2)) target.damage(10000, from);
    h.run(1, (dt) => camps.update(dt));
    expect([...h.ctx.state.wildOccupations.values()][0]!.clearedAt).toBeUndefined();
    targets[2]!.damage(10000, from);
    h.run(4, (dt) => camps.update(dt));
    const a = [...h.ctx.state.wildOccupations.values()][0]!;
    expect(occupationAmount(a, h.ctx.state.clock)).toBeCloseTo(0.5);
    h.run(4.1, (dt) => camps.update(dt));
    expect(shared.uWildOccupationCount.value).toBe(0);
    expect(h.ctx.state.hunted.size).toBe(3);
    expect(h.count('monster:died')).toBe(npc ? 0 : 3);
    camps.dispose();
    material.dispose();
  },
  15000,
);
