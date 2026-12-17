import { expect, it } from 'vitest';
import { generateCity, townLayout } from '@/world/city/layout';
import { createWilderness } from '@/world/wilderness/generator';
import { arenaGate, gatePosts } from '@/world/city/arena-gate';
import { ALTAR_RADIUS, travelAltar } from '@/world/city/travel-altar';
import { villageActivities } from '@/world/city/resident-sites';

it('stands a gate near the square of every village, clear of the altar and turned to the well', () => {
  const layouts = [2, 3, 4].flatMap((chunks) =>
    Array.from({ length: 8 }, (_, seed) => generateCity('x', seed, chunks, 'nz', () => 3)),
  );
  for (const seed of [7, 4242]) {
    const land = createWilderness(seed);
    for (const e of land.entrancesNear(0, 0, 2)) layouts.push(townLayout(e, land));
  }
  let missing = 0;
  for (const l of layouts) {
    const gate = arenaGate(l);
    if (!gate) {
      missing++;
      continue;
    }
    const altar = travelAltar(l);
    for (const p of gatePosts(gate)) {
      if (altar) expect(Math.hypot(p.x - altar.x, p.z - altar.z)).toBeGreaterThan(ALTAR_RADIUS + 0.75);
      expect(Math.hypot(p.x - l.square.x, p.z - l.square.z)).toBeGreaterThan(5);
    }
    const ahead = { x: gate.x + Math.sin(gate.yaw) * 2, z: gate.z + Math.cos(gate.yaw) * 2 };
    expect(Math.hypot(ahead.x - l.square.x, ahead.z - l.square.z)).toBeLessThan(
      Math.hypot(gate.x - l.square.x, gate.z - l.square.z) - 1.9,
    );
  }
  expect(layouts.length).toBeGreaterThan(28);
  expect(missing).toBe(0);
}, 60_000);

it('leaves the way through the gate open to residents', () => {
  const l = generateCity('x', 3, 3, 'nz', () => 3);
  const gate = arenaGate(l)!;
  const { grid } = villageActivities(l);
  const half = grid.cell / 2;
  const cell = (v: number, o: number) => Math.floor((v - o) / grid.cell);
  expect(grid.walkable(cell(gate.x, l.ox), cell(gate.z, l.oz))).toBe(true);
  // residents walk from cell centre to cell centre: none of those touches a post
  for (const p of gatePosts(gate))
    for (const dx of [-1, 0, 1])
      for (const dz of [-1, 0, 1]) {
        const ix = cell(p.x, l.ox) + dx;
        const iz = cell(p.z, l.oz) + dz;
        if (!grid.walkable(ix, iz)) continue;
        const x = l.ox + ix * grid.cell + half;
        const z = l.oz + iz * grid.cell + half;
        expect(Math.max(Math.abs(x - p.x), Math.abs(z - p.z))).toBeGreaterThan(0.6);
      }
});
