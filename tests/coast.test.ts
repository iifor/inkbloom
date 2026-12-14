import * as THREE from 'three';
import { expect, it } from 'vitest';
import { color } from '@/content/palette';
import { TUNING } from '@/content/tuning';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { SurfSurvey } from '@/engine/render/surf-survey';
import { appendBeachDrift } from '@/systems/wilderness/beach-drift';
import { LakeFlora } from '@/systems/wilderness/lake-flora';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { createWilderness, WATER_LEVEL } from '@/world/wilderness/generator';

const world = createWilderness(139079317, [], 8);
const planet = world.planet!;

it('breaks up long shore segments locally and leaves the open ocean unchanged', () => {
  const offsets = Array.from({ length: 41 }, (_, i) => {
    const z = -9180 + i * 4;
    return planet.shore(-590, z) - planet.macroShore(-590, z);
  });
  expect(Math.max(...offsets) - Math.min(...offsets)).toBeGreaterThan(6);
  const far = 1310720;
  expect(planet.shore(far, far)).toBe(planet.macroShore(far, far));
});

it('transitions from dry sand through wading depth to swimming on the actual beach mesh', () => {
  const z = -7200;
  let x = 0;
  while (x > -2000 && planet.shore(x, z) < 0) x--;
  const depth = (offshore: number) => WATER_LEVEL - world.heightAt(x + offshore, z);
  expect(world.climate(x - 12, z).beachCover).toBe(1);
  expect(depth(-12)).toBeLessThan(0);
  expect(Math.abs(depth(0))).toBeLessThan(0.08);
  expect(depth(6)).toBeGreaterThan(0.20);
  expect(depth(6)).toBeLessThan(0.70);
  expect(depth(19)).toBeGreaterThan(0.85);
  expect(depth(19)).toBeLessThan(TUNING.player.swimDepth);
  expect(depth(26)).toBeGreaterThan(TUNING.player.swimDepth);
});

it('matches the shore at mesh vertices and reuses samples across diagonal camera moves', () => {
  const survey = new SurfSurvey();
  const reference = new SurfSurvey();
  survey.update(planet, -585, -9100, 0);
  const { x, y } = survey.grid;
  const { data, width } = survey.texture.image;
  const half = (width - 1) / 2;
  const metres = THREE.DataUtils.fromHalfFloat(data[half * width + half]!);
  expect(Math.abs(metres - planet.shore(x, y))).toBeLessThan(0.05);
  const version = survey.texture.version;
  survey.update(planet, x + 2, y - 2, 0);
  expect(survey.texture.version).toBe(version);
  survey.update(planet, x + 64, y - 64, 0);
  reference.update(planet, x + 64, y - 64, 0);
  expect(data.every((v, i) => v === reference.texture.image.data[i])).toBe(true);
  survey.update(planet, x, y, 0);
  expect(THREE.DataUtils.fromHalfFloat(data[half * width + half]!)).toBe(metres);
  survey.update(planet, x + 700, y, -700);
  expect(survey.grid.z).toBe(0);
  survey.texture.dispose();
  reference.texture.dispose();
});

it('keeps freshwater reeds, sedges and lilies out of a tidal chunk', () => {
  const root = new THREE.Group();
  const flora = new LakeFlora(root);
  const chunk = generateWildChunk(world, -5, -72);
  expect(chunk.hasWater).toBe(true);
  const remove = flora.add(chunk, world);
  expect(root.children).toHaveLength(0);
  remove();
  flora.dispose();
});

it('batches repeatable shells and pebbles at ground level', () => {
  function sample() {
    const g = new GeometryBuilder();
    for (let i = 0; i < 32; i++) {
      appendBeachDrift(g, world.seed, 0, 0, 2 + 4 * i, 2, 4, () => WATER_LEVEL, 0, 1);
    }
    return g.build();
  }
  const a = sample(), b = sample();
  const positions = a.getAttribute('position').array;
  const colors = a.getAttribute('aColor').array;
  expect(colors.includes(color('cream'))).toBe(true);
  expect(colors.includes(color('stone'))).toBe(true);
  expect(positions.every((v, i) => Number.isFinite(v) && v === b.getAttribute('position').array[i])).toBe(true);
  a.computeBoundingBox();
  expect(a.boundingBox!.max.y).toBeLessThan(WATER_LEVEL + 0.15);
  a.dispose();
  b.dispose();
});
