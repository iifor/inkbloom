// The world's layers follow from one another: water makes the land around it damp, damp land
// grows trees and fields, and people settle and build roads where it does (terrain v10).
import { describe, expect, it } from 'vitest';
import { createWilderness, type Wilderness } from '@/world/wilderness/generator';
import { CHARTS } from '@/world/planet/surface';
import { coastalGate } from '@/world/planet/waypoints';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { farmsteadInChunk } from '@/world/wilderness/farmsteads';
import { createSettlementLinks } from '@/world/wilderness/settlement-links';
import { createWeather } from '@/world/climate/weather';
import { evergreenness, grassCoverAt } from '@/world/climate/calendar';
import { fishSpeciesAt } from '@/world/wilderness/fish';
import { townSubtitle } from '@/world/wilderness/place-names';
import { WATER_LEVEL } from '@/world/wilderness/water-level';
import { habitatAnimals } from '@/world/wilderness/ambient-life';
import { isWarmCoast } from '@/world/wilderness/ecology-rules';
import { REGIONAL_WILD_MODELS, regionalModelKey } from '@/world/wilderness/wild-monsters';
import { townLayout } from '@/world/city/layout';
import { villageFields } from '@/world/city/fields';
import { villageActivities } from '@/world/city/resident-sites';
import { villageOutline } from '@/world/city/outline';
import { buildCity, type ColliderSink } from '@/systems/city/build-city';
import { color } from '@/content/palette';
import { seasNear } from '@/world/wilderness/groves';
import { sourcesInChunk } from '@/world/wilderness/sources';
import { SCENERY_TYPES } from '@/content/scenery';
import { pathsOf } from '@/world/wilderness/paths';
import { addBridgeColliders, appendPathsSteps } from '@/systems/wilderness/build-paths';
import { GeometryBuilder } from '@/engine/render/geometry-builder';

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

  it('keeps out-of-theme monsters out of wild pools and caps cross-region wanderers near 2%', () => {
    const w = createWilderness(4242);
    const r = desertRiver(w);
    const desertPool = new Set<string>(REGIONAL_WILD_MODELS.desert);
    let native = 0;
    const total = 400;
    for (let i = 0; i < total; i++) {
      const key = regionalModelKey(w, r.x + 500, desert.z, 2, i);
      expect(key).not.toMatch(/^(dinosaurs|cyber|outbreak)\//);
      expect(key).not.toBe('big/Dino');
      expect(key).not.toBe('cube/Zombie');
      if (desertPool.has(key)) native++;
    }
    expect(native / total).toBeGreaterThan(0.95);
  });

  it('keeps penguins off warm tropical shores and shells off inland freshwater outside spawn', () => {
    const w = createWilderness(4242);
    const gate = coastalGate(w)!;
    let warmWaterChunks = 0;
    let tropicalPenguins = 0;
    const cx0 = Math.floor(gate.x / 128),
      cz0 = Math.floor(gate.z / 128);
    for (let dx = -4; dx <= 4 && warmWaterChunks < 8; dx++) {
      for (let dz = -4; dz <= 4 && warmWaterChunks < 8; dz++) {
        const cx = cx0 + dx,
          cz = cz0 + dz;
        const x = (cx + 0.5) * 128,
          z = (cz + 0.5) * 128;
        if (!isWarmCoast(w, x, z)) continue;
        const chunk = generateWildChunk(w, cx, cz);
        if (!chunk.hasWater) continue;
        warmWaterChunks++;
        tropicalPenguins += habitatAnimals(w, chunk).filter((s) => s.kind === 'penguin').length;
      }
    }
    expect(warmWaterChunks).toBeGreaterThan(0);
    expect(tropicalPenguins).toBe(0);

    let inlandShells = 0;
    for (let cx = 2; cx <= 10; cx++) {
      for (let cz = 2; cz <= 10; cz++) {
        inlandShells += sourcesInChunk(w, cx, cz).filter((s) => SCENERY_TYPES[s.kind]?.key === 'shells').length;
      }
    }
    expect(inlandShells).toBeLessThanOrEqual(2);
  });

  it('keeps flower seas off snowy alpine heights', () => {
    const w = createWilderness(4242);
    const mountains = CHARTS[1];
    const seas = seasNear(w, mountains.x, mountains.z, 2500);
    for (const s of seas) {
      expect(w.climate(s.x, s.z).aridity ?? 0).toBeLessThan(0.45);
      expect(w.heightAt(s.x, s.z)).toBeLessThan(80);
    }
  });

  it('adapts desert towns: omits lush dry-sand crops/decor and preserves oasis palms from woodcutters', () => {
    const w = createWilderness(4242);
    const gx0 = Math.round(desert.x / CELL),
      gz0 = Math.round(desert.z / CELL);
    let desertTown = null;
    for (let gx = gx0 - 6; gx <= gx0 + 6 && !desertTown; gx++) {
      for (let gz = gz0 - 6; gz <= gz0 + 6 && !desertTown; gz++) {
        const e = w.entranceInCell(gx, gz);
        if (e && w.planet!.dryClimate(e.x, e.z) > 0.5) desertTown = e;
      }
    }
    expect(desertTown).not.toBeNull();
    const arid = townLayout(desertTown!, w);
    expect(arid.arid).toBe(true);
    expect(arid.climate).toBe('desert');
    // Oasis palm trees must never be assigned as woodcutter chopping targets.
    const palmTrees = arid.trees.filter((t) => t.kind === 'palm');
    const area = villageActivities(arid, w);
    for (const palm of palmTrees) {
      expect(
        area.sites.woodcutter.some((s) => Math.abs(s.x - (palm.x + 1.6)) < 0.01 && Math.abs(s.z - palm.z) < 0.01),
      ).toBe(false);
    }
    // Any desert village field must sit near water or on oasis grass, never on bare dry sand.
    for (const f of villageFields(arid)) {
      const cx = Math.floor((f.x - arid.ox) / arid.cell);
      const cz = Math.floor((f.z - arid.oz) / arid.cell);
      const gIdx = arid.groundOf[cz * arid.n + cx]!;
      let nearWater = gIdx >= 0 && arid.surfaces[gIdx]?.color === color('grass');
      for (let dz = -7; !nearWater && dz <= 7; dz++)
        for (let dx = -7; !nearWater && dx <= 7; dx++) {
          const ix = cx + dx, iz = cz + dz;
          if (ix >= 0 && iz >= 0 && ix < arid.n && iz < arid.n && arid.water[iz * arid.n + ix]) nearWater = true;
        }
      expect(nearWater).toBe(true);
    }
    // Arid town geometry has fewer decoration vertices than an identical temperate layout (no ivy/flower boxes/dry shrubs).
    const temperate = { ...arid, arid: undefined, climate: undefined };
    const sink: ColliderSink = { addBox: () => {} };
    const countVerts = (tiles: ReturnType<typeof buildCity>) =>
      tiles.reduce((sum, t) => {
        const g = t.full.build();
        const n = g.getAttribute('position').count;
        g.dispose();
        return sum + n;
      }, 0);
    expect(countVerts(buildCity(arid, sink))).toBeLessThan(countVerts(buildCity(temperate, sink)));
  });

  it('v11 hard-binds desert towns to water, supports twin-bank riverside & non-square forms, and drops desert/coastal cathedrals', () => {
    const w = createWilderness(4242);
    expect(w.terrainVersion).toBe(11);
    const gx0 = Math.round(desert.x / CELL),
      gz0 = Math.round(desert.z / CELL);
    let desertTowns = 0;
    let twinBankTowns = 0;
    const forms = new Set<string>();
    for (let gx = gx0 - 12; gx <= gx0 + 12; gx++) {
      for (let gz = gz0 - 12; gz <= gz0 + 12; gz++) {
        const e = w.entranceInCell(gx, gz);
        if (!e || w.planet!.region(e.x, e.z)?.name !== '赭泉') continue;
        desertTowns++;
        // Hard-bound to water: either straddling the river (0) or hugging its bank (<=45 m).
        expect(w.waterDistance(e.x, e.z, 2000) - e.size / 2).toBeLessThanOrEqual(45);
        const layout = townLayout(e, w);
        expect(layout.shaped).toBe(true);
        expect(layout.cathedral ?? null).toBeNull();
        if (layout.form) forms.add(layout.form);
        if (layout.form === 'riverside') {
          // Verify houses sit on BOTH banks of the river crossing the town.
          let sumWx = 0,
            wCount = 0;
          for (let i = 0; i < layout.water.length; i++) {
            if (!layout.water[i]) continue;
            sumWx += layout.ox + ((i % layout.n) + 0.5) * layout.cell;
            wCount++;
          }
          const riverX = sumWx / Math.max(1, wCount);
          const west = layout.buildings.filter((b) => b.x < riverX - 4).length;
          const east = layout.buildings.filter((b) => b.x > riverX + 4).length;
          if (west > 0 && east > 0) twinBankTowns++;
          // Tight non-square organic enclosure hugs houses rather than wrapping a uniform square.
          const { radii } = villageOutline(layout);
          const minR = Math.min(...radii);
          const maxR = Math.max(...radii);
          expect(maxR / Math.max(1, minR)).toBeGreaterThan(1.25);
        }
      }
    }
    expect(desertTowns).toBeGreaterThan(5);
    expect(twinBankTowns).toBeGreaterThan(0);
    expect(forms.size).toBeGreaterThanOrEqual(1);

    // Coastal archipelago v11 towns also omit European Gothic cathedrals.
    const coast = CHARTS[2];
    const cgx0 = Math.round(coast.x / CELL),
      cgz0 = Math.round(coast.z / CELL);
    let coastalChecked = 0;
    for (let gx = cgx0 - 8; gx <= cgx0 + 8 && coastalChecked < 4; gx++) {
      for (let gz = cgz0 - 8; gz <= cgz0 + 8 && coastalChecked < 4; gz++) {
        const e = w.entranceInCell(gx, gz);
        if (!e || w.planet!.region(e.x, e.z)?.name !== '落灯') continue;
        coastalChecked++;
        expect(townLayout(e, w).cathedral ?? null).toBeNull();
      }
    }
    expect(coastalChecked).toBeGreaterThan(0);
  });

  it('v11 supports north-south bridges across east-west waterways with geometry and colliders', () => {
    const base = createWilderness(4242);
    // Synthetic v11 land with a straight east-west river at z = 256 (deep channel z in 248..264)
    // and two towns aligned north-south across it.
    const ewRiver = (x: number, z: number) => {
      const d = Math.abs(z - 256);
      if (d < 8) return WATER_LEVEL - 2.2;
      if (d < 14) return WATER_LEVEL - 0.6 + ((d - 8) / 6) * 2.4;
      return WATER_LEVEL + 2.2 + 0.0001 * Math.sin(x);
    };
    const north = {
      cityId: 'c0_0',
      x: 128,
      z: 96,
      y: WATER_LEVEL + 2.2,
      ox: 64,
      oz: 32,
      size: 128,
      seed: 101,
      chunks: 1,
      gate: 'pz' as const,
    };
    const south = {
      cityId: 'c0_1',
      x: 128,
      z: 416,
      y: WATER_LEVEL + 2.2,
      ox: 64,
      oz: 352,
      size: 128,
      seed: 202,
      chunks: 1,
      gate: 'nz' as const,
    };
    const mock = {
      ...base,
      terrainVersion: 11 as const,
      planet: undefined,
      heightAt: ewRiver,
      terrainHeightAt: ewRiver,
      entranceInCell: (gx: number, gz: number) => (gx === 0 && gz === 0 ? north : gx === 0 && gz === 1 ? south : null),
      entrancesNear: () => [north, south],
      townAt: () => null,
    };
    const trails = pathsOf(mock).trailsNear(0, 0, 256, 512);
    const nsBridge = trails.flatMap((t) => t.bridges).find((b) => b.axis === 'z');
    expect(nsBridge).toBeDefined();
    expect(nsBridge!.z0!).toBeLessThan(248);
    expect(nsBridge!.z1!).toBeGreaterThan(264);
    expect(pathsOf(mock).bridgeAt(nsBridge!.x!, 256)).toEqual(nsBridge);
    // Geometry & colliders build cleanly for north-south bridges.
    const g = new GeometryBuilder();
    const boxes: unknown[] = [];
    const fakeChunk = {
      cx: 0,
      cz: 2,
      x0: 0,
      z0: 256,
      n: 32,
      cell: 4,
      heights: new Float32Array(32 * 32),
      biomes: new Uint8Array(32 * 32),
      trees: [],
      groundProps: [],
      hasWater: true,
      sources: [],
      ruins: [],
      trails: [],
      bridges: [nsBridge!],
      springs: [],
      lookouts: [],
      farmstead: null,
    };
    for (const _ of appendPathsSteps(fakeChunk, mock, g)) {
      /* drain */
    }
    addBridgeColliders(fakeChunk, mock, { addBox: (...args) => boxes.push(args) }, 'test');
    const built = g.build();
    expect(built.getAttribute('position').count).toBeGreaterThan(100);
    expect(boxes.length).toBeGreaterThan(3);
    built.dispose();
  });
});
