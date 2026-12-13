import { expect, it } from 'vitest';
import { Group, MeshBasicMaterial } from 'three';
import { mountCoastalGate } from '@/systems/wilderness/coastal-gate';
import type { Interactable } from '@/game/types';
import { recordFootprint } from '@/world/planet/footprints';
import { planetWaypoints, waypointVisited } from '@/world/planet/waypoints';
import { createWilderness, WATER_LEVEL } from '@/world/wilderness/generator';
import { headless } from './support/headless';

it.each([7, 42, 4242])('places discoverable dry waypoints across all four continents (seed %i)', (seed) => {
  const world = createWilderness(seed);
  const waypoints = planetWaypoints(world);
  const coastal = waypoints.find(point => point.id === 'waypoint-coastal-gate');
  expect(coastal).toBeDefined();
  expect([-155, 155].some(dx => world.planet!.shore(coastal!.x + dx, coastal!.z) < -45 &&
    world.terrainHeightAt(coastal!.x + dx, coastal!.z) < WATER_LEVEL)).toBe(true);
  expect(new Set(waypoints.map(point => point.continent)).size).toBe(4);
  expect(new Set(waypoints.map(point => point.id)).size).toBe(waypoints.length);
  expect(planetWaypoints(createWilderness(seed))).toEqual(waypoints);
  for (const point of waypoints) {
    expect(world.planet!.valid(point.x, point.z)).toBe(true);
    expect(point.y).toBeGreaterThan(WATER_LEVEL);
    expect(world.townAt(point.x, point.z, 75)).toBeNull();
    const explored = new Set<number>();
    expect(waypointVisited(world, explored, point)).toBe(false);
    recordFootprint(explored, world.planet!, point);
    expect(waypointVisited(world, explored, point)).toBe(true);
  }
});

it('places a walkable coastal platform that opens the travel picker', () => {
  const { ctx, physics, log } = headless();
  const world = createWilderness(7);
  const root = new Group();
  const material = new MeshBasicMaterial();
  let action: Interactable | undefined;
  Object.assign(ctx, {
    wilderness: world,
    interactions: { add(value: Interactable) { action = value; return () => { action = undefined; }; } },
  });
  const off = mountCoastalGate(ctx, material, root, physics);
  try {
    const site = planetWaypoints(world).find(point => point.id === 'waypoint-coastal-gate')!;
    expect(root.getObjectByName(site.id)).toBeDefined();
    expect(physics.groundBelow(site.x, site.y + 2, site.z, 4)).toBeCloseTo(site.y + 0.12);
    action!.activate();
    expect(log.at(-1)).toMatchObject({ type: 'travel:picker', payload: { from: site.id } });
  } finally {
    off();
    material.dispose();
  }
  expect(root.children).toHaveLength(0);
  expect(action).toBeUndefined();
});
