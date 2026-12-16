import { describe, expect, it } from 'vitest';
import { TUNING } from '@/content/tuning';
import { PhysicsWorld } from '@/engine/physics/world';
import { landingFor } from '@/systems/dungeon/trail';
import { finishSteps } from '@/world/math/steps';
import { isDesert, waterKindAt } from '@/world/wilderness/ecology-rules';
import { createWilderness, WATER_LEVEL } from '@/world/wilderness/generator';
import { isDeepWell, RealmAtlas, type RealmSite } from '@/world/wilderness/realm-sites';
import { ruinInCell } from '@/world/wilderness/ruins';

describe('landscape entrances', () => {
  const { chunkSize } = TUNING.world;
  const grid = TUNING.structures.ruinGrid;
  it('assigns each entrance to a single chunk and honours the local terrain', () => {
    const w = createWilderness(42),
      atlas = new RealmAtlas(w);
    const kinds = new Set<number>();
    for (let gx = -4; gx <= 4; gx++)
      for (let gz = -4; gz <= 4; gz++) {
        const site = finishSteps(atlas.cell(gx, gz));
        const owners = [];
        for (let i = 0; i < grid; i++)
          for (let j = 0; j < grid; j++) {
            const mounted = finishSteps(atlas.chunk(grid * gx + i, grid * gz + j));
            if (mounted) owners.push(mounted);
          }
        expect(owners).toEqual(site ? [site] : []);
        if (!site) continue;
        kinds.add(site.variant);
        const { x, z } = site,
          y = w.terrainHeightAt(x, z);
        expect(y).toBeGreaterThan(WATER_LEVEL);
        const nearby = [
          [x + 24, z],
          [x - 24, z],
          [x, z + 24],
          [x, z - 24],
        ] as const;
        if (site.variant === 2) {
          expect(isDesert(w, x, z)).toBe(false);
          expect(waterKindAt(w, x, z)).toBe('fresh');
          expect(
            nearby.some(
              ([u, v]) => w.terrainHeightAt(u, v) < WATER_LEVEL - 0.18 && waterKindAt(w, u, v) === 'fresh',
            ),
          ).toBe(true);
        } else if (site.variant === 0) {
          const heights = nearby.map(([u, v]) => w.terrainHeightAt(u, v));
          expect(Math.max(y, ...heights) - Math.min(y, ...heights)).toBeGreaterThan(3.4);
        } else if (site.ruinId) {
          expect(ruinInCell(w, gx, gz)).toMatchObject({ id: site.ruinId, x, z });
        } else {
          expect(isDesert(w, x, z) || y > 16).toBe(true);
        }
      }
    expect(kinds.size).toBe(3);
  });
  it('keeps the nearest clue per theme across streaming, cancellation and blocked entrances', () => {
    const w = createWilderness(139079317),
      a = new RealmAtlas(w);
    const x = 1460686,
      z = 6154;
    const clues = () => a.clues(x, z, new Set());
    const scan = clues();
    scan.next();
    scan.return([]);
    const sites = finishSteps(clues());
    expect(new Set(sites.map((s) => s.variant)).size).toBe(3);
    const distances = sites.map((s) => Math.hypot(x - s.x, z - s.z));
    expect(distances).toEqual([...distances].sort((a, b) => a - b));
    const fresh = new RealmAtlas(w);
    const shared = fresh.clues(x, z, new Set());
    shared.next();
    for (const s of [...sites].reverse()) {
      expect(finishSteps(fresh.chunk(Math.floor(s.x / chunkSize), Math.floor(s.z / chunkSize)))).toEqual(s);
    }
    expect(finishSteps(shared)).toEqual(sites);
    const blocked = sites[0]!.id;
    const rest = finishSteps(a.clues(x, z, new Set([blocked])));
    expect(rest.some((s) => s.id === blocked)).toBe(false);
    expect(rest).toEqual(expect.arrayContaining(sites.slice(1)));
  });
  it('reserves a minority of wells for direct entry', () => {
    const wells = Array.from({ length: 4096 }, (_, i) => i).filter(isDeepWell);
    expect(wells.length).toBeGreaterThan(400);
    expect(wells.length).toBeLessThan(640);
    expect(isDeepWell(1639410910)).toBe(false);
  });
});

describe('gate footing', () => {
  const chunk = { x0: 0, z0: 0, springs: [], farmstead: null };
  const site: RealmSite = { id: '0,0', x: 64, z: 64, seed: 42, landmark: '山腰岩壁', variant: 0 };
  it('adjusts for colliders and ink wells without moving the survey point', () => {
    const p = new PhysicsWorld();
    p.ground = () => 3;
    expect(landingFor(site, chunk, p)?.toArray()).toEqual([64, 3, 64]);
    p.addBox('tree', { x: 63, y: 3, z: 63 }, { x: 65, y: 9, z: 65 });
    const shifted = landingFor(site, chunk, p)!;
    expect(Math.hypot(shifted.x - 64, shifted.z - 64)).toBeGreaterThan(2.8);
    const dry = landingFor(site, chunk, p, site)!;
    expect(Math.hypot(dry.x - 64, dry.z - 64)).toBeGreaterThanOrEqual(7);
    expect(site.x).toBe(64);
  });
  it('rejects submerged, steep or completely obstructed sites', () => {
    const p = new PhysicsWorld();
    p.ground = () => WATER_LEVEL;
    expect(landingFor(site, chunk, p)).toBeUndefined();
    p.ground = (x) => x;
    expect(landingFor(site, chunk, p)).toBeUndefined();
    p.ground = () => 0;
    p.addBox('building', { x: 40, y: 0, z: 40 }, { x: 88, y: 9, z: 88 });
    expect(landingFor(site, chunk, p)).toBeUndefined();
  });
});
