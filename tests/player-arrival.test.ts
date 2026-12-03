import { expect, it } from 'vitest';
import { Vector3 } from 'three';
import { PhysicsWorld, makeBody } from '@/engine/physics/world';
import { groundedArrival } from '@/world/player-arrival';
import { WATER_LEVEL } from '@/world/wilderness/generator';

it('lands a high-altitude save immediately without accumulating a damaging fall', () => {
  const physics = new PhysicsWorld();
  physics.ground = () => 12;
  const saved = new Vector3(8, 300, 9);
  const body = makeBody(groundedArrival(physics, saved), 0.35, 1.8);
  expect(body.pos.y).toBeCloseTo(12.02);
  expect(saved.y).toBe(300);
  for (let i = 0; i < 60; i++) {
    body.vel.y -= 22 / 60;
    physics.moveBody(body, 1 / 60);
    expect(Math.abs(body.landVel)).toBeLessThan(2);
  }
  expect(body.onGround).toBe(true);
});

it('keeps saved bridge and indoor floors rather than snapping below them or onto roofs', () => {
  const physics = new PhysicsWorld();
  physics.ground = () => 10;
  physics.addBox('floor', { x: -2, y: 13, z: -2 }, { x: 2, y: 14, z: 2 });
  physics.addBox('roof', { x: -2, y: 18, z: -2 }, { x: 2, y: 19, z: 2 });
  expect(groundedArrival(physics, new Vector3(0, 14.05, 0)).y).toBeCloseTo(14.02);
  expect(groundedArrival(physics, new Vector3(0, 300, 0)).y).toBeCloseTo(19.02);
});

it('recovers below-ground saves and starts over water at the surface', () => {
  const physics = new PhysicsWorld();
  physics.ground = () => 20;
  expect(groundedArrival(physics, new Vector3(0, -30, 0)).y).toBeCloseTo(20.02);
  physics.ground = () => WATER_LEVEL - 10;
  expect(groundedArrival(physics, new Vector3(0, 300, 0)).y).toBeCloseTo(WATER_LEVEL + 0.02);
});
