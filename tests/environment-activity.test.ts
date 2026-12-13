import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { Critters } from '@/engine/render/critters';
import { Birds } from '@/engine/render/birds';
import { Steam } from '@/engine/render/steam';

function capture() {
  let scene: THREE.Scene;
  const render = vi.fn((value: THREE.Scene) => {
    scene = value;
  });
  return {
    renderer: { render } as unknown as THREE.WebGLRenderer,
    render,
    points: () => scene!.children as THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>[],
  };
}

it('sleeps absent insects, uploads only active seeds and rehomes them after a weather/position change', () => {
  const critters = new Critters(new THREE.Texture());
  const ground = vi.fn(() => 2);
  const levels = { fireflies: 0, butterflies: 0, windX: 0, windZ: 0 };
  const draw = capture(),
    camera = new THREE.PerspectiveCamera();
  critters.update(1, 0, 0, ground, levels);
  critters.render(draw.renderer, camera, 0);
  expect(ground).not.toHaveBeenCalled();
  expect(draw.render).not.toHaveBeenCalled();
  critters.update(1 / 60, 0, 0, ground, { ...levels, butterflies: 0.25 });
  critters.render(draw.renderer, camera, 0);
  const [flies, butterflies] = draw.points();
  expect(flies!.visible).toBe(false);
  expect(butterflies!.visible).toBe(true);
  expect(butterflies!.geometry.drawRange.count).toBe(9);
  // Each home samples the centre and four edges once, never per animation frame.
  expect(ground).toHaveBeenCalledTimes(9 * 5);
  critters.update(1 / 60, 0, 0, ground, { ...levels, butterflies: 0.25 });
  expect(ground).toHaveBeenCalledTimes(9 * 5);
  const pos = butterflies!.geometry.getAttribute('position') as THREE.BufferAttribute;
  expect(pos.updateRanges).toEqual([{ start: 0, count: 27 }]);
  const version = pos.version;
  critters.update(20, 2000, -2000, ground, levels);
  expect(pos.version).toBe(version);
  expect(butterflies!.visible).toBe(false);
  expect(butterflies!.geometry.drawRange.count).toBe(0);
  critters.update(1 / 60, 2000, -2000, ground, { ...levels, butterflies: 1, fireflies: 0.1 });
  expect(pos.version).toBeGreaterThan(version);
  expect(butterflies!.geometry.drawRange.count).toBe(36);
  expect(flies!.geometry.drawRange.count).toBe(22);
  const origin = butterflies!.getWorldPosition(new THREE.Vector3());
  for (let i = 0; i < 36; i++) {
    expect(Math.abs(origin.x + pos.getX(i) - 2000)).toBeLessThan(36);
    expect(Math.abs(origin.z + pos.getZ(i) + 2000)).toBeLessThan(36);
  }
  // Falling population neither draws nor uploads the stale tail from the larger swarm.
  critters.update(1 / 60, 2000, -2000, ground, { ...levels, butterflies: 0.1 });
  expect(butterflies!.geometry.drawRange.count).toBe(4);
  expect(pos.updateRanges).toEqual([{ start: 0, count: 12 }]);
  expect(flies!.visible).toBe(false);
  critters.dispose();
});

it('animates only present bird flocks, keeps their fade and wakes them near the new location', () => {
  const birds = new Birds(new THREE.Texture());
  const ground = vi.fn(() => 0),
    draw = capture(),
    camera = new THREE.PerspectiveCamera();
  birds.update(10, 0, 0, ground, 0);
  expect(ground).not.toHaveBeenCalled();
  birds.update(1 / 60, 0, 0, ground, 0.1);
  birds.render(draw.renderer, camera, 0);
  const geometry = draw.points()[0]!.geometry;
  expect(ground).toHaveBeenCalledTimes(1);
  expect(geometry.drawRange.count).toBe(11);
  expect(geometry.getAttribute('aAlpha').getX(0)).toBeCloseTo(0.3);
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  const version = pos.version;
  birds.update(20, 2000, -2000, ground, 0);
  expect(pos.version).toBe(version);
  expect(geometry.drawRange.count).toBe(0);
  birds.update(1 / 60, 2000, -2000, ground, 1);
  expect(geometry.drawRange.count).toBe(33);
  expect(pos.updateRanges).toEqual([{ start: 0, count: 99 }]);
  const origin = draw.points()[0]!.getWorldPosition(new THREE.Vector3());
  for (let i = 0; i < 33; i++) {
    expect(Math.abs(origin.x + pos.getX(i) - 2000)).toBeLessThan(280);
    expect(Math.abs(origin.z + pos.getZ(i) + 2000)).toBeLessThan(280);
  }
  birds.dispose();
});

it('keeps insects and birds in place when the viewer moves a centimetre on a distant continent', () => {
  const texture = new THREE.Texture();
  const birds = new Birds(texture);
  const insects = new Critters(texture);
  const camera = new THREE.PerspectiveCamera();
  const ground = () => 2;
  const sample = (x: number) => {
    const draw = capture();
    birds.update(0, x, -1048576, ground, 1);
    birds.render(draw.renderer, camera, 0);
    const flock = draw.points()[0]!;
    insects.update(0, x, -1048576, ground, { butterflies: 1, fireflies: 1, windX: 0, windZ: 0 });
    insects.render(draw.renderer, camera, 0);
    return [flock, ...draw.points()].map(points => {
      const local = points.geometry.getAttribute('position').getX(0);
      expect(Math.abs(local)).toBeLessThan(280);
      return points.getWorldPosition(new THREE.Vector3()).x + local;
    });
  };
  const before = sample(1048576);
  sample(1048576.01).forEach((x, i) => expect(x).toBeCloseTo(before[i]!, 4));
  birds.dispose();
  insects.dispose();
  texture.dispose();
});

it.each([true, false])('keeps distant plumes anchored when their order changes (chimney=%s)', (chimney) => {
  const steam = new Steam(new THREE.Texture(), chimney);
  const draw = capture();
  const camera = new THREE.PerspectiveCamera();
  const a = { x: 1048831.987, y: 25, z: -1048576.014, r: 0.3 };
  const b = { ...a, x: a.x + 2 };
  const sample = (swap: boolean) => {
    steam.set(swap ? [b, a] : [a, b], 1, 0, 0);
    steam.render(draw.renderer, camera, 1, 0);
    const points = draw.points()[0]!;
    const u = points.material.uniforms;
    const i = swap ? 1 : 0;
    const local = u.uSprings!.value[i];
    const origin = points.getWorldPosition(new THREE.Vector3());
    expect(origin.x + Math.fround(local.x)).toBeCloseTo(a.x, 4);
    expect(origin.z + Math.fround(local.z)).toBeCloseTo(a.z, 4);
    return u.uPhase!.value[i];
  };
  expect(sample(false)).toBe(sample(true));
  steam.dispose();
});

it('skips empty smoke sources while preserving sparse source slots and resuming their particles', () => {
  const smoke = new Steam(new THREE.Texture(), true);
  const draw = capture(),
    camera = new THREE.PerspectiveCamera();
  const source = { x: 1, y: 2, z: 3, r: 1 };
  smoke.set([{ ...source, opacity: 0 }], 1, 0, 0);
  smoke.render(draw.renderer, camera, 1, 0);
  expect(draw.render).not.toHaveBeenCalled();
  smoke.set([source], 1, 0, 0);
  smoke.render(draw.renderer, camera, 2, 0);
  const points = draw.points()[0]!;
  expect(points.geometry.drawRange.count).toBe(22);
  smoke.set(
    [
      { ...source, opacity: 0 },
      { ...source, x: 10 },
    ],
    1,
    0,
    0,
  );
  smoke.render(draw.renderer, camera, 3, 0);
  expect(points.geometry.drawRange.count).toBe(44);
  expect(points.material.uniforms.uSprings!.value[1].x).toBe(10);
  expect(points.material.uniforms.uTime!.value).toBe(3);
  smoke.set([], 1, 0, 0);
  draw.render.mockClear();
  smoke.render(draw.renderer, camera, 4, 0);
  expect(draw.render).not.toHaveBeenCalled();
  expect(points.geometry.drawRange.count).toBe(0);
  const warm = {
    render: () => {
      expect(points.geometry.drawRange.count).toBe(Infinity);
      throw Error('GPU lost');
    },
  } as unknown as THREE.WebGLRenderer;
  expect(() => smoke.warmUp(warm, camera)).toThrow('GPU lost');
  expect(points.geometry.drawRange.count).toBe(0);
  smoke.dispose();
});
