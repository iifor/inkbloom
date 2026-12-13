import * as THREE from 'three';
import { expect, it } from 'vitest';
import { Precipitation } from '@/engine/render/precipitation';

it('keeps the same snow pool and sub-centimetre camera phase on distant terrain', () => {
  const depth = new THREE.Texture();
  const weather = new Precipitation(depth);
  const camera = new THREE.PerspectiveCamera(56, 16 / 9);
  const parent = new THREE.Group();
  parent.position.set(1_310_720, 72, -1_460_970);
  parent.add(camera);
  const look = { rain: 0, snowfall: 0.36, windX: 3, windZ: 1, night: 0, litter: 0, litterSeason: 0 };
  let snow: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  const r = {
    render: (scene: THREE.Scene) => {
      const active = scene.children.filter(o => o.visible);
      expect(active).toHaveLength(1);
      expect(active[0]).toBeInstanceOf(THREE.Points);
      snow = active[0] as typeof snow;
    },
  } as unknown as THREE.WebGLRenderer;
  const sample = () => {
    parent.updateMatrixWorld(true);
    weather.render(r, camera, look, 1);
    const { uSnowEye, uDepth } = snow!.material.uniforms;
    expect(uDepth!.value).toBe(depth);
    return (uSnowEye!.value as THREE.Vector3).clone();
  };
  try {
    const start = sample();
    expect(start.toArray().every(n => Math.abs(n) < 36)).toBe(true);
    const pool = snow!.geometry;
    camera.position.set(0.003, 0.004, -0.005);
    expect(sample().sub(start).distanceTo(camera.position)).toBeLessThan(1e-8);
    parent.position.x += 36;
    expect(sample().sub(start).distanceTo(camera.position)).toBeLessThan(1e-8);
    expect(snow!.geometry).toBe(pool);
    look.snowfall = 0;
    weather.render(r, camera, look, 2);
    expect(snow!.visible).toBe(false);
  } finally {
    weather.dispose();
    depth.dispose();
  }
});
