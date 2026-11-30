import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { Precipitation, type PrecipitationLook } from '@/engine/render/precipitation';

const clear: PrecipitationLook = {
  rain: 0,
  snowfall: 0,
  windX: 0,
  windZ: 0,
  night: 0,
  litter: 0,
  litterSeason: 0,
};

it('prepares rain, snow, litter and lightning even on a clear day, without leaving phantom weather', async () => {
  const weather = new Precipitation(new THREE.Texture());
  const camera = new THREE.PerspectiveCamera();
  let objects: THREE.Object3D[] = [];
  const render = vi.fn();
  const renderer = {
    render,
    compileAsync: async (scene: THREE.Scene) => {
      objects = [...scene.children];
      expect(objects).toHaveLength(4);
      expect(objects.every((o) => o.visible)).toBe(true);
      await Promise.resolve();
    },
  } as unknown as THREE.WebGLRenderer;
  weather.render(renderer, camera, { ...clear, rain: 1 }, 1);
  await weather.prepare(renderer, camera);
  expect(objects.map((o) => o.visible)).toEqual([true, false, false, false]);
  weather.warmUp(renderer, camera);
  expect(objects.map((o) => o.visible)).toEqual([true, false, false, false]);
  render.mockClear();
  weather.render(renderer, camera, clear, 2);
  expect(render).not.toHaveBeenCalled();
  weather.dispose();
});

it('restores hidden precipitation variants when compilation fails', async () => {
  const weather = new Precipitation(new THREE.Texture());
  const camera = new THREE.PerspectiveCamera();
  let scene: THREE.Scene;
  const renderer = {
    render: () => {},
    compileAsync: async (value: THREE.Scene) => {
      scene = value;
      throw Error('context lost');
    },
  } as unknown as THREE.WebGLRenderer;
  weather.render(renderer, camera, { ...clear, snowfall: 1 }, 1);
  await expect(weather.prepare(renderer, camera)).rejects.toThrow('context lost');
  expect(scene!.children.map((o) => o.visible)).toEqual([false, true, false, false]);
  weather.dispose();
});

it('keeps a lightning program resident while bolts retain independent alpha and the live depth texture', () => {
  const depth = new THREE.Texture(),
    weather = new Precipitation(depth);
  const camera = new THREE.PerspectiveCamera();
  let scene: THREE.Scene;
  const renderer = {
    render: (value: THREE.Scene) => {
      scene = value;
    },
  } as unknown as THREE.WebGLRenderer;
  weather.strike({ x: 1, y: 0, z: 1 }, 1);
  weather.strike({ x: 2, y: 0, z: 2 }, 2);
  weather.render(renderer, camera, clear, 1);
  const lines = scene!.children.filter((o) => o instanceof THREE.LineSegments) as THREE.LineSegments<
    THREE.BufferGeometry,
    THREE.ShaderMaterial
  >[];
  const template = lines.find((o) => !o.visible && o.material.blending === THREE.AdditiveBlending)!;
  const bolts = lines.filter(
    (o) => o !== template && o.material.fragmentShader === template.material.fragmentShader,
  );
  expect(bolts).toHaveLength(2);
  expect(bolts[0]!.material.uniforms.uAlpha).not.toBe(bolts[1]!.material.uniforms.uAlpha);
  for (const line of bolts) expect(line.material.uniforms.uDepth!.value).toBe(depth);
  const release = vi.spyOn(template.material, 'dispose');
  expect(release).not.toHaveBeenCalled();
  weather.dispose();
  expect(release).toHaveBeenCalledOnce();
});
