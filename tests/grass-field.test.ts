import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { makeWindMap } from '@/engine/render/wind-map';
import { setBatchOrigin } from '@/systems/wilderness/batch-origin';
import { GrassField } from '@/systems/wilderness/grass';
import { makeBladeClump } from '@/systems/wilderness/grass-card';
import { grassCoverAt } from '@/world/climate/calendar';
import { createWilderness } from '@/world/wilderness/generator';

it('keeps a fixed local matrix between placements while following the parent and recycled patch origin', () => {
  const root = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  root.add(mesh);
  const compose = vi.spyOn(mesh, 'updateMatrix');
  try {
    setBatchOrigin(mesh, 20352, 1323392);
    root.updateMatrixWorld();
    expect(mesh.matrixWorld.elements.slice(12, 15)).toEqual([20352, 0, 1323392]);
    root.position.set(4, 1, -3);
    root.updateMatrixWorld();
    expect(mesh.matrixWorld.elements.slice(12, 15)).toEqual([20356, 1, 1323389]);
    expect(compose).toHaveBeenCalledTimes(1);
    setBatchOrigin(mesh, -512, 1024);
    mesh.updateWorldMatrix(true, false);
    expect(mesh.matrixWorld.elements.slice(12, 15)).toEqual([-508, 1, 1021]);
    expect(compose).toHaveBeenCalledTimes(2);
  } finally {
    compose.mockRestore();
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
});

it('adds only fine offshoots near the eye and keeps all distant blades in place', () => {
  const near = makeBladeClump(true), far = makeBladeClump();
  for (const name of ['position', 'normal', 'uv', 'aBladePhase']) {
    const base = far.getAttribute(name).array;
    expect(near.getAttribute(name).array.slice(0, base.length)).toEqual(base);
  }
  const phases = near.getAttribute('aBladePhase').array;
  const n = far.getAttribute('position').count;
  expect(phases.length).toBeGreaterThan(n);
  expect(phases.slice(0, n).every(p => p < 1)).toBe(true);
  expect(phases.slice(n).every(p => p >= 1)).toBe(true);
  expect(near.index!.array.slice(0, far.index!.count)).toEqual(far.index!.array);
  expect(near.index!.array.every(i => i < phases.length)).toBe(true);
  near.dispose();
  far.dispose();
});

function settle(field: GrassField, player: THREE.Vector3, flowers = 1, grass = 1, phase = 0): void {
  for (let frame = 0; frame < 2000; frame++) {
    field.update(player, flowers, grass, phase);
    if (field.ready) return;
  }
  throw new Error('Grass streaming did not settle');
}

it('uses a larger loading budget to finish the same meadow in fewer yields with real patch counts', () => {
  let clock = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.1));
  const run = (budget: number) => {
    const land = {
      ...createWilderness(42),
      heightAt: () => 1,
      climate: () => ({ relief: 0, moisture: 0, water: 1, wildness: 0 }),
    };
    const root = new THREE.Group();
    const field = new GrassField(land, root, new THREE.PerspectiveCamera());
    let previous = 0,
      frames = 0;
    do {
      field.update(new THREE.Vector3(), 1, 1, 0, budget);
      const { done, total } = field.preparation;
      expect(done).toBeGreaterThanOrEqual(previous);
      expect(done).toBeLessThanOrEqual(total);
      previous = done;
      if (++frames > 15000) throw new Error('Planting did not finish');
    } while (!field.ready);
    expect(field.preparation.done).toBe(field.preparation.total);
    const geometry: number[][] = [];
    root.traverse((object) => {
      if (object instanceof THREE.InstancedMesh)
        geometry.push(Array.from(object.instanceMatrix.array).slice(0, object.count * 16));
    });
    field.dispose();
    return { frames, geometry };
  };
  try {
    const ordinary = run(1.5),
      loading = run(8);
    expect(loading.frames).toBeLessThan(ordinary.frames / 2);
    expect(loading.geometry).toEqual(ordinary.geometry);
  } finally {
    now.mockRestore();
  }
});

it('switches to simple grass from above without rebuilding the field or uploading new instances', () => {
  let samples = 0;
  const land = {
    ...createWilderness(42),
    heightAt: () => { samples++; return 1; },
    climate: () => ({ relief: 0, moisture: 0, water: 1, wildness: 0 }),
  };
  const root = new THREE.Group();
  const camera = new THREE.PerspectiveCamera(65, 1.5, 0.1, 200);
  const player = new THREE.Vector3(0, 1, 0);
  camera.position.set(0, 2, 0);
  camera.lookAt(0, 1, -5);
  const field = new GrassField(land, root, camera);
  try {
    settle(field, player);
    const detailed: THREE.InstancedMesh[] = [];
    root.traverseVisible(obj => {
      if (!(obj instanceof THREE.InstancedMesh)) return;
      if (obj.name === 'grass-tufts' && obj.geometry.getAttribute('aBladePhase').array.some((v: number) => v >= 1))
        detailed.push(obj);
    });
    expect(detailed.length).toBeGreaterThan(0);
    const patch = detailed[0]!;
    expect(patch.matrixAutoUpdate).toBe(false);
    const original = patch.geometry;
    const version = patch.instanceMatrix.version, before = samples;
    camera.position.y = 40;
    camera.lookAt(0, 1, -5);
    field.update(player);
    expect(patch.visible).toBe(true);
    expect(patch.geometry.index!.count).toBeLessThan(original.index!.count);
    camera.position.y = 2;
    camera.lookAt(0, 1, -5);
    field.update(player);
    expect(patch.geometry).toBe(original);
    expect(patch.instanceMatrix.version).toBe(version);
    expect(samples).toBe(before);
  } finally {
    field.dispose();
  }
});

it('keeps the same visible grass on an approach, a retreat and a revisit after streaming it out', () => {
  const land = {
    ...createWilderness(42),
    heightAt: () => 1,
    climate: () => ({ relief: 0, moisture: 0, water: 1, wildness: 0 }),
  };
  const root = new THREE.Group();
  const camera = new THREE.PerspectiveCamera(65, 1.5, 0.1, 200);
  const field = new GrassField(land, root, camera);
  const player = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  const sample = (distance: number) => {
    player.set(-2, 1, -3 + distance);
    camera.position.copy(player).y += 1.6;
    camera.lookAt(-2, 1, -3);
    settle(field, player);
    const plants = new Map<string, number[]>();
    root.traverseVisible((obj) => {
      if (obj.name !== 'grass-tufts') return;
      const mesh = obj as THREE.InstancedMesh;
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        matrix.premultiply(mesh.matrixWorld);
        const x = matrix.elements[12],
          z = matrix.elements[14];
        if (Math.abs(x + 2) > 0.95 || Math.abs(z + 3) > 0.95) continue;
        const key = `${x},${z}`;
        expect(plants.has(key)).toBe(false);
        plants.set(key, [...matrix.elements, mesh.instanceColor!.getX(i), mesh.instanceColor!.getZ(i)]);
      }
    });
    return plants;
  };
  const original = sample(12);
  expect(original.size).toBeGreaterThan(3);
  expect(new Set([...original.values()].map((plant) => plant.at(-1))).size).toBeGreaterThan(3);
  for (const distance of [7, 5.5, 2.3, 5, 10]) expect(sample(distance)).toEqual(original);
  expect(sample(-180).size).toBe(0);
  expect(sample(7)).toEqual(original);
  field.dispose();
  expect(root.children).toHaveLength(0);
});

it('carries gusts and crosswinds smoothly across the wind map seams', () => {
  const map = makeWindMap(42);
  const { data, width, height } = map.image;
  expect([map.wrapS, map.wrapT]).toEqual([THREE.RepeatWrapping, THREE.RepeatWrapping]);
  for (const channel of [0, 1]) {
    const at = (x: number, z: number) => data[(z * width + x) * 2 + channel]!;
    let seam = 0,
      distant = 0;
    for (let i = 0; i < width; i++) {
      seam += Math.abs(at(0, i) - at(width - 1, i)) + Math.abs(at(i, 0) - at(i, height - 1));
      distant += Math.abs(at(0, i) - at(width / 2, i)) + Math.abs(at(i, 0) - at(i, height / 2));
    }
    expect(distant).toBeGreaterThan(0);
    expect(seam).toBeLessThan(distant * 0.1);
  }
  map.dispose();
});

it('leaves the meadow bare all winter and brings back the same tufts in spring', () => {
  let samples = 0;
  const fieldRoot = new THREE.Group();
  const camera = new THREE.PerspectiveCamera(65, 1.5, 0.1, 200);
  camera.position.set(0, 3, 0);
  const field = new GrassField(
    {
      ...createWilderness(42),
      heightAt: () => {
        samples++;
        return 1;
      },
      climate: () => ({ relief: 0, moisture: 0, water: 1, wildness: 0 }),
    },
    fieldRoot,
    camera,
  );
  const player = new THREE.Vector3();
  const tuftsAt = (phase: number) => {
    settle(field, player, 1, grassCoverAt(phase));
    const positions = new Set<string>();
    fieldRoot.traverseVisible((obj) => {
      if (obj.name !== 'grass-tufts') return;
      const mesh = obj as THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
      const density = mesh.material.uniforms.uDensity!.value;
      const matrix = new THREE.Matrix4();
      for (let i = 0; i < mesh.count; i++) {
        if (mesh.instanceColor!.getY(i) >= density) continue;
        mesh.getMatrixAt(i, matrix);
        matrix.premultiply(mesh.matrixWorld);
        positions.add(`${matrix.elements[12]},${matrix.elements[14]}`);
      }
    });
    return positions;
  };
  expect(tuftsAt(0.875).size).toBe(0);
  expect(samples).toBe(0);
  const summer = tuftsAt(0.375);
  const autumn = tuftsAt(0.6875);
  expect(autumn.size).toBeGreaterThan(summer.size * 0.4);
  expect(autumn.size).toBeLessThan(summer.size * 0.6);
  const beforeWinter = samples;
  player.x = 180;
  for (const phase of [0.75, 0.875, 0.9999, 0]) {
    expect(tuftsAt(phase).size).toBe(0);
    const visible: string[] = [];
    fieldRoot.traverseVisible((obj) => {
      if (obj instanceof THREE.InstancedMesh) visible.push(obj.name);
    });
    expect(visible).toEqual([]);
  }
  expect(samples).toBe(beforeWinter);
  player.x = 0;
  expect(tuftsAt(0.0625)).toEqual(autumn);
  expect(tuftsAt(0.125)).toEqual(summer);
  field.dispose();
});

it('spreads planting across frames, discards obsolete work and releases partly built patches', () => {
  let samples = 0;
  const root = new THREE.Group();
  const camera = new THREE.PerspectiveCamera(65, 1.5, 0.1, 200);
  const field = new GrassField(
    {
      ...createWilderness(42),
      heightAt: () => {
        samples++;
        return 1;
      },
      climate: () => ({ relief: 0, moisture: 0, water: 1, wildness: 0 }),
    },
    root,
    camera,
  );
  const player = new THREE.Vector3();
  let time = 0;
  // Deterministic frame budget: no machine-dependent wall-clock assertion.
  const now = vi.spyOn(performance, 'now').mockImplementation(() => (time += 0.3));
  try {
    // Cold road/spring preparation can precede the first blade. It must yield too.
    for (let frame = 0; !samples && frame < 10000; frame++) field.update(player);
    expect(field.ready).toBe(false);
    expect(samples).toBeGreaterThan(0);
    expect(samples).toBeLessThan(500);
    const partial: THREE.Object3D[] = [];
    root.traverseVisible((obj) => {
      if (obj instanceof THREE.InstancedMesh) partial.push(obj);
    });
    expect(partial).toHaveLength(0);

    player.set(400, 1, 400);
    camera.position.copy(player);
    settle(field, player);
    root.traverseVisible((obj) => {
      if (!(obj instanceof THREE.InstancedMesh) || !obj.count) return;
      const matrix = new THREE.Matrix4();
      obj.getMatrixAt(0, matrix);
      matrix.premultiply(obj.matrixWorld);
      expect(Math.abs(matrix.elements[12]! - player.x)).toBeLessThan(80);
      expect(Math.abs(matrix.elements[14]! - player.z)).toBeLessThan(80);
    });
    const meshes: THREE.InstancedMesh[] = [];
    root.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) meshes.push(obj);
    });
    const count = meshes.length;
    field.invalidate();
    field.update(player);
    expect(field.ready).toBe(false);
    settle(field, player);
    let rebuilt = 0;
    root.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) rebuilt++;
    });
    expect(rebuilt).toBe(count);
    const disposals = meshes.map((mesh) => vi.spyOn(mesh, 'dispose'));
    field.invalidate();
    field.update(player);
    field.dispose();
    expect(root.children).toHaveLength(0);
    for (const dispose of disposals) expect(dispose).toHaveBeenCalledOnce();
  } finally {
    now.mockRestore();
  }
});

it('yields a cold road survey before grass samples can synchronously consume it', () => {
  const land = createWilderness(4242);
  const height = vi.spyOn(land, 'heightAt');
  const root = new THREE.Group();
  const field = new GrassField(land, root, new THREE.PerspectiveCamera());
  try {
    field.update(new THREE.Vector3(6000, 25, 6000), 1, 1, 0, 0);
    expect(field.ready).toBe(false);
    expect(height).not.toHaveBeenCalled();
    expect(field.preparation.done).toBe(0);
  } finally {
    field.dispose();
    height.mockRestore();
  }
});

it('stores million-metre grass patches locally and keeps their world bounds visible', () => {
  const land = {
    ...createWilderness(42),
    heightAt: () => 1,
    climate: () => ({ relief: 0, moisture: 0, water: 1, wildness: 0 }),
  };
  const root = new THREE.Group();
  const camera = new THREE.PerspectiveCamera(65, 1.5, 0.1, 200);
  const player = new THREE.Vector3(1460970.1, 1, 6577.5);
  camera.position.copy(player).y += 1.6;
  camera.lookAt(player.x, 1, player.z - 5);
  const field = new GrassField(land, root, camera);
  try {
    settle(field, player);
    let visible = 0;
    const matrix = new THREE.Matrix4();
    root.traverseVisible((object) => {
      if (!(object instanceof THREE.InstancedMesh) || !object.count) return;
      visible++;
      expect(object.position.x).toBeGreaterThan(1460000);
      for (let i = 0; i < object.count; i++) {
        object.getMatrixAt(i, matrix);
        expect(Math.abs(matrix.elements[12]!)).toBeLessThan(1040);
        expect(Math.abs(matrix.elements[14]!)).toBeLessThan(1040);
        // A millimetre of local motion must survive the same float storage used by the GPU.
        const x = matrix.elements[12]!;
        expect(Math.abs(Math.fround(x + 0.001) - x - 0.001)).toBeLessThan(0.0001);
        matrix.premultiply(object.matrixWorld);
        expect(Math.abs(matrix.elements[12]! - player.x)).toBeLessThan(80);
      }
    });
    expect(visible).toBeGreaterThan(0);
  } finally {
    field.dispose();
  }
});
