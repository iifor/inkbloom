import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { Critters } from '@/engine/render/critters';
import { Birds } from '@/engine/render/birds';
import { WaterSpray } from '@/engine/render/water-spray';
import { BrushSpray } from '@/engine/render/brush-spray';

function snapshot(scene: THREE.Scene) {
  return scene.children.map((object) => {
    const mesh = object as THREE.Mesh;
    return {
      visible: object.visible,
      ...mesh.geometry.drawRange,
      instances: (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount,
      slots: Array.from(mesh.geometry.getAttribute('aBurst')?.array ?? []),
    };
  });
}

for (const kind of ['critters', 'birds', 'water', 'brush'] as const) {
  it.each([false, true])(`warms sleeping ${kind} without waking it, render failure=%s`, async (fail) => {
    const depth = new THREE.Texture(),
      camera = new THREE.PerspectiveCamera();
    const effect =
      kind === 'critters'
        ? new Critters(depth)
        : kind === 'birds'
          ? new Birds(depth)
          : kind === 'water'
            ? new WaterSpray(depth)
            : new BrushSpray(depth);
    if (effect instanceof Critters)
      effect.update(0, 0, 0, () => 0, { fireflies: 0, butterflies: 0, windX: 0, windZ: 0 });
    if (effect instanceof Birds) effect.update(0, 0, 0, () => 0, 0);
    let scene!: THREE.Scene;
    const compileAsync = vi.fn(async (value: THREE.Scene) => {
      scene = value;
    });
    const render = vi.fn((value: THREE.Scene) => {
      expect(value).toBe(scene);
      for (const object of snapshot(value)) {
        expect(object.visible).toBe(true);
        expect(object.count).toBeGreaterThan(0);
        if (object.instances !== undefined) expect(object.instances).toBeGreaterThan(0);
        expect(object.slots.every((slot) => slot >= 0 && slot < 12)).toBe(true);
      }
      if (fail) throw Error('context lost');
    });
    const renderer = { compileAsync, render } as unknown as THREE.WebGLRenderer;
    await effect.prepare(renderer, camera);
    const before = snapshot(scene);
    if (fail) expect(() => effect.warmUp(renderer, camera)).toThrow('context lost');
    else effect.warmUp(renderer, camera);
    expect(snapshot(scene)).toEqual(before);
    render.mockClear();
    if (effect instanceof WaterSpray) effect.render(renderer, camera, 10, 0, new THREE.Vector3(0, 1, 0));
    else effect.render(renderer, camera, 0);
    expect(render).not.toHaveBeenCalled();
    effect.dispose();
    depth.dispose();
  });
}
