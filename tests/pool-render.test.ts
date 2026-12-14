import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { InkRenderer } from '@/engine/render/renderer';
import { WakeField } from '@/engine/render/wake-field';
import { WaterSpray } from '@/engine/render/water-spray';
import { Steam } from '@/engine/render/steam';
import { WATER_LEVEL } from '@/world/wilderness/water-level';

const x = 1_310_198.437, z = -156.115, level = 35.94;

it('drifts only river rings and stirs steam only over raised spring water', () => {
  const velocity = vi.fn(() => ({ x: 0.35, z: 0.8 }));
  const wakes = { add: vi.fn() }, spray = { add: vi.fn() }, steam = { disturb: vi.fn() };
  const ink = Object.assign(Object.create(InkRenderer.prototype), {
    riverVelocity: velocity, wakes, spray, steam,
  }) as InkRenderer;
  ink.ripple(x, z, true, 0.5, level);
  ink.waterSplash(x, z, 0.5, 0, 0, undefined, level);
  expect(velocity).not.toHaveBeenCalled();
  expect(wakes.add).toHaveBeenCalledWith(x, z, expect.any(Number), true, 0.5, undefined, undefined);
  expect(spray.add).toHaveBeenCalledWith(x, z, expect.any(Number), 0.5, 0, 0, undefined, level);
  expect(steam.disturb).toHaveBeenCalledWith(x, z, spray.add.mock.calls[0]![2], 0.5);
  ink.ripple(x, z, true, 0.75);
  ink.waterSplash(x, z, 0.75, 0.35, 0.8);
  expect(wakes.add).toHaveBeenLastCalledWith(x, z, expect.any(Number), true, 0.75, 0.35, 0.8);
  expect(spray.add).toHaveBeenLastCalledWith(x, z, expect.any(Number), 0.75, 0.35, 0.8, undefined, WATER_LEVEL);
  expect(steam.disturb).toHaveBeenCalledTimes(1);
});

function recorder() {
  let uniforms!: THREE.ShaderMaterial['uniforms'];
  let scene!: THREE.Scene;
  const renderer = {
    setRenderTarget() {},
    render(value: THREE.Scene) {
      scene = value;
      uniforms = ((scene.children[0] as THREE.Mesh).material as THREE.ShaderMaterial).uniforms;
    },
  } as unknown as THREE.WebGLRenderer;
  return { renderer, uniforms: () => uniforms, scene: () => scene };
}

it('keeps a wake and swimmer trail fixed when the distant render origin changes', () => {
  const field = new WakeField(), out = recorder(), eye = new THREE.Vector3(x, level + 1, z);
  field.add(x, z, 10, true, 0.55);
  field.swimmer(x, z, 10, 1.5, 1.2, 0, 0);
  const origin = new THREE.Vector2();
  for (const ox of [1_310_208, 1_310_720]) {
    origin.set(ox, -512);
    expect(field.render(out.renderer, eye, 10.3, origin)).toBe(true);
    for (const stamp of [out.uniforms().uWakes!.value[0], out.uniforms().uTrail!.value[0], out.uniforms().uBow!.value]) {
      expect(Math.fround(stamp.x) + ox).toBeCloseTo(x, 4);
      expect(Math.fround(stamp.y) + origin.y).toBeCloseTo(z, 4);
      expect((stamp.x - field.bounds.x) / field.bounds.z).toBeCloseTo(0.5, 2);
    }
  }
  expect(field.render(out.renderer, eye, 12.5, origin)).toBe(false);
  field.dispose();
});

it('launches visible droplets and displaces vapour at the same elevated point', () => {
  const depth = new THREE.Texture(), spray = new WaterSpray(depth), steam = new Steam(depth);
  const camera = new THREE.PerspectiveCamera(52, 16/9, 0.05, 50), out = recorder();
  camera.position.set(x, level + 0.45, z + 4);
  camera.updateMatrixWorld(true);
  spray.add(x, z, 2, 0.65, 0.3, 0, undefined, level);
  spray.add(x, z, 2, 0.65, 0, 0);
  spray.render(out.renderer, camera, 2.18, 0, new THREE.Vector3(0, 1, 0));
  expect(((out.scene().children[0] as THREE.Mesh).geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(1);
  expect(out.uniforms().uFlow!.value[0].z).toBe(level);
  expect(out.uniforms().uFlow!.value[1].z).toBe(WATER_LEVEL);
  const verifyPosition = (p: THREE.Vector4) => {
    expect(Math.fround(p.x) + out.scene().position.x).toBeCloseTo(x, 4);
    expect(Math.fround(p.y) + out.scene().position.z).toBeCloseTo(z, 4);
    expect(p.z).toBe(2);
    expect(p.w).toBe(0.65);
  };
  verifyPosition(out.uniforms().uBursts!.value[0]);
  steam.disturb(x, z, 2, 0.65);
  steam.set([{ x, y: level, z, r: 3.7 }], 0.6, 1.2, 0.3);
  steam.render(out.renderer, camera, 2.18, 0);
  verifyPosition(out.uniforms().uPulses!.value[0]);
  steam.dispose();
  spray.dispose();
  depth.dispose();
});
