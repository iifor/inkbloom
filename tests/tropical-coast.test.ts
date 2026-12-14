import { expect, it } from 'vitest';
import { TUNING } from '@/content/tuning';
import { snowAtFeet } from '@/systems/player/footfall';
import type { GameContext } from '@/game/types';
import { alpinePack, coastalWarmth, meanTemperature, surfaceSnow, tropicalLatitude } from '@/world/climate/temperature';
import { createWeather } from '@/world/climate/weather';
import { coastalGate } from '@/world/planet/waypoints';
import { treelineAt } from '@/world/wilderness/ecology-rules';
import { createWilderness } from '@/world/wilderness/generator';

const world = createWilderness(139079317, [], 8);
const planet = world.planet!;
const ridge = { x: -537, z: -6260 };
const polar = { x: 1310192, z: -128 };

it('keeps the equatorial inlet and the ridge behind the coastal gate snow free all year', () => {
  const gate = coastalGate(world)!;
  expect(coastalWarmth(planet, gate.x, gate.z)).toBe(1);
  const { x, z } = ridge;
  const y = world.terrainHeightAt(x, z);
  const warmth = coastalWarmth(planet, x, z);
  expect(y).toBeGreaterThan(80);
  expect(warmth).toBe(1);
  expect(alpinePack(y, 0, warmth)).toBe(0);
  expect(treelineAt(world, x, z)).toBeGreaterThan(y);
  for (const season of [0.125, 0.375, 0.625, 0.875]) {
    const sea = meanTemperature(season, 0, warmth);
    expect(surfaceSnow(y, sea, 0, 0, warmth)).toBe(0);
    expect(meanTemperature(season, y, warmth)).toBeGreaterThan(5);
  }
});

it('uses rain in storms and in the precipitation history, including cold nights', () => {
  const weather = createWeather(world);
  const year = TUNING.day.length * TUNING.season.days * 4;
  let storms = 0;
  for (let i = 0; i < 112; i++) {
    const w = weather(year * i / 112, ridge.x, ridge.z);
    if (w.precip > 0.3) storms++;
    expect(w.temp).toBeGreaterThan(5);
    expect(w.snow + w.frost + w.snowCover).toBe(0);
  }
  expect(storms).toBeGreaterThan(0);
});

it('fades inland, uses spherical latitude on both hemispheres and leaves legacy worlds alone', () => {
  expect(coastalWarmth(undefined, 0, 0)).toBe(0);
  expect(coastalWarmth(planet, 0, 0)).toBe(0);
  const midway = coastalWarmth(planet, -4700, -7200);
  expect(midway).toBeGreaterThan(0.3);
  expect(midway).toBeLessThan(0.7);
  expect(tropicalLatitude(planet, 0, 210000)).toBeCloseTo(tropicalLatitude(planet, 0, -210000));
  expect(tropicalLatitude(planet, 0, 210000)).toBeGreaterThan(0);
  expect(tropicalLatitude(planet, 0, 210000)).toBeLessThan(1);
  expect(tropicalLatitude(planet, polar.x, polar.z)).toBe(0);
});

it('matches snow underfoot to the visible mountain climate, preserving the high-latitude pack', () => {
  function steps({ x, z }: { x: number; z: number }) {
    const y = world.heightAt(x, z);
    const warmth = coastalWarmth(planet, x, z);
    return snowAtFeet({
      wilderness: world,
      player: { position: { x, y, z }, waterMode: 'dry' },
      renderer: { atmosphere: { seaTemp: meanTemperature(0.375, 0, warmth), weather: { freshSnow: 0 } } },
    } as unknown as GameContext);
  }
  expect(steps(ridge)).toBe(0);
  expect(steps(polar)).toBe(1);
});
