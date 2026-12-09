import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import type { Interactable } from '@/game/types';
import { RiverBoats } from '@/systems/wilderness/river-boats';
import type { WildChunk } from '@/world/wilderness/chunk';
import { WATER_LEVEL } from '@/world/wilderness/generator';
import { createWilderness } from '@/world/wilderness/generator';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { RIVER_ORIGIN } from '@/world/wilderness/river-corridors';
import { chartAt } from '@/world/planet/surface';
import { TUNING } from '@/content/tuning';
import { countrysideSites } from '@/world/wilderness/countryside';
import { headless } from './support/headless';
import { characterRig, posePlayer } from '@/systems/figures/player-figure';
import { oarGrip } from '@/systems/figures/rowing';
import { CourierFigures, loadCourier } from '@/systems/figures/quaternius-courier';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { makeInkMaterial } from '@/engine/render/ink-material';
import { pathsOf } from '@/world/wilderness/paths';
import { addBridgeColliders } from '@/systems/wilderness/build-paths';
import { makeBody } from '@/engine/physics/world';

vi.mock('@/systems/wilderness/countryside', () => ({
  countryTemplate: async (model: string) => {
    const paddles = new THREE.Group();
    paddles.name = 'paddles';
    const group = new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 4)), paddles);
    if (model === 'sea_boat_sail_a') {
      const sail = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.7, 0.55));
      sail.name = 'sail';
      sail.position.y = 0.75;
      group.add(sail);
    }
    return group;
  },
}));

function river() {
  const h = headless();
  const teleport = h.ctx.player.teleport.bind(h.ctx.player);
  h.ctx.player.teleport = (...args) => {
    h.ctx.player.pilotBoat = undefined;
    h.ctx.player.rowing = undefined;
    teleport(...args);
  };
  const root = new THREE.Group();
  const prompts = new Set<Interactable>();
  const ripple = vi.fn();
  Object.assign(h.ctx, {
    wilderness: {
      heightAt: (x: number) => WATER_LEVEL + (Math.abs(x) < 8 ? -2 : 0.5),
      riverAt: () => ({ x: 0, half: 8 }),
    },
    renderer: { ripple },
    interactions: {
      add: (item: Interactable) => {
        prompts.add(item);
        return () => prompts.delete(item);
      },
    },
  });
  const boats = new RiverBoats(h.ctx, root, makeInkMaterial(), h.physics);
  return { h, root, prompts, ripple, boats };
}

it('keeps river workers inland and lets a player sail across an ocean chart boundary', async () => {
  const { h, root, boats, prompts } = river();
  const world = createWilderness(4242);
  const planet = world.planet!;
  const start = planet.advance(0, 0, planet.circumference / 8 - 4, 0);
  const size = TUNING.world.chunkSize;
  const x0 = Math.floor(start.x / size) * size;
  Object.assign(h.ctx, { wilderness: { ...world, riverAt: () => ({ x: x0 + size / 2, half: 8 }) } });
  try {
    boats.addChunk({ hasWater: true, x0, z0: 0, cz: 0, cell: size, n: 1 } as WildChunk, []);
    await Promise.resolve();
    expect(root.children).toHaveLength(0);

    h.place(start.x, WATER_LEVEL + 0.29, start.z);
    boats.addChunk({ hasWater: false } as WildChunk, [{
      model: 'sea_rowboat_large', x: start.x, z: start.z, y: WATER_LEVEL - 0.18, yaw: Math.PI / 2, width: 4,
    }]);
    await Promise.resolve();
    const boat = [...prompts][0]!;
    boat.activate();
    h.held.add('forward');
    h.run(4, h.ctx.player.pilotBoat!);
    const travel = planet.offset(start, boat.pos);
    expect(chartAt(boat.pos.x, boat.pos.z)).not.toBe(chartAt(start.x, start.z));
    expect(travel.x).toBeGreaterThan(15);
    expect(travel.x).toBeLessThanOrEqual(20);
    expect(travel.z).toBeCloseTo(0, 4);
    expect(h.ctx.player.position.x).toBeCloseTo(boat.pos.x, 4);
  } finally {
    boats.dispose();
  }
});

it('boards, steers, stops at shallow land and leaves the boat beside the player', async () => {
  const { h, boats, prompts, ripple } = river();
  boats.addChunk({ hasWater: false } as WildChunk, [
    {
      model: 'sea_rowboat_large',
      x: 0,
      y: WATER_LEVEL - 0.18,
      z: 0,
      yaw: 0,
      width: 4,
    },
  ]);
  await Promise.resolve();
  const item = [...prompts][0]!;
  expect(item.label()).toBe('驾驶船只');
  expect(item.showPrompt!(item.label()!)).toBe(true);
  boats.update(1 / 60);
  expect(boats.movingHulls).toHaveLength(0);
  item.activate();
  expect(item.label()).toBe('下船');
  expect(item.showPrompt!(item.label()!)).toBe(false);
  h.held.add('left');
  h.run(1.2, h.ctx.player.pilotBoat!);
  h.held.delete('left');
  h.held.add('forward');
  h.run(4, h.ctx.player.pilotBoat!);
  expect(ripple).toHaveBeenCalled();
  expect(item.pos.x).toBeGreaterThan(5);
  expect(item.pos.x).toBeLessThan(8);
  expect(Math.abs(h.ctx.player.position.x - item.pos.x)).toBeLessThan(0.009);
  item.activate();
  expect(h.ctx.player.position.distanceTo(item.pos)).toBeGreaterThan(2);
  boats.dispose();
  expect(prompts.size).toBe(0);
});

it.each([0, 0.83, -0.83])('detects a submerged ridge under hull offset %s on an oblique course', async offset => {
  const { h, boats, prompts } = river();
  const yaw = 0.63, c = Math.cos(yaw), s = Math.sin(yaw);
  Object.assign(h.ctx.wilderness, { heightAt: (x: number, z: number) =>
    WATER_LEVEL + (Math.abs(x * c - z * s - offset) < 0.09 && x * s + z * c >= 4 ? -0.04 : -2) });
  boats.addChunk({ hasWater: false } as WildChunk, [
    { model: 'sea_rowboat_large', x: 0, y: WATER_LEVEL - 0.18, z: 0, yaw, width: 4 },
  ]);
  await Promise.resolve();
  const boat = [...prompts][0]!;
  boat.activate();
  h.held.add('forward');
  h.run(4, h.ctx.player.pilotBoat!);
  const along = boat.pos.x * s + boat.pos.z * c;
  const expected = offset === 0 ? 4 - 1.48 : 4;
  expect(along).toBeGreaterThan(expected - 0.18);
  expect(along).toBeLessThanOrEqual(expected);
  boats.dispose();
});

it('keeps a rocking boat tied to its dock post, casts off and only reties at its berth', async () => {
  const { h, root, boats, prompts } = river();
  const deck = WATER_LEVEL + 0.4;
  boats.addChunk({ hasWater: false } as WildChunk, [
    { model: 'sea_rowboat_large', x: 0, y: WATER_LEVEL - 0.18, z: 0, yaw: 0, width: 4,
      landing: { dx: 1, dz: 0, deck } },
  ]);
  await Promise.resolve();
  const rope = root.getObjectByName('mooring-line')!;
  const post = new THREE.Vector3(1.9, deck + 0.27, -0.52);
  h.run(2, dt => {
    boats.update(dt);
    expect(rope.localToWorld(new THREE.Vector3(0, 0, 1)).distanceTo(post)).toBeLessThan(0.0001);
  });
  const boat = [...prompts][0]!;
  boat.activate();
  expect(rope.visible).toBe(false);
  boat.activate();
  expect(rope.visible).toBe(true);
  boat.activate();
  h.held.add('forward');
  h.run(2, h.ctx.player.pilotBoat!);
  boat.activate();
  expect(rope.visible).toBe(false);
  boats.dispose();
  expect(rope.parent).toBeNull();
});

it('passes a parallel hull diagonally and stops at a crossing hull', async () => {
  const { h, boats, prompts } = river();
  const yaw = Math.PI / 4;
  const side = Math.SQRT1_2 * 2.07;
  boats.addChunk({ hasWater: false } as WildChunk, [
    { model: 'sea_rowboat_large', x: 0, y: WATER_LEVEL - 0.18, z: 0, yaw, width: 4 },
    { model: 'sea_rowboat_large', x: side, y: WATER_LEVEL - 0.18, z: -side, yaw, width: 4 },
    { model: 'sea_rowboat_large', x: 4, y: WATER_LEVEL - 0.18, z: 4, yaw: -yaw, width: 4 },
  ]);
  await Promise.resolve();
  const boat = [...prompts][0]!;
  boat.activate();
  h.held.add('forward');
  h.run(3, h.ctx.player.pilotBoat!);
  // The two-metre bow meets the one-metre half-beam of the crossing hull.
  expect(boat.pos.x).toBeGreaterThan(1.81);
  expect(boat.pos.x).toBeLessThan(1.89);
  boats.dispose();
});

it.each([
  ['sea_boat_sail_a', 0.947, 0.585],
  ['sea_rowboat_large', 1.002, 0.653],
] as const)('keeps the full beam and the narrower bow solid on %s', async (model, beam, bow) => {
  const { h, boats } = river();
  boats.addChunk({ hasWater: false } as WildChunk, [
    { model, x: 0, y: WATER_LEVEL - 0.18, z: 0, yaw: 0, width: 4 },
  ]);
  await Promise.resolve();
  for (const [z, radius] of [[0, beam], [1.8, bow]] as const) {
    const hit = h.physics.raycast({ x: 2, y: WATER_LEVEL, z }, { x: -1, y: 0, z: 0 }, 2);
    expect(hit?.point.x).toBeCloseTo(radius, 3);
  }
  boats.dispose();
});

it.each(['sea_boat_sail_a', 'sea_rowboat_large'] as const)('checks bridge clearance for %s', async (model) => {
  const { h, boats, prompts } = river();
  boats.addChunk({ hasWater: false } as WildChunk, [{ model, x: 0, y: WATER_LEVEL - 0.18, z: 0, yaw: 0, width: 4 }]);
  await Promise.resolve();
  h.physics.addBox('bridge', { x: -5, y: WATER_LEVEL + 2.5, z: 4 }, { x: 5, y: WATER_LEVEL + 2.8, z: 5 });
  const boat = [...prompts][0]!;
  boat.activate();
  if (model === 'sea_boat_sail_a') {
    expect(h.ctx.player.pilotBoat).toBeUndefined();
    expect(boat.label()).toBe('下船');
    const body = makeBody(h.ctx.player.position.clone(), TUNING.player.halfWidth, TUNING.player.height);
    for (let i = 0; i < 150; i++) {
      body.vel.z = body.pos.z < 1.45 ? 1.2 : 0;
      body.vel.y -= 20 / 60;
      h.physics.moveBody(body, 1 / 60);
    }
    expect(body.onGround).toBe(true);
    h.ctx.player.position.copy(body.pos);
    expect(boat.label()).toBe('掌舵');
    boat.activate();
  }
  h.held.add('forward');
  h.run(3, h.ctx.player.pilotBoat!);
  if (model === 'sea_boat_sail_a') {
    expect(boat.pos.z).toBeGreaterThan(2);
    expect(boat.pos.z).toBeLessThan(2.22);
    expect(boat.label()).toBe('松开船舵');
    expect(boat.showPrompt!(boat.label()!)).toBe(false);
    boat.activate();
    expect(h.ctx.player.pilotBoat).toBeUndefined();
    expect(boat.label()).toBe('掌舵');
  } else expect(boat.pos.z).toBeGreaterThan(7);
  boats.dispose();
});

it('keeps the timber piles solid and leaves the water between them open on the generated spawn bridge', async () => {
  const { h, boats, prompts } = river();
  const w = createWilderness(4242);
  const size = TUNING.world.chunkSize;
  const bridge = pathsOf(w).trailsNear(0, 0, size, size).find(t => t.id === 'spawn')!.bridges[0]!;
  const cx = Math.floor((bridge.x0 + bridge.x1) / 2 / size), cz = Math.floor(bridge.z / size);
  const chunk = generateWildChunk(w, cx, cz);
  expect(chunk.bridges).toContainEqual(bridge);
  addBridgeColliders(chunk, w, h.physics, 'test-bridge');
  const atWater = (x: number) => h.physics.raycast(
    { x, y: WATER_LEVEL, z: bridge.z - bridge.half - 2 }, { x: 0, y: 0, z: 1 }, 2 * bridge.half + 4);
  const span = bridge.x1 - bridge.x0;
  const intervals = Math.max(1, Math.round(span / 5));
  const spacing = (span - 0.4) / intervals;
  const x = bridge.x0 + 0.2 + Math.floor(intervals / 2) * spacing;
  expect(atWater(x)?.box.group).toBe('test-bridge');
  expect(atWater(x + spacing / 2)).toBeNull();
  Object.assign(h.ctx, { wilderness: w });
  const startZ = bridge.z - bridge.half - 8;
  h.place(x - 1.5, WATER_LEVEL - 0.68, startZ);
  boats.addChunk({ hasWater: false } as WildChunk, [
    { model: 'sea_rowboat_large', x, y: WATER_LEVEL - 0.18, z: startZ, yaw: 0, width: 4 },
  ]);
  await Promise.resolve();
  const boat = [...prompts][0]!;
  boat.activate();
  h.held.add('forward');
  h.run(5, h.ctx.player.pilotBoat!);
  expect(boat.pos.z).toBeGreaterThan(startZ + 5.9);
  expect(boat.pos.z).toBeLessThan(bridge.z - bridge.half - 1.65);
  boats.dispose();
});

it('steps out onto a sloping bank when the nearest dry point is a narrow rock', async () => {
  const { h, boats, prompts } = river();
  const terrain = (x: number, z: number) => {
    if (Math.abs(x - 1.65) < 0.15 && Math.abs(z) < 0.15) return WATER_LEVEL + 0.6;
    return x < -1.5 ? WATER_LEVEL + 0.2 + (-1.5 - x) * 0.25 : WATER_LEVEL - 2;
  };
  Object.assign(h.ctx.wilderness, { heightAt: terrain });
  boats.addChunk({ hasWater: false } as WildChunk, [
    { model: 'sea_rowboat_large', x: 0, y: WATER_LEVEL - 0.18, z: 0, yaw: 0, width: 4 },
  ]);
  await Promise.resolve();
  const boat = [...prompts][0]!;
  boat.activate();
  boat.activate();
  const { x, y, z } = h.ctx.player.position;
  expect(x + TUNING.player.halfWidth).toBeLessThan(-1.5);
  expect(y).toBeCloseTo(terrain(x, z) + 0.05);
  boats.dispose();
});

it('chooses the dry bank over submerged planks on the opposite side', async () => {
  const { h, boats, prompts } = river();
  Object.assign(h.ctx.wilderness, { heightAt: (x: number) => WATER_LEVEL + (x < -1.5 ? 0.2 : -2) });
  h.physics.addBox('submerged-deck', { x: 1.25, y: WATER_LEVEL - 0.3, z: -1 },
    { x: 4, y: WATER_LEVEL - 0.15, z: 1 }, { tag: 'walk-surface' });
  boats.addChunk({ hasWater: false } as WildChunk, [
    { model: 'sea_rowboat_large', x: 0, y: WATER_LEVEL - 0.18, z: 0, yaw: 0, width: 4 },
  ]);
  await Promise.resolve();
  const boat = [...prompts][0]!;
  boat.activate();
  boat.activate();
  expect(h.ctx.player.position.x).toBeLessThan(-1.5);
  expect(h.ctx.player.position.y).toBeCloseTo(WATER_LEVEL + 0.25);
  boats.dispose();
});

it('steps onto a narrow jetty on an angled approach and cannot exit through its fence', async () => {
  const { h, boats, prompts } = river();
  boats.addChunk({ hasWater: false } as WildChunk, [
    { model: 'sea_rowboat_large', x: 0, y: WATER_LEVEL - 0.18, z: 0, yaw: Math.PI / 5, width: 4 },
  ]);
  await Promise.resolve();
  const deck = WATER_LEVEL + 0.4;
  h.physics.addBox(
    'jetty',
    { x: 1.7, y: deck - 0.12, z: -0.7 },
    { x: 5, y: deck, z: 0.7 },
    { tag: 'walk-surface' },
  );
  const prompt = [...prompts][0]!;
  prompt.activate();
  prompt.activate();
  expect(h.ctx.player.position.y).toBeCloseTo(deck + 0.05);
  expect(h.ctx.player.position.x).toBeGreaterThan(2);
  expect(Math.abs(h.ctx.player.position.z)).toBeLessThanOrEqual(0.35);
  h.physics.addBox('rail', { x: 1.55, y: WATER_LEVEL, z: -1 }, { x: 1.7, y: deck + 1, z: 1 }, {});
  expect(prompt.label()).toBeNull();
  const behindRail = h.ctx.player.position.clone();
  prompt.activate();
  expect(h.ctx.player.position.equals(behindRail)).toBe(true);
  // Swim around to the open side, then try to step back onto the fenced jetty.
  h.place(-2, WATER_LEVEL - 0.68, 0);
  expect(prompt.label()).toBe('驾驶船只');
  prompt.activate();
  prompt.activate();
  expect(h.ctx.player.position.y).toBeLessThan(WATER_LEVEL);
  boats.dispose();
});

it('retains just one starter boat when its home chunk reloads around the occupied berth', async () => {
  const { h, boats, prompts } = river();
  const home = { hasWater: true, x0: -16, z0: -16, cell: 1, n: 32, cz: 0 } as WildChunk;
  const unload = boats.addChunk(home, []);
  await Promise.resolve();
  const boat = [...prompts][0]!;
  h.place(boat.pos.x, WATER_LEVEL, boat.pos.z);
  boat.activate();
  h.held.add('forward');
  h.run(0.3, h.ctx.player.pilotBoat!);
  const position = boat.pos.clone();
  unload();
  const unloadAgain = boats.addChunk(home, []);
  await Promise.resolve();
  expect([...prompts]).toEqual([boat]);
  expect(boat.pos.equals(position)).toBe(true);
  expect(boat.label()).toBe('下船');
  unloadAgain();
  boats.dispose();
  expect(prompts.size).toBe(0);
});

it('puts a boatman on the main channel, sails along it and turns back', async () => {
  const { h, root, boats, ripple } = river();
  const oarEntries = vi.fn();
  h.ctx.events.on('boat:oar-entry', oarEntries);
  const release = boats.addChunk(
    { hasWater: true, x0: -16, z0: -16, cell: 1, n: 32, cz: 4 } as WildChunk,
    [],
  );
  await Promise.resolve();
  const hull = root.children[0]!;
  h.run(12, (dt) => boats.update(dt));
  expect(boats.movingHulls).toContain(hull.position);
  const splashes = ripple.mock.calls.filter(([, , , strength]) => strength === 0.4);
  expect(splashes.some(([x]) => x < -2)).toBe(true);
  expect(splashes.some(([x]) => x > 2)).toBe(true);
  expect(splashes.length).toBeLessThan(20);
  expect(oarEntries.mock.calls.map(([event]) => event.at)).toEqual(
    splashes.map(([x, z]) => ({ x, y: WATER_LEVEL, z })),
  );
  expect(ripple.mock.calls.every(([, , fromPlayer]) => !fromPlayer)).toBe(true);
  expect(hull.position.z).toBeGreaterThan(16);
  const crew = vi.spyOn(CourierFigures.prototype, 'draw');
  try {
    boats.update(1 / 60);
    const [look] = crew.mock.lastCall!;
    const loader = vi.spyOn(sharedGltfLoader, 'loadAsync').mockImplementationOnce(async url => {
      const bytes = await readFile(new URL('../public/' + url.replace(/^\//, ''), import.meta.url));
      return sharedGltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
    });
    try { await loadCourier(look.character); } finally { loader.mockRestore(); }
    boats.update(1 / 60);
    const rig = crew.mock.results.at(-1)!.value!;
    const [, pose] = crew.mock.lastCall!;
    const target = rig.root.localToWorld(oarGrip(new THREE.Vector3(), 1, pose.rowing!.right));
    expect(rig.palmR.getWorldPosition(new THREE.Vector3()).distanceTo(target)).toBeLessThan(0.025);
    expect(root.getObjectByName('hand_r')).toBeDefined();
  } finally {
    crew.mockRestore();
  }
  let approachSpeed = Infinity;
  h.run(25, (dt) => {
    const previousZ = hull.position.z;
    boats.update(dt);
    if (previousZ > 25 && previousZ < 25.8 && hull.position.z > previousZ)
      approachSpeed = Math.min(approachSpeed, (hull.position.z - previousZ) / dt);
  });
  expect(approachSpeed).toBeLessThan(1.2);
  expect(hull.position.z).toBeLessThan(10);
  release();
  expect(hull.parent).toBeNull();
  boats.dispose();
});

it('rows through the open span beside a central bridge pile and rejoins the channel', async () => {
  const { h, root, boats } = river();
  boats.addChunk({ hasWater: true, x0: -16, z0: -16, cell: 1, n: 32, cz: 4 } as WildChunk, []);
  await Promise.resolve();
  const hull = root.children[0]!;
  h.physics.addBox('bridge-pile', { x: -0.35, y: WATER_LEVEL - 2, z: 8 },
    { x: 0.35, y: WATER_LEVEL + 2, z: 8.7 });
  let clearance = Infinity;
  h.run(15, dt => {
    boats.update(dt);
    if (hull.position.z >= 8 && hull.position.z <= 8.7)
      clearance = Math.min(clearance, Math.abs(hull.position.x));
  });
  expect(Number.isFinite(clearance)).toBe(true);
  expect(clearance).toBeGreaterThan(1.35);
  expect(hull.position.z).toBeGreaterThan(20);
  expect(Math.abs(hull.position.x)).toBeLessThan(1);
  boats.dispose();
});

it('backs clear of a blocked channel and rows back along the patrol', async () => {
  const { h, root, boats } = river();
  boats.addChunk({ hasWater: true, x0: -16, z0: -16, cell: 1, n: 32, cz: 4 } as WildChunk, []);
  await Promise.resolve();
  const hull = root.children[0]!;
  h.physics.addBox('closed-channel', { x: -8, y: WATER_LEVEL - 1, z: 8 },
    { x: 8, y: WATER_LEVEL + 1, z: 9 });
  let furthest = hull.position.z;
  h.run(17, dt => {
    boats.update(dt);
    furthest = Math.max(furthest, hull.position.z);
  });
  expect(furthest).toBeGreaterThan(5);
  expect(furthest).toBeLessThan(6.5);
  expect(hull.position.z).toBeLessThan(0);
  boats.dispose();
});

it('keeps both palms on the moving grips throughout the seated rowing cycle', () => {
  const rig = characterRig('boatman');
  for (let i = 0; i < 24; i++) {
    const phase = (i * Math.PI) / 12;
    posePlayer(rig, {
      x: 3,
      y: 1,
      z: -4,
      yaw: 0.87,
      pitch: 0,
      walk: 0,
      stride: 0,
      air: false,
      glide: false,
      hurt: 0,
      dying: -1,
      t: phase,
      rest: { sitting: 1, lying: 0, groundPitch: 0, groundRoll: 0.015 },
      rowing: { left: phase, right: -phase },
    });
    rig.root.updateMatrixWorld(true);
    for (const [side, sign] of [
      ['L', -1],
      ['R', 1],
    ] as const) {
      const target = rig.root.localToWorld(oarGrip(new THREE.Vector3(), sign, side === 'L' ? phase : -phase));
      expect(rig[`palm${side}`].getWorldPosition(new THREE.Vector3()).distanceTo(target)).toBeLessThan(0.025);
    }
  }
});

it('keeps the seated pilot aligned with both oars as the hull rolls and the player looks aside', async () => {
  const { h, root, boats, prompts } = river();
  boats.addChunk({ hasWater: false } as WildChunk, [
    { model: 'sea_rowboat_large', x: 0, y: WATER_LEVEL - 0.18, z: 0, yaw: 0.6, width: 4 },
  ]);
  await Promise.resolve();
  [...prompts][0]!.activate();
  const frame = root.getObjectByName('working-oars')!;
  const p = h.ctx.player;
  p.yaw += 0.8;
  h.held.add('forward');
  h.held.add('left');
  h.run(2, dt => {
    const seat = p.pilotBoat!(dt);
    const rotation = new THREE.Euler(0, seat.yaw, seat.roll, 'YXZ');
    for (const sign of [-1, 1]) {
      const phase = sign < 0 ? p.rowing!.left : p.rowing!.right;
      const grip = oarGrip(new THREE.Vector3(), sign, phase);
      const playerGrip = grip.clone().applyEuler(rotation).add(p.position);
      expect(playerGrip.distanceTo(frame.localToWorld(grip))).toBeLessThan(0.0001);
    }
  });
  boats.dispose();
});

it('turns with opposed oars, feathers them when stopped, and stows them on disembarking', async () => {
  const { h, root, boats, prompts } = river();
  boats.addChunk({ hasWater: false } as WildChunk, [
    { model: 'sea_rowboat_large', x: 0, y: WATER_LEVEL - 0.18, z: 0, yaw: 0, width: 4 },
  ]);
  await Promise.resolve();
  const frame = root.getObjectByName('working-oars')!,
    stock = root.getObjectByName('stowed-oars')!;
  expect(root.getObjectByName('paddles')!.visible).toBe(false);
  const stored = new THREE.Box3().setFromObject(stock, true);
  expect(stored.max.x - stored.min.x).toBeLessThan(1);
  expect(stored.max.z - stored.min.z).toBeGreaterThan(2.4);
  const prompt = [...prompts][0]!;
  for (const oar of frame.children) {
    // The working gunwale is 0.79 above the hull origin and about 1.0 from its centre.
    expect(frame.position.y + oar.position.y).toBeGreaterThan(0.79);
    expect(Math.abs(oar.position.x)).toBeCloseTo(1, 1);
  }
  expect(frame.visible).toBe(false);
  prompt.activate();
  h.held.add('right');
  h.run(0.4, h.ctx.player.pilotBoat!);
  expect(h.ctx.player.rowing!.left * h.ctx.player.rowing!.right).toBeLessThan(0);
  expect(stock.visible).toBe(false);
  expect(frame.visible).toBe(true);
  h.held.clear();
  h.run(2, h.ctx.player.pilotBoat!);
  expect(Math.abs(h.ctx.player.rowing!.left)).toBeLessThan(0.001);
  prompt.activate();
  boats.update(0.016);
  expect(frame.visible).toBe(false);
  expect(stock.visible).toBe(true);
  boats.dispose();
});

it.each(['forward', 'back'])('keeps the two blade faces mirrored when rowing %s', async (action) => {
  const { h, root, boats, prompts } = river();
  boats.addChunk({ hasWater: false } as WildChunk, [
    { model: 'sea_rowboat_large', x: 0, y: WATER_LEVEL - 0.18, z: 0, yaw: 0, width: 4 },
  ]);
  await Promise.resolve();
  const frame = root.getObjectByName('working-oars')!;
  [...prompts][0]!.activate();
  h.held.add(action as 'forward' | 'back');
  for (let i = 0; i < 180; i++) {
    h.ctx.player.pilotBoat!(1 / 60);
    const left = new THREE.Vector3(0, 1, 0).applyQuaternion(frame.children[0]!.quaternion);
    const right = new THREE.Vector3(0, 1, 0).applyQuaternion(frame.children[1]!.quaternion);
    right.x *= -1;
    expect(left.distanceTo(right)).toBeLessThan(0.001);
  }
  boats.dispose();
});

it.each([3, 173])('spawns a moored playable boat and a patrol on starting river %i', async (seed) => {
  const { h, root, boats, prompts } = river();
  const w = createWilderness(seed);
  Object.assign(h.ctx, { wilderness: w });
  const size = TUNING.world.chunkSize;
  const riverX = w.riverAt(0, size / 2).x;
  expect(Math.abs(riverX - RIVER_ORIGIN)).toBeLessThan(size * 2);
  const chunk = generateWildChunk(w, Math.floor(riverX / size), 0);
  const moored = countrysideSites(w, chunk).filter((site) => site.model.startsWith('sea_'));
  expect(moored.some((site) => site.landing)).toBe(true);
  boats.addChunk(chunk, moored);
  await Promise.resolve();
  expect(prompts.size).toBe(moored.length);
  const patrol = root.children.find(
    (node) => node.getObjectByName('working-oars') &&
      !moored.some((site) => site.x === node.position.x && site.z === node.position.z),
  )!;
  const start = patrol.position.clone();
  h.place(start.x, WATER_LEVEL, start.z);
  h.run(3, (dt) => boats.update(dt));
  expect(patrol.position.distanceTo(start)).toBeGreaterThan(2);
  boats.dispose();
});
