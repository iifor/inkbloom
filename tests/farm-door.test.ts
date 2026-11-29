import * as THREE from 'three';
import { expect, it } from 'vitest';
import { makeBody } from '@/engine/physics/world';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import type { Interactable } from '@/game/types';
import { buildFarmstead } from '@/systems/wilderness/build-farmstead';
import { mountFarmDoor } from '@/systems/wilderness/farm-door';
import { headless } from './support/headless';
import { createWilderness } from '@/world/wilderness/generator';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { TUNING } from '@/content/tuning';

it.each([4, 5] as const)('walks through the farm gate and into every building on terrain %i', (version) => {
  const w = createWilderness(173, [], version);
  const yard = generateWildChunk(w, -1, -1).farmstead!;
  const h = headless();
  const { ctx, physics } = h;
  physics.ground = w.heightAt;
  const doors: Interactable[] = [];
  const root = new THREE.Group(), material = new THREE.MeshBasicMaterial();
  const unload: (() => void)[] = [];
  Object.assign(ctx, { interactions: { add(item: Interactable) {
    doors.push(item);
    return () => doors.splice(doors.indexOf(item), 1);
  } } });
  buildFarmstead(new GeometryBuilder(), w, yard,
    (min, max, data) => physics.addBox('farm', min, max, data),
    door => unload.push(mountFarmDoor(ctx, root, material, physics, 'door:' + doors.length, door)));
  for (const [index, b] of yard.buildings.entries()) {
    const gateZ = yard.z + yard.front * (yard.hd + 1.5);
    const body = makeBody(new THREE.Vector3(yard.x, w.heightAt(yard.x, gateZ), gateZ),
      TUNING.player.halfWidth, TUNING.player.height, TUNING.player.stepHeight);
    const walkTo = (x: number, z: number) => {
      for (let i = 0; i < 600; i++) {
        const dx = x - body.pos.x, dz = z - body.pos.z;
        const distance = Math.hypot(dx, dz);
        if (distance < 0.04) return;
        const speed = Math.min(3, distance * 60);
        body.vel.set(speed * dx / distance, -1, speed * dz / distance);
        physics.moveBody(body, 1 / 60);
      }
      throw new Error(`Blocked at ${body.pos.toArray()} walking to ${x}, ${z}`);
    };
    const branchZ = b.z + yard.front * (b.hd + 3);
    walkTo(yard.x, branchZ);
    walkTo(b.x, branchZ);
    walkTo(b.x, b.z + yard.front * (b.hd + 0.75));
    h.place(body.pos.x, body.pos.y, body.pos.z);
    expect(doors[index]!.label()).toBe('开门');
    doors[index]!.activate();
    expect(doors[index]!.label()).toBe('关门');
    walkTo(b.x, b.z + yard.front * (b.hd - 1.2));
    expect((body.pos.z - b.z) * yard.front).toBeLessThan(b.hd - 1);
    expect(body.pos.y).toBeCloseTo(b.base + 0.025);
    if (!b.barn) {
      const tx = b.x + b.hw - 0.74, tz = b.z + yard.front * (b.hd - 0.95);
      walkTo(tx - 0.82, body.pos.z);
      walkTo(tx - 0.82, tz);
      expect(body.pos.y).toBeCloseTo(b.base + 0.025);
      const table = physics.raycast({ x: tx, y: b.base + 1.2, z: tz }, { x: 0, y: -1, z: 0 }, 1);
      expect(table?.point.y).toBeCloseTo(b.base + 0.81);
    }
  }
  unload.forEach(off => off());
  material.dispose();
});

it.each([1, -1] as const)('walks up to, opens and crosses a raised farm door facing %s', (front) => {
  const h = headless();
  const { ctx, physics } = h;
  physics.ground = () => 0;
  const root = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial();
  const doorItems: Interactable[] = [];
  Object.assign(ctx, {
    interactions: {
      add: (it: Interactable) => {
        doorItems.push(it);
        return () => doorItems.splice(doorItems.indexOf(it), 1);
      },
    },
  });
  const unload: (() => void)[] = [];
  buildFarmstead(
    new GeometryBuilder(),
    { heightAt: () => 0 },
    {
      x: 0,
      z: 0,
      hw: 9,
      hd: 10,
      front,
      stoneWall: false,
      seed: 12,
      buildings: [
        { x: 0, z: 0, hw: 4, hd: 3, foot: -0.1, base: 0.82, height: 3.5, barn: false, residents: 2 },
      ],
    },
    (min, max, data) => physics.addBox('farm', min, max, data),
    (door) => unload.push(mountFarmDoor(ctx, root, mat, physics, 'door', door)),
  );
  const body = makeBody(new THREE.Vector3(0, 0.02, 5.8 * front), 0.35, 1.8, 0.55);
  const walk = (dir: number, frames: number) => {
    for (let i = 0; i < frames; i++) {
      body.vel.set(0, -0.5, dir * front * 3);
      physics.moveBody(body, 1 / 60);
    }
    h.place(body.pos.x, body.pos.y, body.pos.z);
  };
  const door = doorItems[0]!;
  walk(-1, 90);
  expect(body.pos.y).toBeCloseTo(0.82);
  expect(body.pos.z * front).toBeGreaterThan(3.35);
  expect(door.label()).toBe('开门');
  door.activate();
  expect(door.label()).toBe('关门');
  walk(-1, 36);
  expect(body.pos.y).toBeCloseTo(0.845);
  expect(body.pos.z * front).toBeLessThan(2.3);
  walk(1, 65);
  expect(body.pos.z * front).toBeGreaterThan(4);
  h.place(0, 0.8, front * 3.75);
  door.activate();
  expect(door.label()).toBe('开门');
  h.place(0, 0.82, front * 2.42);
  door.activate();
  expect(door.label()).toBe('关门');
  // The leaf swung outside. A person in its arc blocks closing; one beyond its tip can close it.
  h.place(0, 0.82, door.pos.z + front * 0.8);
  door.activate();
  expect(door.label()).toBe('关门');
  h.place(front * 0.8, 0.82, door.pos.z + front * 1.6);
  expect(door.label()).toBe('关门');
  door.activate();
  expect(door.label()).toBe('开门');
  unload[0]!();
  expect(doorItems).toHaveLength(0);
  expect(root.children).toHaveLength(0);
  mat.dispose();
});
