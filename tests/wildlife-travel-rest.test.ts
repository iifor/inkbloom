import { Vector3 } from 'three';
import { expect, it } from 'vitest';
import { NpcFighter, npcBattles } from '@/systems/combat/npc-combat';
import { nearestDanger, OVERHEAD, wildlifeDangers } from '@/systems/wilderness/wildlife-danger';
import { journeyOn, TravellerRoutine } from '@/world/wilderness/travellers';
import { headless } from './support/headless';

function world() {
  const h = headless();
  Object.assign(h.ctx, { wilderness: { heightAt: () => 0 } });
  h.place(0, 0, 0);
  return h;
}

it('wildlife ignores a player flying high overhead, but not one skimming low', () => {
  const h = world();
  h.ctx.player.position.y = 305;
  expect(nearestDanger(wildlifeDangers(h.ctx), 0, 0, 30)).toBeUndefined();
  h.ctx.player.position.y = OVERHEAD - 2;
  expect(nearestDanger(wildlifeDangers(h.ctx), 0, 0, 30)?.distance).toBe(0);
});

it('ink monsters frighten wildlife from further off than a walking player, and so does a fight', () => {
  const h = world();
  h.ctx.player.position.set(500, 0, 500);
  const battles = npcBattles(h.ctx);
  let alive = true;
  const monster = { physics: h.physics, position: new Vector3(10, 0, 0), radius: 0.5, alive: () => alive, damage() {} };
  battles.enemies.add(monster);
  expect(nearestDanger(wildlifeDangers(h.ctx), 0, 0, 20)).toMatchObject({ distance: 10, danger: { fierce: true } });
  alive = false;
  expect(nearestDanger(wildlifeDangers(h.ctx), 0, 0, 20)).toBeUndefined();
  const fighter = new NpcFighter(battles, h.physics, new Vector3(0, 0, 6));
  fighter.target = { ...monster, alive: () => true };
  expect(nearestDanger(wildlifeDangers(h.ctx), 0, 0, 20)).toMatchObject({ distance: 6, danger: { fierce: false } });
  fighter.target = undefined;
  expect(nearestDanger(wildlifeDangers(h.ctx), 0, 0, 20)).toBeUndefined();
});

it('a traveller does not move on while resting, and an unloaded stretch is not counted as rest', () => {
  const trail = { id: 'test-road', pts: new Float32Array([0, 0, 0, 2000]) } as never;
  const j = journeyOn(1, trail)!;
  const routine = new TravellerRoutine(j);
  routine.rest(100, false);
  const start = routine.pose(100).distance;
  for (let t = 100.5; t <= 160; t += 0.5) routine.rest(t, true);
  expect(routine.pose(160).distance).toBeCloseTo(start, 5);
  routine.rest(160.5, false);
  routine.rest(161, false);
  expect(routine.pose(161).distance).not.toBeCloseTo(start, 1);
  const before = routine.pose(161).distance;
  routine.rest(400, true);
  expect(Math.abs(routine.pose(400).distance - before)).toBeGreaterThan(100);
});
