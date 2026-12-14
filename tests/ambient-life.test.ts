import { describe, expect, it, vi } from 'vitest';
import { createWilderness, WATER_LEVEL } from '@/world/wilderness/generator';
import { habitatAnimals, lifeInChunk, lifeGround } from '@/world/wilderness/ambient-life';
import { generateWildChunk } from '@/world/wilderness/chunk';
import { SCENERY_TYPES } from '@/content/scenery';
import { pathsOf } from '@/world/wilderness/paths';
import { springLevel } from '@/world/wilderness/landmarks';
import { livestockFits, WildAmbientLife } from '@/systems/wilderness/ambient-life';
import * as fauna from '@/systems/combat/ink-animal';
import * as habitats from '@/world/wilderness/ambient-life';
import { headless as makeHeadless } from './support/headless';
import { InteractionSystem } from '@/systems/interaction/interaction';
import { PhysicsWorld } from '@/engine/physics/world';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { InkAnimal } from '@/systems/combat/ink-animal';

function headless() {
  const h = makeHeadless();
  Object.assign(h.ctx, { interactions: new InteractionSystem(h.ctx) });
  return h;
}

describe('wilderness life', () => {
  it('does not query territory for wildlife, and checks habitat only inside the active radius', () => {
    const h = headless(), root = new THREE.Group(), material = new THREE.MeshBasicMaterial();
    const entrancesNear = vi.fn(() => []);
    const heightAt = vi.fn(() => 1);
    Object.assign(h.ctx, {
      wilderness: { ...createWilderness(42), entrancesNear, heightAt },
      renderer: { atmosphere: { weather: { freshSnow: 1 } } },
    });
    h.place(0, 1, 0);
    const life = new WildAmbientLife(h.ctx, root, material, h.physics);
    const bee = { kind: 'bee', id: 'far-bee', count: 1, seed: 17, x: 170, z: 0, person: false } as const;
    try {
      life.update(0, new Map([['1,0', { fauna: [bee], outings: [] }]]));
      expect(entrancesNear).not.toHaveBeenCalled();
      expect(heightAt).not.toHaveBeenCalled();
      h.place(10, 1, 0);
      life.update(0, new Map([['1,0', { fauna: [bee], outings: [] }]]));
      expect(entrancesNear).not.toHaveBeenCalled();
      expect(heightAt).toHaveBeenCalledWith(170, 0);
    } finally {
      life.dispose();
      material.dispose();
    }
  });

  it('flaps both wings and clears the rising slope for a full ridge patrol', async () => {
    const bytes = Uint8Array.from(readFileSync('public/models/wild/flying/Dragon.glb'));
    const dragon = await sharedGltfLoader.parseAsync(bytes.buffer, '');
    const h = headless(), root = new THREE.Group(), material = new THREE.MeshBasicMaterial();
    const world = createWilderness(173);
    const hill = generateWildChunk(world, 2, -1);
    const lookout = hill.lookouts[0]!;
    const heightAt = (x: number) => 10 + 1.2 * (x - lookout.x);
    const steep = { ...world, heightAt, entrancesNear: () => [] };
    const site = habitatAnimals(steep, hill).find(s => s.kind === 'ridgeDragon')!;
    Object.assign(h.ctx, { wilderness: steep });
    h.place(site.x, heightAt(site.x), site.z);
    const life = new WildAmbientLife(h.ctx, root, material, h.physics);
    const loaded = new Map([['2,-1', { fauna: [site] }]]);
    const asset = vi.spyOn(fauna, 'animalTemplate').mockReturnValue(dragon);
    const wild = vi.spyOn(habitats, 'lifeInChunk').mockReturnValue([]);
    try {
      const initial = new Map<string, THREE.Quaternion>(), flapping = new Set<string>();
      const vertex = new THREE.Vector3();
      let clearance = Infinity, minX = Infinity, maxX = -Infinity;
      h.run(12, dt => {
        life.update(dt, loaded);
        const model = root.children[0];
        if (!model) return;
        minX = Math.min(minX, model.position.x);
        maxX = Math.max(maxX, model.position.x);
        model.updateMatrixWorld(true);
        model.traverse(node => {
          if (node.name.startsWith('Wing1')) {
            const start = initial.get(node.name);
            if (!start) initial.set(node.name, node.quaternion.clone());
            else if (start.angleTo(node.quaternion) > 0.1) flapping.add(node.name);
          }
          if (!(node instanceof THREE.SkinnedMesh)) return;
          for (let i = 0; i < node.geometry.attributes.position!.count; i++) {
            node.localToWorld(node.getVertexPosition(i, vertex));
            clearance = Math.min(clearance, vertex.y - heightAt(vertex.x));
          }
        });
      }, 0.1);
      expect(flapping.size).toBe(2);
      expect(maxX - minX).toBeGreaterThan(11);
      expect(Number.isFinite(clearance)).toBe(true);
      expect(clearance).toBeGreaterThan(0);
    } finally {
      life.dispose();
      material.dispose();
      asset.mockRestore();
      wild.mockRestore();
    }
  });

  it('lowers the chicken beak to peck and returns it to its idle pose', async () => {
    const bytes = Uint8Array.from(readFileSync('public/models/wild/cute/Chicken.glb'));
    const source = await sharedGltfLoader.parseAsync(bytes.buffer, '');
    const material = new THREE.MeshBasicMaterial();
    const bird = new InkAnimal('cute/Chicken', source, material);
    const pose = { x: 0, y: 0, z: 0, yaw: Math.PI, walk: 0, stride: 0, air: false,
      attack: -1, hurt: 0, dying: -1, t: 0, colors: [] };
    bird.pose(pose, 0.32);
    bird.root.updateMatrixWorld(true);
    const mesh = bird.root.getObjectByName('Chicken') as THREE.SkinnedMesh;
    const vertex = (i: number) => mesh.localToWorld(mesh.getVertexPosition(i, new THREE.Vector3()));
    let tip = 0, foot = 0;
    for (let i = 1; i < mesh.geometry.getAttribute('position').count; i++) {
      if (vertex(i).z > vertex(tip).z) tip = i;
      if (vertex(i).y < vertex(foot).y) foot = i;
    }
    const rest = vertex(tip), ground = vertex(foot);
    bird.peck(1);
    bird.root.updateMatrixWorld(true);
    expect(vertex(tip).y).toBeLessThan(rest.y - 0.05);
    expect(vertex(foot).distanceTo(ground)).toBeLessThan(0.002);
    bird.pose(pose, 0.32);
    bird.root.updateMatrixWorld(true);
    expect(vertex(tip).distanceTo(rest)).toBeLessThan(0.002);
    bird.dispose();
    material.dispose();
  });
  it('keeps a foraging bee above the surface when its flower borders deep water', async () => {
    const bytes = Uint8Array.from(readFileSync('public/models/wild/cute/Bee.glb'));
    const bee = await sharedGltfLoader.parseAsync(bytes.buffer, '');
    const h = headless(), root = new THREE.Group(), material = new THREE.MeshBasicMaterial();
    const weather = { freshSnow: 0 };
    Object.assign(h.ctx, { renderer: { atmosphere: { weather } } });
    Object.assign(h.ctx, { wilderness: { ...createWilderness(173), entrancesNear: () => [],
      heightAt: (x: number) => WATER_LEVEL + (x > 12.5 ? -4 : 0.2), townAt: () => null } });
    const life = new WildAmbientLife(h.ctx, root, material, h.physics);
    const site = { kind: 'bee', id: 'bank-flower', count: 1, seed: 17, x: 12, z: 0, person: false } as const;
    const loaded = new Map([['0,0', { fauna: [site] }]]);
    const asset = vi.spyOn(fauna, 'animalTemplate').mockReturnValue(bee);
    const wild = vi.spyOn(habitats, 'lifeInChunk').mockReturnValue([]);
    try {
      let lowest = Infinity;
      h.run(8, dt => {
        life.update(dt, loaded);
        const pos = root.children[0]?.position;
        if (pos && pos.x > 12.5) lowest = Math.min(lowest, pos.y);
      }, 0.1);
      expect(Number.isFinite(lowest)).toBe(true);
      expect(lowest).toBeGreaterThan(WATER_LEVEL + 0.4);
      weather.freshSnow = 1;
      h.run(2, dt => life.update(dt, loaded), 0.1);
      expect(root.children).toHaveLength(0);
    } finally {
      life.dispose();
      material.dispose();
      asset.mockRestore();
      wild.mockRestore();
    }
  });

  it('keeps a flock in Xuanmo territory even when a Minglan visitor stays away', async () => {
    const bytes = Uint8Array.from(readFileSync('public/models/wild/cute/Chicken.glb'));
    const chicken = await sharedGltfLoader.parseAsync(bytes.buffer, '');
    const h = headless(), root = new THREE.Group(), material = new THREE.MeshBasicMaterial();
    const progress = vi.fn(() => 0);
    Object.assign(h.ctx, {
      cities: { progress },
      wilderness: { ...createWilderness(173),
        entrancesNear: () => [{ cityId: 'nearby', x: 0, z: 0, size: 500 }],
        heightAt: () => 2, townAt: () => null },
    });
    const life = new WildAmbientLife(h.ctx, root, material, h.physics);
    const site = { kind: 'chick', id: 'flock', count: 4, seed: 17, x: 12, z: 0, person: false } as const;
    const visitor = { ...site, id: 'patrol', kind: 'ranger', count: 1, person: true } as const;
    const loaded = new Map([['0,0', { fauna: [site], outings: [visitor, visitor] }]]);
    const asset = vi.spyOn(fauna, 'animalTemplate').mockReturnValue(chicken);
    const wild = vi.spyOn(habitats, 'lifeInChunk').mockReturnValue([]);
    try {
      life.update(0, loaded);
      expect(progress).toHaveBeenCalledExactlyOnceWith('nearby');
      let minimum = Infinity;
      const starts = new Map<string, THREE.Vector3>();
      const roaming = new Set<string>();
      const previous = new Map<string, THREE.Vector3>();
      let facingSum = 0, movingFrames = 0;
      h.run(65, dt => {
        if (h.ctx.state.clock > 40 && h.ctx.state.clock < 45) h.place(12, 2, 0);
        life.update(dt, loaded);
        root.children.forEach((bird, i) => {
          const last = previous.get(bird.name);
          if (last && last.distanceToSquared(bird.position) > 0.0001) {
            const face = new THREE.Vector3(0, 0, 1).applyQuaternion(bird.quaternion);
            facingSum += face.dot(bird.position.clone().sub(last).normalize());
            movingFrames++;
          }
          previous.set(bird.name, bird.position.clone());
          if (!starts.has(bird.name)) starts.set(bird.name, bird.position.clone());
          if (bird.position.distanceTo(starts.get(bird.name)!) > 1) roaming.add(bird.name);
          for (let j = 0; j < i; j++)
            minimum = Math.min(minimum, bird.position.distanceTo(root.children[j]!.position));
        });
      }, 0.1);
      expect(root.children).toHaveLength(4);
      expect(roaming.size).toBe(4);
      expect(facingSum / movingFrames).toBeGreaterThan(0.85);
      expect(minimum).toBeGreaterThanOrEqual(0.38);
    } finally {
      life.dispose();
      material.dispose();
      asset.mockRestore();
      wild.mockRestore();
    }
  });
  it.each([['Cow', 1.45, 1.30], ['Horse', 1.83, 1.34], ['Donkey', 1.42, 1.13]] as const)(
    'keeps the animated %s muzzle over the feed', async (key, height, distance) => {
      const bytes = Uint8Array.from(readFileSync(`public/models/countryside/${key}.glb`));
      const gltf = await sharedGltfLoader.parseAsync(bytes.buffer, '');
      let muzzleName = '';
      gltf.scene.traverse(node => {
        if (node instanceof THREE.Mesh && node.material.name === 'Muzzle') muzzleName = node.name;
      });
      const material = new THREE.MeshBasicMaterial();
      const animal = new InkAnimal(key, gltf, material);
      const muzzle = animal.root.getObjectByName(muzzleName)!;
      // Place a post at the walking animal's nose, past its shoulders.
      animal.pose({ x: 0, y: 0, z: 0, yaw: 0, walk: 0, stride: 1, air: false,
        attack: -1, hurt: 0, dying: -1, t: 0, colors: [] }, height);
      animal.root.updateMatrixWorld(true);
      const kind = key.toLowerCase() as Lowercase<typeof key>;
      const nose = new THREE.Box3().setFromObject(muzzle, true).max.z;
      const pen = new PhysicsWorld();
      pen.addBox('fence-post', { x: -0.08, y: 0, z: nose - 0.02 },
        { x: 0.08, y: height, z: nose + 0.06 });
      expect(livestockFits(pen, 0, 0, 0, 0, kind), `nose reaches ${nose}`).toBe(false);
      expect(livestockFits(pen, 0, 0, 0, Math.PI / 2, kind)).toBe(true);
      let contact = 0, lowest = Infinity;
      for (let frame = 0; frame < 300; frame++) {
        animal.pose({ x: -distance, y: 0, z: 0, yaw: Math.PI / 2, walk: 0, stride: 0, air: false,
          attack: -1, hurt: 0, dying: -1, t: frame / 30, colors: [] }, height, 0.45);
        animal.root.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(muzzle, true);
        const front = new THREE.Box3(); const mesh = muzzle as THREE.Mesh;
        for (let i = 0; i < mesh.geometry.getAttribute("position").count; i++) {
          const v = mesh.localToWorld(mesh.getVertexPosition(i, new THREE.Vector3()));
          if (v.x >= bounds.max.x - 0.12) front.expandByPoint(v);
        }
        lowest = Math.min(lowest, front.min.y);
        if (bounds.max.x >= -0.27 && bounds.min.x <= 0.27 && Math.abs(front.min.y - 0.45) < 0.09) contact++;
      }
      animal.dispose();
      material.dispose();
      expect(lowest).toBeGreaterThan(0.34);
      expect(contact).toBeGreaterThan(20);
    });
  it('lets a horse stand beside a fence but keeps its shoulders and rump out of the rails when turning', () => {
    const physics = new PhysicsWorld();
    physics.addBox('rail', { x: 0.9, y: 0.9, z: -3 }, { x: 1.1, y: 1, z: 3 });
    expect(livestockFits(physics, 0, 0, 0, 0, 'horse')).toBe(true);
    expect(livestockFits(physics, 0, 0, 0, Math.PI / 2, 'horse')).toBe(false);
    expect(livestockFits(physics, 0, 0, 0, -Math.PI / 2, 'horse')).toBe(false);
    expect(livestockFits(physics, -0.5, 0, 0, Math.PI / 2, 'horse')).toBe(true);
  });
  it('anchors farm animals, bees and frogs to the scenery generated for their chunk', () => {
    const w = createWilderness(173);
    const farmChunk = generateWildChunk(w, -1, -1);
    const farm = farmChunk.farmstead!;
    const sites = habitatAnimals(w, farmChunk);
    const gate = farm.z + farm.front * farm.hd;
    const cat = sites.find((s) => s.kind === 'cat')!;
    expect(cat.count).toBe(1);
    expect(cat.z).toBe(gate);
    expect(Math.abs(cat.x - farm.x)).toBeCloseTo(1.55);
    const dog = sites.find((s) => s.kind === 'dog')!;
    expect((dog.z - gate) * farm.front).toBeGreaterThan(0);
    expect(Math.abs(dog.x - farm.x)).toBeGreaterThan(1.55);
    const chick = sites.find((s) => s.kind === 'chick')!;
    expect(chick.count).toBeGreaterThanOrEqual(2);
    expect((gate - chick.z) * farm.front).toBeGreaterThan(0);
    const chunk = generateWildChunk(w, 0, 0);
    const wild = habitatAnimals(w, chunk);
    const flower = chunk.sources.find((s) => SCENERY_TYPES[s.kind]?.key === 'flowers')!;
    expect(wild.find((s) => s.kind === 'bee')).toMatchObject({ x: flower.x, z: flower.z });
    const frog = wild.find((s) => s.kind === 'frog')!;
    const crab = wild.find((s) => s.kind === 'crab')!;
    const shell = chunk.sources.find((s) => SCENERY_TYPES[s.kind]?.key === 'shells')!;
    expect(Math.hypot(crab.x - shell.x, crab.z - shell.z)).toBeLessThan(20);
    expect(w.heightAt(crab.x, crab.z)).toBeLessThanOrEqual(WATER_LEVEL + 0.9);
    const forest = generateWildChunk(w, -1, 0);
    const bat = habitatAnimals(w, forest).find((s) => s.kind === 'bat')!;
    expect(forest.trees.every((t) => Math.hypot(t.x - bat.x, t.z - bat.z) >= t.crown + 3.3)).toBe(true);
    expect(w.heightAt(frog.x, frog.z)).toBeGreaterThan(WATER_LEVEL);
    expect(
      [
        [chunk.cell, 0],
        [-chunk.cell, 0],
        [0, chunk.cell],
        [0, -chunk.cell],
      ].some(([dx, dz]) => w.heightAt(frog.x + dx!, frog.z + dz!) < WATER_LEVEL),
    ).toBe(true);
    expect(habitatAnimals(w, chunk)).toEqual(wild);
    expect(
      habitatAnimals(w, {
        ...chunk,
        farmstead: null,
        sources: [],
        trees: [],
        groundProps: [],
        hasWater: false,
      }),
    ).toEqual([]);
  });
  it('anchors foraging birds and aerial wildlife to their generated landmarks', () => {
    const w = createWilderness(173);
    const forest = generateWildChunk(w, 0, 0);
    const berries = forest.sources.find((s) => SCENERY_TYPES[s.kind]?.key === 'berries')!;
    const bird = habitatAnimals(w, forest).find((s) => s.kind === 'berrybird')!;
    expect(Math.hypot(bird.x - berries.x, bird.z - berries.z)).toBeCloseTo(2.4);
    const pool = generateWildChunk(w, 2, -3);
    const spring = pool.springs[0]!;
    expect(habitatAnimals(w, pool).find((s) => s.kind === 'springSpirit')).toMatchObject({
      x: spring.x,
      z: spring.z,
      flightY: springLevel(spring, w) + 0.95,
    });
    const hill = generateWildChunk(w, 2, -1);
    const lookout = hill.lookouts[0]!;
    const steep = { ...w, heightAt: (x: number) => 10 + 1.2 * (x - lookout.x) };
    const elevated = habitatAnimals(steep, hill).find(s => s.kind === 'ridgeDragon')!;
    expect(elevated.flightY! - 0.55).toBeGreaterThan(steep.heightAt(lookout.x + 6.6));
    expect(habitatAnimals(w, hill).find((s) => s.kind === 'ridgeDragon')).toMatchObject({
      x: lookout.x,
      z: lookout.z,
      flightY: w.heightAt(lookout.x, lookout.z) + 4.8,
    });
    expect(
      habitatAnimals(w, { ...hill, springs: [], lookouts: [], sources: [] }).some(
        (s) => s.kind === 'ridgeDragon' || s.kind === 'springSpirit' || s.kind === 'berrybird',
      ),
    ).toBe(false);
  });
  it('places pandas by bamboo, mushroom sprites beside wood and penguins on a dry bank', () => {
    const w = createWilderness(173);
    const grove = generateWildChunk(w, 1, 3);
    const panda = habitatAnimals(w, grove).find((s) => s.kind === 'panda')!;
    expect(grove.trees.some((t) => t.kind === 'bamboo' && Math.hypot(panda.x - t.x, panda.z - t.z) < 5)).toBe(
      true,
    );
    expect(lifeGround(w, panda.x, panda.z, 2)).toBe(true);
    const wood = generateWildChunk(w, 0, 0);
    const sprite = habitatAnimals(w, wood).find((s) => s.kind === 'mushroom')!;
    expect(
      wood.groundProps.some(
        (p) =>
          (p.kind === 'windfall' || p.kind === 'stump') &&
          Math.abs(Math.hypot(p.x - sprite.x, p.z - sprite.z) - 1.5) < 0.001,
      ),
    ).toBe(true);
    const river = generateWildChunk(w, 1, 1);
    const sites = habitatAnimals(w, river);
    const penguins = sites.find((s) => s.kind === 'penguin')!;
    const bank = sites.find((s) => s.kind === 'frog')!;
    expect(Math.hypot(penguins.x - bank.x, penguins.z - bank.z)).toBe(river.cell);
    expect(lifeGround(w, penguins.x, penguins.z, 1)).toBe(true);
  });
  it('binds the remaining wildlife to existing landmarks, shelters and scenery site IDs', () => {
    const w = createWilderness(173);
    function home(cx: number, cz: number, kind: string) {
      const chunk = generateWildChunk(w, cx, cz);
      const site = habitatAnimals(w, chunk).find((s) => s.kind === kind)!;
      expect(site, kind).toBeDefined();
      return { chunk, site };
    }
    const mouse = home(-1, -1, 'fieldMouse');
    expect(Math.abs(mouse.site.shelter!.z - mouse.chunk.farmstead!.z)).toBeCloseTo(
      mouse.chunk.farmstead!.hd + 1.6,
    );
    const snake = home(1, 0, 'grassSnake');
    expect(snake.chunk.sources.find((s) => SCENERY_TYPES[s.kind]?.key === 'reeds')).toMatchObject(
      snake.site.shelter!,
    );
    const ore = home(2, -1, 'oreSpirit');
    expect(ore.chunk.sources.find((s) => s.id === ore.site.landmarkId)).toMatchObject({
      x: ore.site.x,
      z: ore.site.z,
    });
    const elder = home(0, 1, 'elderSpirit');
    expect(
      elder.chunk.trees.some(
        (t) => t.kind === 'great' && Math.hypot(t.x - elder.site.x, t.z - elder.site.z) < t.crown,
      ),
    ).toBe(true);
    const spider = home(0, 0, 'silkSpider');
    expect(spider.chunk.groundProps.find((p) => p.kind === 'stump')).toMatchObject(spider.site.shelter!);
    const ghost = home(2, 0, 'ruinGhost');
    expect(ghost.site.landmarkId).toBe(ghost.chunk.ruins[0]!.id);
  });
  it('populates varied dry habitats and roadside outings reproducibly', () => {
    const w = createWilderness(4242);
    const kinds = new Set<string>();
    let people = 0,
      animals = 0;
    for (let x = -5; x <= 5; x++)
      for (let z = -5; z <= 5; z++) {
        const sites = lifeInChunk(w, x, z);
        expect(lifeInChunk(w, x, z)).toEqual(sites);
        expect(sites.length).toBeLessThanOrEqual(3);
        for (const s of sites) {
          kinds.add(s.kind);
          expect(lifeGround(w, s.x, s.z, s.person ? 7 : 5)).toBe(true);
          expect(w.heightAt(s.x, s.z)).toBeGreaterThan(WATER_LEVEL + 0.9);
          expect(w.townAt(s.x, s.z, 18)).toBeNull();
          expect(Math.floor(s.x / 128)).toBe(x);
          expect(Math.floor(s.z / 128)).toBe(z);
          if (s.person) {
            people++;
            const distance = pathsOf(w).edgeDistance(s.x, s.z);
            if (s.id.endsWith(':field')) expect(distance).toBeGreaterThanOrEqual(9);
            else expect(distance).toBeLessThan(8);
          } else animals++;
        }
      }
    expect(people).toBeGreaterThan(8);
    expect(animals).toBeGreaterThan(30);
    expect([...kinds].sort()).toEqual(['bird', 'boar', 'gatherer', 'rabbit', 'ranger', 'walker']);
    expect(lifeInChunk(createWilderness(4242), 2, -3)).toEqual(lifeInChunk(w, 2, -3));
  });
});
