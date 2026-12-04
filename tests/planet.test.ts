import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PlayerSystem } from '@/systems/player/player';
import { headless } from './support/headless';
import { TUNING } from '@/content/tuning';
import { defaultLook } from '@/content/characters';
import { CHARTS, chartAt, PlanetSurface, PLANET_CIRCUMFERENCE } from '@/world/planet/surface';
import { planetLabels, PlanetGeography } from '@/world/planet/geography';
import { createWorldState, deserializeWorld, serializeWorld } from '@/world/state';
import { createWilderness, riverbedMeadow, WATER_LEVEL } from '@/world/wilderness/generator';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { WorldHost } from '@/world/net/host';
import { parseClientMessage, type Motion } from '@/world/net/protocol';

describe('the 4,000 km planet', () => {
  const globe = new PlanetSurface();
  it.each([0, Math.PI / 2, 0.713])(
    'returns to the starting point and heading on a great circle at %f',
    (angle) => {
      let p = { x: 0, z: 0 },
        heading = angle;
      const charts = new Set<number>();
      for (let i = 0; i < 4000; i++) {
        const next = globe.advance(p.x, p.z, 1000 * Math.sin(heading), 1000 * Math.cos(heading));
        const delta = globe.offset(p, next);
        expect(Math.hypot(delta.x, delta.z)).toBeCloseTo(1000, 5);
        expect(globe.valid(next.x, next.z)).toBe(true);
        charts.add(chartAt(next.x, next.z));
        if (i === 1999) {
          const antipode = globe.offset({ x: 0, z: 0 }, next);
          expect(Math.hypot(antipode.x, antipode.z)).toBeCloseTo(2_000_000, 3);
        }
        p = next;
        heading += next.turn;
      }
      expect(charts.size).toBeGreaterThanOrEqual(4);
      expect(Math.hypot(p.x, p.z)).toBeLessThan(0.001);
      expect(Math.cos(heading - angle)).toBeCloseTo(1, 10);
    },
  );
  it('has one ocean across chart edges and corners, including adjoining streamed chunks', () => {
    const w = createWilderness(4242),
      planet = w.planet!;
    for (const normal of [
      { x: 1, y: 0, z: 1 },
      { x: -1, y: 1, z: 1 },
      { x: 0, y: -1, z: -1 },
    ]) {
      const mag = Math.hypot(normal.x, normal.y, normal.z);
      const n = { x: normal.x / mag, y: normal.y / mag, z: normal.z / mag };
      for (const [i, c] of CHARTS.entries()) {
        if (c.n.x * normal.x + c.n.y * normal.y + c.n.z * normal.z !== 1) continue;
        const p = planet.project(n, i);
        expect(w.heightAt(p.x, p.z)).toBeCloseTo(WATER_LEVEL - 48);
        const chunk = generateWildChunk(w, Math.floor(p.x / 128), Math.floor(p.z / 128));
        expect(chunk.hasWater).toBe(true);
        expect(chunk.trails.length + chunk.trees.length + chunk.ruins.length + chunk.sources.length).toBe(0);
        expect(w.entrancesNear(p.x, p.z)).toHaveLength(0);
      }
    }
  });
  it('flies across a chart edge at normal sprint speed and caps ascent above sea level', () => {
    const h = headless();
    const world = createWilderness(4242);
    Object.assign(h.ctx, { wilderness: world, renderer: { camera: new THREE.PerspectiveCamera() } });
    Object.assign(h.ctx.input, { takeLook: () => ({ yaw: 0, pitch: 0 }) });
    h.ctx.scenes.active.physics.ground = world.heightAt;
    const player = new PlayerSystem(h.ctx);
    const start = globe.advance(0, 0, PLANET_CIRCUMFERENCE / 8 - 4, 0);
    player.teleport(new THREE.Vector3(start.x, 2, start.z), -Math.PI / 2);
    player.flying = true;
    h.held.add('forward');
    h.held.add('sprint');
    h.held.add('jump');
    try {
      for (let i = 0; i < 60; i++) player.update(1 / 60);
      const travelled = globe.offset(start, player.position);
      expect(chartAt(player.position.x, player.position.z)).not.toBe(chartAt(start.x, start.z));
      expect(travelled.x).toBeCloseTo(TUNING.player.flySpeed * 3, 4);
      expect(travelled.z).toBeCloseTo(0, 4);
      expect(player.position.y).toBeCloseTo(2 + 90, 5);
      h.held.delete('forward');
      h.run(15, (dt) => player.update(dt));
      const cruiseY = player.position.y;
      h.run(1, (dt) => player.update(dt));
      expect(player.position.y - cruiseY).toBeCloseTo(360, 5);
      h.run(20, (dt) => player.update(dt));
      expect(player.position.y - WATER_LEVEL).toBeCloseTo(10_000, 5);
      const ground = world.heightAt(64, 64);
      player.teleport(new THREE.Vector3(64, ground + 9990, 64));
      player.flying = true;
      h.run(1, (dt) => player.update(dt));
      expect(player.position.y - ground).toBeCloseTo(10_000, 5);
      h.held.delete('jump');
      h.held.delete('sprint');
      h.held.add('crouch');
      const drop = () => {
        const before = player.position.y;
        h.run(1, (dt) => player.update(dt));
        return before - player.position.y;
      };
      for (const distance of [30, 66, 102, 120]) expect(drop()).toBeCloseTo(distance, 5);
      h.held.add('jump');
      expect(drop()).toBeCloseTo(0, 5);
      h.held.delete('crouch');
      expect(drop()).toBeCloseTo(-30, 5);
      h.held.delete('jump');
      expect(drop()).toBeCloseTo(0, 5);
      h.held.add('jump');
      expect(drop()).toBeCloseTo(-30, 5);
    } finally {
      player.dispose();
    }
  });
  it('generates seeded coastlines, dry land on four continents and more sea than land', () => {
    const a = new PlanetGeography(4242),
      b = new PlanetGeography(701),
      counts = [0, 0, 0, 0, 0, 0];
    let sea = 0,
      differences = 0;
    for (let i = 0; i < 8192; i++) {
      const y = 1 - (2 * (i + 0.5)) / 8192,
        ring = Math.sqrt(1 - y * y),
        angle = i * Math.PI * (3 - Math.sqrt(5));
      const p = a.project({ x: ring * Math.cos(angle), y, z: ring * Math.sin(angle) });
      const land = a.shore(p.x, p.z) > 0;
      if (land) counts[chartAt(p.x, p.z)]!++;
      else sea++;
      if (land !== b.shore(p.x, p.z) > 0) differences++;
    }
    expect(counts.slice(0, 4).every((n) => n > 100)).toBe(true);
    expect(counts.slice(4)).toEqual([0, 0]);
    expect(sea / 8192).toBeGreaterThan(0.5);
    expect(sea / 8192).toBeLessThan(0.85);
    expect(differences).toBeGreaterThan(80);
    const w = createWilderness(4242);
    expect(w.heightAt(64, 64)).toBeGreaterThan(WATER_LEVEL);
    expect(w.entranceInCell(0, 0)).toBeTruthy();
    expect(w.heightAt(160, -8000)).toBeLessThan(WATER_LEVEL);
  });
  it('grades the inlet from shallow water across exposed sand into inland vegetation', () => {
    const w = createWilderness(4242);
    const z = -9100;
    const shore = (x: number) => w.planet!.shore(x, z);
    let edge = 0;
    while (edge > -2000 && shore(edge) < 0) edge -= 2;
    expect(shore(edge)).toBeGreaterThanOrEqual(0);
    const sand = w.climate(edge - 80, z);
    expect(sand.beachCover).toBe(1);
    expect(riverbedMeadow(sand)).toBe(0);
    expect(w.heightAt(edge - 80, z)).toBeGreaterThan(WATER_LEVEL);
    const transition = Array.from({ length: 40 }, (_, i) => w.climate(edge - 80 - 5 * i, z).beachCover ?? 0);
    expect(transition.some((cover) => cover > 0 && cover < 1)).toBe(true);
    expect(transition.at(-1)).toBe(0);
    const shelf = w.heightAt(edge + 200, z);
    expect(shelf).toBeGreaterThan(WATER_LEVEL - 3);
    expect(shelf).toBeLessThan(WATER_LEVEL);
  });
  it.each([42, 701, 4242])('places every atlas label in the named land or ocean for seed %i', (seed) => {
    const planet = new PlanetGeography(seed);
    const labels = planetLabels(planet);
    expect(new Set(labels.map((label) => label.name)).size).toBe(7);
    for (const label of labels) {
      const p = planet.project(label.direction);
      const isLand = planet.shore(p.x, p.z) > 0;
      expect(isLand).toBe(label.kind === 'land');
      expect(isLand ? planet.region(p.x, p.z)?.name : planet.ocean(p.x, p.z)).toBe(label.name);
    }
  });
  it('persists the selected size and keeps actual pre-planet worlds planar', () => {
    const json = JSON.parse(serializeWorld(createWorldState('globe', 42)));
    expect(deserializeWorld(JSON.stringify(json)).circumference).toBe(PLANET_CIRCUMFERENCE);
    delete json.circumference;
    expect(() => deserializeWorld(JSON.stringify(json))).toThrow('周长');
    json.terrainVersion = 6;
    json.version = 15;
    const saved = deserializeWorld(JSON.stringify(json));
    expect(saved.circumference).toBeUndefined();
    const old = createWilderness(saved.seed, saved.legacyTowns, saved.terrainVersion);
    expect(old.planet).toBeUndefined();
    expect(old.rawHeightAt(CHARTS[4].x, CHARTS[4].z)).toBeGreaterThan(WATER_LEVEL);
  });
  it('shows nearby teammates across a chart seam on the viewer chart; visits retain the destination chart', () => {
    const host = new WorldHost(createWorldState('planet-net', 5));
    const before = globe.advance(0, 0, PLANET_CIRCUMFERENCE / 8 - 2, 0);
    const after = globe.advance(0, 0, PLANET_CIRCUMFERENCE / 8 + 2, 0);
    const join = (name: string, p: typeof before) => {
      const r = host.join('token-' + name, name, defaultLook('courier'));
      if (!r.ok) throw Error(r.reason);
      const m: Motion = { p: [p.x, 1, p.z], v: [1, 0, 0], f: 0, yaw: 0.3, pitch: 0 };
      expect(
        parseClientMessage(JSON.stringify({ t: 'move', ...m, scene: { kind: 'wild' }, town: null })),
      ).toBeTruthy();
      host.move(r.id, m, { kind: 'wild' }, null);
      return r.id;
    };
    const me = join('one', before),
      other = join('two', after);
    expect(chartAt(before.x, before.z)).not.toBe(chartAt(after.x, after.z));
    const [near] = host.nearby(me);
    expect(near?.id).toBe(other);
    expect(Math.hypot(near!.p[0] - before.x, near!.p[2] - before.z)).toBeLessThan(5);
    expect(host.visit(me, other, 1).target?.p).toEqual([after.x, 1, after.z]);
  });
});
