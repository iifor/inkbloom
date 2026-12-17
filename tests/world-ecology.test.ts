// The world's layers follow from one another: water makes the land around it damp, damp land
// grows trees and fields, and people settle and build roads where it does (terrain v10).
import { describe, expect, it } from 'vitest';
import { createWilderness, type Wilderness } from '@/world/wilderness/generator';
import { CHARTS } from '@/world/planet/surface';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { farmsteadInChunk } from '@/world/wilderness/farmsteads';
import { createSettlementLinks } from '@/world/wilderness/settlement-links';
import { createWeather } from '@/world/climate/weather';
import { evergreenness, grassCoverAt } from '@/world/climate/calendar';
import { fishSpeciesAt } from '@/world/wilderness/fish';
import { townSubtitle } from '@/world/wilderness/place-names';
import { WATER_LEVEL } from '@/world/wilderness/water-level';

const CELL = 896;
const desert = CHARTS[3];

/** A desert river section well inland. */
function desertRiver(w: Wilderness) {
  for (let lane = -12; lane <= 12; lane++) {
    const r = w.riverAt(lane, desert.z);
    if (r.half > 0 && w.planet!.shore(r.x, desert.z) > 3000) return r;
  }
  throw new Error('no desert river');
}

function treesBy(w: Wilderness, x: number, z: number, reach: number) {
  let near = 0;
  for (let cx = Math.floor((x - 200) / 128); cx <= Math.floor((x + 200) / 128); cx++)
    for (let cz = Math.floor((z - 256) / 128); cz < Math.floor((z + 256) / 128); cz++)
      for (const t of generateWildChunk(w, cx, cz).trees) if (w.waterDistance(t.x, t.z, reach + 1) <= reach) near++;
  return near;
}

describe('water shapes the land round it', () => {
  it('measures the distance to rivers, lakes and side streams, but not the sea', () => {
    const w = createWilderness(4242);
    const r = desertRiver(w);
    expect(w.waterDistance(r.x, desert.z, 300)).toBe(0);
    expect(w.waterDistance(r.x + r.half + 40, desert.z, 300)).toBeCloseTo(40, 0);
    expect(w.waterDistance(r.x + r.half + 400, desert.z, 300)).toBe(300);
  });

  it('gives a desert river a palm belt where older worlds had bare sand', () => {
    const now = createWilderness(4242);
    const older = createWilderness(4242, [], 9);
    const r = desertRiver(now);
    const trees = treesBy(now, r.x, desert.z, 40);
    expect(trees).toBeGreaterThan(5 * Math.max(1, treesBy(older, r.x, desert.z, 40)));
  });

  it('farms the damp corridor and never the dunes', () => {
    const w = createWilderness(4242);
    let farms = 0;
    for (let gx = -6; gx <= 6; gx++)
      for (let gz = -6; gz <= 6; gz++) {
        const cx = Math.floor((desert.x + gx * CELL) / 128),
          cz = Math.floor((desert.z + gz * CELL) / 128);
        for (let i = 0; i < 7; i++)
          for (let k = 0; k < 7; k++) {
            const f = farmsteadInChunk(w, cx + i, cz + k, []);
            if (!f) continue;
            farms++;
            expect(w.climate(f.x, f.z).aridity ?? 0).toBeLessThan(0.45);
          }
      }
    expect(farms).toBeGreaterThan(0);
  });

  it('puts every desert town by water and links each to a neighbour', () => {
    const w = createWilderness(4242);
    const links = createSettlementLinks(w);
    let towns = 0;
    const gx0 = Math.round(desert.x / CELL),
      gz0 = Math.round(desert.z / CELL);
    for (let gx = gx0 - 12; gx <= gx0 + 12; gx++)
      for (let gz = gz0 - 12; gz <= gz0 + 12; gz++) {
        const e = w.entranceInCell(gx, gz);
        if (!e || w.planet!.region(e.x, e.z)?.name !== '赭泉') continue;
        towns++;
        // (the rare 0.8% dune outpost aside)
        expect(w.waterDistance(e.x, e.z, 2000) - e.size / 2).toBeLessThan(160);
        if (w.entrancesNear(e.x, e.z, 2).length > 1) expect(links(e).length).toBeGreaterThan(0);
      }
    expect(towns).toBeGreaterThan(5);
  });

  it('keeps older worlds as they were', () => {
    const older = createWilderness(4242, [], 9);
    const r = desertRiver(older);
    expect(older.climate(r.x + r.half + 2, desert.z).aridity).toBeCloseTo(0.28, 1);
  });
});

describe('climate shapes weather, fish, seasons and names', () => {
  it('rarely rains or clouds over in the desert', () => {
    const w = createWilderness(4242);
    const at = createWeather(w);
    const r = desertRiver(w);
    let rain = 0,
      cloud = 0,
      wetRain = 0;
    for (let t = 3000; t < 3000 + 600 * 400; t += 400) {
      const s = at(t, r.x + 600, desert.z);
      if (s.precip > 0.05) rain++;
      if (s.cloud > 0.5) cloud++;
      if (at(t, 6000, 6000).precip > 0.05) wetRain++;
    }
    expect(rain / 600).toBeLessThan(0.05);
    expect(cloud / 600).toBeLessThan(0.25);
    expect(wetRain).toBeGreaterThan(5 * rain);
  });

  it('raises morning mist off rivers in the open regions, not only round spawn', () => {
    const w = createWilderness(4242);
    const at = createWeather(w);
    const lane = Math.round((6000 - 126) / 720);
    const r = w.riverAt(lane, 6000);
    let byWater = 0,
      inland = 0;
    for (let t = 3000; t < 3000 + 2000 * 97; t += 97) {
      byWater += at(t, r.x, 6000).fog;
      inland += at(t, r.x + 330, 6000).fog;
    }
    expect(byWater).toBeGreaterThan(inland * 1.1);
  });

  it('keeps cold-water trout out of desert rivers', () => {
    const w = createWilderness(4242);
    const r = desertRiver(w);
    const deep = { ...w, heightAt: () => WATER_LEVEL - 3 };
    let trout = 0;
    for (let z = desert.z; z < desert.z + 4000; z += 8) if (fishSpeciesAt(deep, r.x, z).key === 'trout') trout++;
    expect(trout / 500).toBeLessThan(0.08);
  });

  it('keeps tropical and desert plants green through the winter', () => {
    const winter = 0.875;
    expect(grassCoverAt(winter)).toBe(0);
    expect(grassCoverAt(winter, evergreenness(1, 0))).toBe(1);
    expect(grassCoverAt(winter, evergreenness(0, 1))).toBeGreaterThan(0.7);
  });

  it('names a town for where it stands, not for its continent', () => {
    const w = createWilderness(4242);
    const chart = CHARTS[2];
    let checked = 0;
    for (let gx = -8; gx <= 8 && checked < 6; gx++)
      for (let gz = -8; gz <= 8 && checked < 6; gz++) {
        const e = w.entranceInCell(Math.round(chart.x / CELL) + gx, Math.round(chart.z / CELL) + gz);
        if (!e || w.planet!.shore(e.x, e.z) < 2000) continue;
        const region = w.planet!.region(e.x, e.z)?.name;
        if (region !== '落灯') continue;
        checked++;
        expect(townSubtitle(w, e, true, false)).not.toMatch(/渔|港|岛村|潮汐/);
      }
    expect(checked).toBeGreaterThan(0);
  });
});
