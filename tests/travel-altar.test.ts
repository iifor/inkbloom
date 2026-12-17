import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { generateCity, placeCity, townLayout } from '@/world/city/layout';
import { createWilderness } from '@/world/wilderness/generator';
import { color } from '@/content/palette';
import { ALWAYS_COLOR } from '@/engine/render/geometry-builder';
import { ALTAR_SURFACE, hasTravelAltar, travelAltar } from '@/world/city/travel-altar';
import { InteractionSystem } from '@/systems/interaction/interaction';
import { SceneManager } from '@/systems/scenes/scene-manager';
import type { WildScene } from '@/systems/wilderness/wild-scene';
import { WildMarks } from '@/systems/wilderness/marks';
import { TravelAltar } from '@/systems/city/travel-altar';
import { headless } from './support/headless';
import { cityStates } from '@/world/state';

const seed = Array.from({ length: 100 }, (_, i) => i).find((i) => hasTravelAltar(i, 3))!;
const city = generateCity('altar-city', seed, 3, 'nz', () => 3);

it('gives dry villages of every size a liberation altar without changing their layout', () => {
  for (const chunks of [2, 3, 4])
    for (let seed = 0; seed < 12; seed++) {
      const layout = generateCity('x', seed, chunks, 'nz', () => 3);
      expect(hasTravelAltar(seed, chunks)).toBe(true);
      expect(travelAltar(layout)).not.toBeNull();
    }
});

it('places the altar beside the well without mutating saved layout and follows world offsets', () => {
  const before = JSON.stringify(city);
  const a = travelAltar(city)!;
  expect(a).not.toBeNull();
  expect(Math.hypot(a.x - city.square.x, a.z - city.square.z)).toBeCloseTo(6.1);
  expect(JSON.stringify(city)).toBe(before);
  const b = travelAltar(placeCity(city, { x: 1400, z: -2200 }))!;
  expect(b.x - a.x).toBeCloseTo(1400);
  expect(b.z - a.z).toBeCloseTo(-2200);
  expect(travelAltar({ ...city, water: new Uint8Array(city.water.length).fill(1) })).toBeNull();
  expect(travelAltar({ ...city, heights: new Float32Array(city.heights.length).fill(-2) })).toBeNull();
});

it('gives villages on generated terrain a reachable liberation altar', () => {
  let count = 0;
  for (const seed of [7, 42, 4242]) {
    const land = createWilderness(seed);
    for (const e of land.entrancesNear(0, 0, 3)) {
      const layout = townLayout(e, land);
      expect(travelAltar(layout), `seed ${seed}, village ${e.cityId}`).not.toBeNull();
      count++;
    }
  }
  expect(count).toBeGreaterThan(10);
});

function interactionHarness() {
  const h = headless();
  let pressed = false;
  h.ctx.input.pressed = (a) => pressed && a === 'interact';
  const interactions = new InteractionSystem(h.ctx);
  Object.assign(h.ctx, { interactions });
  const activate = vi.fn(),
    onHold = vi.fn();
  const item = {
    scene: 'wild',
    pos: new THREE.Vector3(),
    radius: 2.7,
    holdSeconds: 2,
    label: () => '长按 E',
    activate,
    onHold,
  };
  interactions.add(item);
  const begin = () => {
    h.held.add('interact');
    pressed = true;
    interactions.update(1 / 30);
    pressed = false;
  };
  const run = (s: number) => h.run(s, (dt) => interactions.update(dt));
  return { ...h, interactions, activate, onHold, begin, run };
}

it('loads saved ink marks before the scene manager is assigned', () => {
  const { ctx } = headless();
  const scenes = ctx.scenes;
  const action = { label: () => '传送', activate: vi.fn(), holdSeconds: 2 };
  const travelAction = vi.fn(() => action);
  const interactions = new InteractionSystem(ctx);
  const registered = vi.spyOn(interactions, 'add');
  ctx.state.marks.push({ id: 'k1', x: 0, y: 0, z: 0 });
  Object.assign(ctx, { interactions, scenes: undefined });
  const material = new THREE.MeshBasicMaterial();
  const marks = new WildMarks(ctx, material, new THREE.Group());
  expect(registered).toHaveBeenCalledOnce();
  expect(travelAction).not.toHaveBeenCalled();
  Object.assign(ctx, { scenes: { ...scenes, travelAction } });
  const saved = registered.mock.calls[0]![0];
  expect(saved.alt).toBe(action);
  expect(saved.alt).toBe(action);
  expect(travelAction).toHaveBeenCalledExactlyOnceWith('k1');
  marks.dispose();
  interactions.dispose();
  material.dispose();
});

it('requires a fresh two-second hold, cancels on release, and never chains while the key stays down', () => {
  const h = interactionHarness();
  h.begin();
  h.run(1);
  h.held.clear();
  h.run(0.1);
  expect(h.activate).not.toHaveBeenCalled();
  expect(h.onHold).toHaveBeenLastCalledWith(0);
  h.begin();
  h.run(1);
  expect(h.activate).not.toHaveBeenCalled();
  h.run(1.2);
  expect(h.activate).toHaveBeenCalledTimes(1);
  h.run(5);
  expect(h.activate).toHaveBeenCalledTimes(1);
  h.interactions.dispose();
});

it('cancels charging on leaving, damage, and death', () => {
  const h = interactionHarness();
  h.begin();
  h.run(1);
  h.place(3, 0, 0);
  h.run(2);
  expect(h.activate).not.toHaveBeenCalled();
  h.place(0, 0, 0);
  h.begin();
  h.run(1);
  h.ctx.events.emit('player:hurt', { amount: 1, absorbed: 0, from: null, melee: false });
  h.run(2);
  expect(h.activate).not.toHaveBeenCalled();
  h.begin();
  h.run(1);
  vi.spyOn(h.ctx.combat, 'alive', 'get').mockReturnValue(false);
  h.run(2);
  expect(h.activate).not.toHaveBeenCalled();
  h.interactions.dispose();
});

it('preserves instant interactions and supports held secondary actions at ink marks', () => {
  const h = headless();
  let press: string | null = null;
  h.ctx.input.pressed = (a) => a === press;
  const interactions = new InteractionSystem(h.ctx);
  const activate = vi.fn(),
    travel = vi.fn();
  const off = interactions.add({
    scene: 'wild',
    pos: new THREE.Vector3(),
    radius: 3,
    label: () => '标记',
    activate,
    alt: { label: () => '长按 F', activate: travel, holdSeconds: 2 },
  });
  press = 'interact';
  interactions.update(1 / 30);
  expect(activate).toHaveBeenCalledTimes(1);
  press = 'secondary';
  h.held.add('secondary');
  interactions.update(1 / 30);
  press = null;
  h.run(1, (dt) => interactions.update(dt));
  off();
  h.run(2, (dt) => interactions.update(dt));
  expect(travel).not.toHaveBeenCalled();
  expect(interactions.focused).toBeNull();
  interactions.dispose();
});

it('shows faction-specific defence, attack and baptism prompts', () => {
  const h = headless();
  const interactions = new InteractionSystem(h.ctx);
  Object.assign(h.ctx, { interactions });
  const add = vi.spyOn(interactions, 'add');
  cityStates(h.ctx.state, city.id, city);
  const village = h.ctx.state.cities.get(city.id)!;
  village.peaceful = false;
  village.completed = false;
  const altar = new TravelAltar(h.ctx, city, h.physics, new THREE.Group());
  const baptism = add.mock.calls[0]![0];
  const primary = add.mock.calls[1]![0];
  expect(primary.label()).toContain('先打退全村 50% 的墨怪');
  h.ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0 };
  expect(primary.label()).toContain('墨池仍有回应');
  expect(primary.alt!.label()).toBeNull();
  expect(primary.canHold!()).toBe(false);
  village.completed = true;
  expect(baptism.label()).toContain('明澜祭坛 · 长按 E 接受洗礼');
  h.ctx.state.infectedAt = null;
  expect(primary.label()).toContain('祭坛安稳');
  expect(primary.alt!.label()).toBeNull();
  altar.dispose();
  interactions.dispose();
});

it('builds a walkable altar and releases its interaction and effects', () => {
  const h = headless();
  const interactions = new InteractionSystem(h.ctx);
  Object.assign(h.ctx, { interactions });
  cityStates(h.ctx.state, city.id, city);
  const village = h.ctx.state.cities.get(city.id)!;
  village.peaceful = false;
  village.completed = false;
  const root = new THREE.Group();
  const altar = new TravelAltar(h.ctx, city, h.physics, root);
  const a = travelAltar(city)!;
  const colliders = h.physics.boxCount;
  const mesh = (name: string) => root.getObjectByName('altar:' + name) as THREE.Mesh;
  const sun = mesh('sun-wheel'), lotus = mesh('ink-stronghold'), waves = mesh('ripples');
  const sunReleased = vi.spyOn(sun.geometry, 'dispose');
  const lotusReleased = vi.spyOn(lotus.geometry, 'dispose');
  const lightReleased = vi.spyOn(sun.material as THREE.Material, 'dispose');
  try {
    expect(h.physics.groundBelow(a.x, a.y + 2, a.z, 3)).toBeCloseTo(a.y + ALTAR_SURFACE);
    expect(mesh('ink-pool').visible && lotus.visible && waves.visible).toBe(true);
    expect(mesh('seal').visible || sun.visible).toBe(false);
    altar.update(0.5);
    expect(lotus.rotation.y).not.toBe(0);
    expect(waves.rotation.y).not.toBe(0);
    h.ctx.events.emit('travel:charge', { from: city.id, progress: 0.5 });
    altar.update(0.1);
    expect(mesh('charging-motes').visible).toBe(true);
    h.ctx.events.emit('travel:charge', { from: city.id, progress: 0 });
    village.completed = true;
    altar.syncControl(); // Also refreshes a streamed village outside the active scene.
    expect(mesh('ink-pool').visible || lotus.visible || waves.visible).toBe(false);
    expect(mesh('seal').visible && sun.visible).toBe(true);
    altar.update(0.5);
    expect(sun.rotation.z).not.toBe(0);
    expect(mesh('charging-motes').visible).toBe(false);
    village.completed = false;
    altar.syncControl();
    expect(lotus.visible).toBe(true);
    village.peaceful = true;
    altar.syncControl();
    expect(sun.visible).toBe(true);
    expect(lotus.visible).toBe(false);
    expect(h.physics.boxCount).toBe(colliders);
  } finally {
    altar.dispose();
    interactions.dispose();
  }
  expect(root.children).toHaveLength(0);
  expect(sunReleased).toHaveBeenCalledOnce();
  expect(lotusReleased).toHaveBeenCalledOnce();
  expect(lightReleased).toHaveBeenCalledOnce();
});

it('uses faction accents without placing tall geometry in the central combat area', () => {
  const h = headless();
  const interactions = new InteractionSystem(h.ctx);
  Object.assign(h.ctx, { interactions });
  const altar = new TravelAltar(h.ctx, city, h.physics, new THREE.Group());
  try {
    const accents = (names: string[]) => {
      const colors = new Set<number>();
      for (const name of names) {
        const mesh = altar.root.getObjectByName('altar:' + name) as THREE.Mesh;
        mesh.updateMatrix();
        const points = mesh.geometry.getAttribute('position');
        const tint = mesh.geometry.getAttribute('aColor');
        const surface = mesh.geometry.getAttribute('aSurface');
        const v = new THREE.Vector3();
        let top = -Infinity;
        for (let i = 0; i < points.count; i++) {
          v.fromBufferAttribute(points, i).applyMatrix4(mesh.matrix);
          if (Math.hypot(v.x, v.z) < 1.8) top = Math.max(top, v.y);
          if (surface.getX(i) === ALWAYS_COLOR) colors.add(tint.getX(i));
        }
        expect(top).toBeLessThan(ALTAR_SURFACE + 0.1);
      }
      return colors;
    };
    const warm = accents(['seal', 'sun-wheel']);
    expect(warm.has(color('red')) && warm.has(color('yellow'))).toBe(true);
    const cool = accents(['ink-pool', 'ink-stronghold', 'ripples']);
    expect(cool.has(color('teal')) && cool.has(color('purple')) && cool.has(color('sky'))).toBe(true);
  } finally {
    altar.dispose();
    interactions.dispose();
  }
});

it('filters villages without altars and arrives on the altar after the dissolve', () => {
  const h = headless();
  const wet = generateCity('small', 1, 2);
  const noAltar = { ...wet, water: new Uint8Array(wet.water.length).fill(1) };
  const layouts = new Map([
    [city.id, city],
    [noAltar.id, noAltar],
  ]);
  h.ctx.state.marks.push({ id: 'm1', x: 20, y: 3, z: 20 });
  // Only the two flags are used by the travel network in this isolated harness.
  for (const id of layouts.keys()) h.ctx.state.cities.set(id, { completed: true, peaceful: false } as never);
  const cached = new Map(layouts);
  const loadLayout = vi.fn((e: { cityId: string }) => layouts.get(e.cityId)!);
  const prefetch = vi.fn();
  Object.assign(h.ctx, {
    cities: {
      entranceOf: (id: string) => ({ cityId: id }),
      byId: (id: string) => cached.get(id),
      prefetch,
      isPending: (id: string) => !cached.has(id),
      layout: loadLayout,
    },
  });
  Object.assign(h.ctx, { wilderness: { ...createWilderness(7), entrancesNear: () => [], townAt: () => null } });
  Object.assign(h.ctx, { renderer: { scene: new THREE.Scene() } });
  const wild = {
    ...h.ctx.scenes.active, ensureAt: vi.fn(), prepareArrival: () => true,
    clearArrival: vi.fn(), activate: () => {},
  } as unknown as WildScene;
  const manager = new SceneManager(h.ctx, wild, () => {
    throw new Error('unexpected city');
  });
  Object.assign(h.ctx, { scenes: manager });
  cached.delete(city.id);
  const preview = manager.travelAction('m1');
  expect(preview.label()).toContain('下一个祭坛');
  expect(prefetch).toHaveBeenCalledWith({ cityId: city.id });
  expect(loadLayout).not.toHaveBeenCalled();
  cached.set(city.id, city);
  expect(preview.label()).toContain(city.name);
  expect(manager.travelAction('m1').label()).toContain(city.name);
  expect(manager.travelAction(noAltar.id).label()).toBeNull();
  manager.travelTo(noAltar.id);
  h.run(2, (dt) => manager.update(dt));
  expect(h.ctx.player.position.x).toBe(0);
  cached.delete(city.id);
  loadLayout.mockClear();
  manager.travelTo(city.id);
  h.run(0.8, (dt) => manager.update(dt));
  expect(loadLayout).not.toHaveBeenCalled();
  expect(h.ctx.player.position.x).toBe(0);
  cached.set(city.id, city);
  h.run(1.2, (dt) => manager.update(dt));
  const a = travelAltar(city)!;
  expect(h.ctx.player.position.x).toBeCloseTo(a.x);
  expect(h.ctx.player.position.y).toBeCloseTo(a.y + 0.26);
  expect(h.ctx.player.position.z).toBeCloseTo(a.z);
  manager.travelTo('m1');
  h.run(0.3, (dt) => manager.update(dt));
  expect(h.ctx.player.position.x).toBeCloseTo(a.x);
  h.run(1.2, (dt) => manager.update(dt));
  expect(h.ctx.player.position.x).toBe(20);
  expect(h.ctx.player.position.y).toBeCloseTo(3.05);
  manager.dispose();
});
