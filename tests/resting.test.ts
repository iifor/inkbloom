import * as THREE from 'three';
import { expect, it } from 'vitest';
import { PlayerSystem } from '@/systems/player/player';
import { townLayout } from '@/world/city/layout';
import { villageLawnKind } from '@/world/city/lawn';
import { createWilderness, WATER_LEVEL } from '@/world/wilderness/generator';
import { headless } from './support/headless';
import { shared } from '@/engine/render/ink-material';
import { buildFarmstead } from '@/systems/wilderness/build-farmstead';
import { GeometryBuilder } from '@/engine/render/geometry-builder';

it.each([1, -1] as const)('sits on the farmhouse bench facing the aisle and steps back into it, front %s', front => {
  const h = headless(), floor = WATER_LEVEL + 4;
  h.physics.ground = () => floor;
  const w = { ...createWilderness(42), heightAt: () => floor };
  buildFarmstead(new GeometryBuilder(), w, { x: 0, z: 0, hw: 9, hd: 10, front, stoneWall: false,
    seed: 12, buildings: [{ x: 0, z: 0, hw: 4, hd: 3, foot: floor - 0.1, base: floor + 0.1,
      height: 3.5, barn: false, residents: 2 }] }, (lo, hi, data) => h.physics.addBox('farm', lo, hi, data));
  Object.assign(h.ctx, { renderer: { camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene() }, wilderness: w });
  let sit = false;
  Object.assign(h.ctx.input, { takeLook: () => ({ yaw: 0, pitch: 0 }), pressed: (key: string) => sit && key === 'sit' });
  const p = new PlayerSystem(h.ctx);
  Object.assign(h.ctx, { player: p });
  const aisleZ = -1.48 * front;
  p.teleport(new THREE.Vector3(0.25, floor + 0.125, aisleZ));
  p.update(1 / 60);
  sit = true;
  p.update(1 / 60);
  sit = false;
  for (let i = 0; i < 75; i++) p.update(1 / 60);
  expect(p.restMotion).toMatchObject({ sitting: 1, bench: true, yaw: front === 1 ? Math.PI : 0 });
  expect(p.position.y).toBeCloseTo(floor + 0.52);
  expect(p.position.z).toBeCloseTo(-2.35 * front);
  h.held.add('right');
  p.update(1 / 60);
  expect(p.resting).toBeNull();
  expect(p.position.z).toBeCloseTo(aisleZ);
  p.dispose();
});

it.each([0, Math.PI])('lies on a level cot facing its pillow and wakes on the aisle side (yaw %s)', yaw => {
  const h = headless();
  const floor = WATER_LEVEL + 4;
  h.physics.ground = () => floor;
  h.physics.addBox('cot', { x: -0.49, y: floor, z: -0.98 },
    { x: 0.49, y: floor + 0.54, z: 0.98 }, { bedYaw: yaw });
  Object.assign(h.ctx, {
    renderer: { camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene() },
    wilderness: { ...createWilderness(42), heightAt: (x: number) => floor - 1 + 0.2 * x },
  });
  let lie = false;
  Object.assign(h.ctx.input, { takeLook: () => ({ yaw: 0, pitch: 0 }), pressed: (key: string) => lie && key === 'lieDown' });
  const player = new PlayerSystem(h.ctx);
  Object.assign(h.ctx, { player });
  const step = () => player.update(1 / 60);
  player.teleport(new THREE.Vector3(1.1, floor, 0.2));
  step();
  h.physics.addBox('wall', { x: 0.62, y: floor, z: -1 }, { x: 0.68, y: floor + 2, z: 1 });
  lie = true;
  step();
  expect(player.resting).toBeNull();
  h.physics.removeGroup('wall');
  step();
  lie = false;
  for (let frame = 0; frame < 90; frame++) step();
  expect(player.restMotion).toMatchObject({ lying: 1, yaw, groundPitch: 0, groundRoll: 0 });
  expect(player.position.y).toBeCloseTo(floor + 0.54);
  expect(player.position.x).toBeCloseTo(0);
  h.held.add('forward');
  step();
  expect(player.resting).toBeNull();
  expect(player.position.x).toBeCloseTo(1.1);
  expect(player.position.y).toBeCloseTo(floor);
  player.dispose();
});

it.each([false, true])('rests on a town lawn, wakes on movement, and checks clearance (ink form %s)', infected => {
  const h = headless();
  if (infected) h.ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0 };
  const wilderness = createWilderness(4242);
  const layout = townLayout(wilderness.entranceInCell(0, 0)!, wilderness);
  const grass = layout.groundOf.findIndex((_, i) => {
    const x = layout.ox + ((i % layout.n) + 0.5) * layout.cell;
    const z = layout.oz + (Math.floor(i / layout.n) + 0.5) * layout.cell;
    const y = wilderness.heightAt(x, z);
    return (
      y > WATER_LEVEL + 0.5 &&
      villageLawnKind(layout, x, z) === 1 &&
      [-0.9, 0.9].every((dx) =>
        [-0.9, 0.9].every((dz) => Math.abs(wilderness.heightAt(x + dx, z + dz) - y) < 0.25),
      )
    );
  });
  expect(grass).toBeGreaterThanOrEqual(0);
  const x = layout.ox + ((grass % layout.n) + 0.5) * layout.cell;
  const z = layout.oz + (Math.floor(grass / layout.n) + 0.5) * layout.cell;
  const y = wilderness.heightAt(x, z);
  let pressed = '';
  Object.assign(h.ctx, {
    renderer: { camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene() },
    wilderness,
    cities: { byId: () => layout },
  });
  Object.assign(h.ctx.scenes.active, { ref: { kind: 'city', id: layout.id } });
  Object.assign(h.ctx.input, {
    takeLook: () => ({ yaw: 0, pitch: 0 }),
    pressed: (key: string) => key === pressed,
  });
  h.physics.ground = wilderness.heightAt;
  const p = new PlayerSystem(h.ctx);
  Object.assign(h.ctx, { player: p });
  const step = () => p.update(1 / 60);
  const place = (x: number, z: number) => {
    p.teleport(new THREE.Vector3(x, wilderness.heightAt(x, z), z));
    step();
  };
  const act = (key: string) => {
    pressed = key;
    step();
    pressed = '';
  };
  place(x, z);
  act('sit');
  if (infected) {
    expect(p.resting).toBeNull();
    act('lieDown');
    expect(p.resting).toBeNull();
    p.dispose();
    return;
  }
  expect(p.resting).toBe('sitting');
  for (let i = 0; i < 50; i++) step();
  expect(p.restMotion).toMatchObject({ sitting: 1, lying: 0 });
  expect(shared.uRestArea.value.w).toBe(1);
  const anchoredYaw = p.restMotion!.yaw;
  p.yaw += 0.4;
  expect(p.restMotion!.yaw).toBe(anchoredYaw);
  act('lieDown');
  expect(p.resting).toBe('lying');
  for (let i = 0; i < 65; i++) step();
  expect(p.restMotion).toMatchObject({ sitting: 0, lying: 1 });
  h.held.add('forward');
  step();
  expect(p.resting).toBeNull();
  expect(p.restMotion!.lying).toBeGreaterThan(0.9);
  h.held.clear();
  for (let i = 0; i < 40; i++) step();
  expect(p.restMotion).toBeUndefined();
  expect(shared.uRestArea.value.w).toBe(0);
  expect(h.ctx.renderer.scene.getObjectByName('resting-player')?.visible ?? false).toBe(false);

  place(layout.square.x, layout.square.z);
  act('sit');
  expect(p.resting).toBeNull();

  place(x, z);
  h.physics.addBox('trunk', { x: x + 0.72, y, z: z - 0.15 }, { x: x + 1.12, y: y + 3, z: z + 0.15 });
  act('lieDown');
  expect(p.resting).toBeNull();
  act('sit');
  expect(p.resting).toBe('sitting');
  p.dispose();
});
