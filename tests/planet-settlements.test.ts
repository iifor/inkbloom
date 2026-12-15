import { expect, it } from 'vitest';
import { knownSettlements, settlementLabelY } from '@/shell/planet-settlements';
import { townLayout } from '@/world/city/layout';
import { recordFootprint } from '@/world/planet/footprints';
import { createWorldState, cityStates, deserializeWorld, serializeWorld } from '@/world/state';
import { createWilderness } from '@/world/wilderness/generator';
import { townSubtitle } from '@/world/wilderness/place-names';

it('uses personal footprints even when another player has already changed a village', () => {
  const w = createWilderness(4242);
  const town = w.entranceInCell(0, 0)!;
  const state = createWorldState('atlas', w.seed);
  const layout = townLayout(town, w);
  cityStates(state, town.cityId, layout);
  const save = state.cities.get(town.cityId)!;
  const registry = { entranceOf: () => town, byId: () => layout };
  const marks = () => knownSettlements(w.planet!, state, registry);
  expect(marks()).toEqual([]);
  recordFootprint(state.explored, w.planet!, { x: town.x + 1000, z: town.z });
  expect(marks()).toEqual([]);
  recordFootprint(state.explored, w.planet!, town);
  const direction = w.planet!.direction(town.x, town.z);
  expect(marks()).toEqual([{ name: layout.name + '\n明澜村落', kind: 'home', direction }]);
  save.peaceful = false;
  save.states.fill(1);
  expect(marks()).toEqual([{ name: layout.name + '\n玄墨聚落', kind: 'ink', direction }]);
  save.completed = true;
  save.states.fill(0);
  expect(marks()).toEqual([{ name: layout.name + '\n明澜村落 · 祭坛修过', kind: 'returned', direction }]);

  const legacy = JSON.parse(serializeWorld(state));
  legacy.version = 20;
  const reloaded = deserializeWorld(JSON.stringify(legacy));
  expect(knownSettlements(w.planet!, reloaded, registry)).toEqual(marks());
  // A layout may be uncached on reload. Avoid forcing generation or inventing a name.
  expect(knownSettlements(w.planet!, reloaded, { ...registry, byId: () => undefined })[0]?.name)
    .toBe('明澜村落 · 祭坛修过');
  delete legacy.cities[town.cityId].c;
  expect(knownSettlements(w.planet!, deserializeWorld(JSON.stringify(legacy)), registry)[0]?.kind).toBe('ink');
});

it('distinguishes the two homes and a repaired altar without changing a town’s name', () => {
  const w = createWilderness(7);
  const village = { ...w.entranceInCell(0, 0)!, chunks: 2 };
  const hub = { ...village, chunks: 4 };
  for (const town of [village, hub]) {
    const peaceful = townSubtitle(w, town, true, false);
    const returned = townSubtitle(w, town, false, true);
    expect(peaceful).toContain('明澜');
    expect(returned).toContain('明澜');
    expect(returned).not.toBe(peaceful);
    expect(townSubtitle(w, town, true, true)).toBe(peaceful);
    expect(townSubtitle(w, town, false, false)).toContain('玄墨 · 墨脉');
  }
  expect(townSubtitle(w, hub, true, false)).toContain('跨洲传送阵');
  expect(townSubtitle(w, hub, false, true)).toContain('跨洲传送阵');
  expect(townSubtitle(w, hub, false, false)).not.toContain('跨洲传送阵');
});

it('avoids the player pin, existing labels and the edge of the nearby map', () => {
  const label = { x: 50, y: 50, halfWidth: 12, halfHeight: 5 };
  const pin = { ...label, halfWidth: 3, halfHeight: 3 };
  expect(settlementLabelY(label, [])).toBe(50);
  expect(settlementLabelY(label, [], pin)).toBe(41);
  expect(settlementLabelY(label, [{ ...label, y: 41 }], pin)).toBe(59);
  expect(settlementLabelY(label, [label])).toBeUndefined();
  expect(settlementLabelY({ ...label, x: 93 }, [])).toBeUndefined();
});
