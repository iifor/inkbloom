import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { LandmarkBeacon, renderLandmarkBeacons } from '@/systems/landmark-beacon';

function fixture() {
  const materials: THREE.Material[] = [],
    geometries: THREE.BufferGeometry[] = [];
  const compile = vi.fn(async (scene: THREE.Scene) => {
    scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        materials.push(object.material);
        geometries.push(object.geometry);
      }
    });
  });
  const render = vi.fn();
  const renderer = {
    compileAsync: compile,
    render,
    getRenderTarget: () => ({ width: 1280, height: 960 }),
  } as unknown as THREE.WebGLRenderer;
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(1460970.1, 26.1, 6577.5);
  camera.rotation.y = -0.574;
  return { renderer, camera, texture: new THREE.Texture(), compile, render, materials, geometries };
}

it('prepares both beacon programs once per renderer and never adds a probe to gameplay', async () => {
  const f = fixture();
  const disposed = vi.fn();
  f.render.mockImplementation((scene: THREE.Scene) => {
    expect(f.compile).toHaveBeenCalledOnce();
    expect(f.materials).toHaveLength(2);
    expect(f.materials.map((m) => m.side)).toEqual([THREE.DoubleSide, THREE.FrontSide]);
    for (const material of f.materials) material.addEventListener('dispose', disposed);
    for (const geometry of f.geometries) geometry.addEventListener('dispose', disposed);
    scene.updateMatrixWorld(true);
    const position = scene.children[0]!.getWorldPosition(new THREE.Vector3());
    expect(position.distanceTo(f.camera.position)).toBeCloseTo(Math.hypot(4, 12));
  });
  await LandmarkBeacon.prepare(f.renderer, f.camera, f.texture);
  // Release the two temporary geometries, retain the two linked material programs.
  expect(disposed).toHaveBeenCalledTimes(2);
  await LandmarkBeacon.prepare(f.renderer, f.camera, f.texture);
  expect(f.compile).toHaveBeenCalledOnce();
  expect(f.render).toHaveBeenCalledOnce();
  renderLandmarkBeacons(f.renderer, f.camera, f.texture);
  expect(f.render).toHaveBeenCalledOnce();
  const second = fixture();
  await LandmarkBeacon.prepare(second.renderer, second.camera, second.texture);
  expect(second.compile).toHaveBeenCalledOnce();
});

it('releases a failed preparation and allows a retry', async () => {
  const f = fixture(),
    disposed = vi.fn();
  f.compile.mockImplementationOnce(async (scene: THREE.Scene) => {
    scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.material.addEventListener('dispose', disposed);
        object.geometry.addEventListener('dispose', disposed);
      }
    });
    throw new Error('compile failed');
  });
  await expect(LandmarkBeacon.prepare(f.renderer, f.camera, f.texture)).rejects.toThrow('compile failed');
  expect(disposed).toHaveBeenCalledTimes(4);
  renderLandmarkBeacons(f.renderer, f.camera, f.texture);
  expect(f.render).not.toHaveBeenCalled();
  await LandmarkBeacon.prepare(f.renderer, f.camera, f.texture);
  expect(f.compile).toHaveBeenCalledTimes(2);
  expect(f.render).toHaveBeenCalledOnce();
});
