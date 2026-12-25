import { Bone, BufferGeometry, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, ShaderMaterial, SkinnedMesh, Vector3 } from 'three';
import type { Camera, WebGLRenderer } from 'three';
import { expect, it, vi } from 'vitest';
import { InkRenderer } from '@/engine/render/renderer';
import { SunShadows } from '@/engine/render/sun-shadows';
import { shared } from '@/engine/render/ink-material';

it('reuses one airborne shadow frame only within the motion, light and age limits', () => {
  const map = shared.uShadowMap.value, on = shared.uShadowOn.value, texel = shared.uShadowTexel.value;
  const matrix = shared.uShadowMatrix.value.clone();
  const shadows = new SunShadows();
  const draw = vi.spyOn(shadows, 'draw').mockImplementation(() => true);
  const scene = new Scene(), camera = new PerspectiveCamera();
  const sun = new Vector3(0, 1, 1).normalize();
  const update = (x: number, time: number, height = 24) => {
    camera.position.x = x;
    camera.updateMatrixWorld();
    return shadows.update({} as WebGLRenderer, scene, camera, sun, undefined, time, height);
  };
  try {
    expect(update(0, 0)).toBe(true);
    const first = shared.uShadowMatrix.value.clone();
    expect(update(1.5, 16)).toBe(false);
    expect(shared.uShadowMatrix.value.equals(first)).toBe(true);
    expect(update(1.8, 19)).toBe(true);
    expect(update(3, 28, 0)).toBe(true);
    expect(update(7, 44)).toBe(true);
    expect(update(8, 79)).toBe(true);
    sun.set(0.2, 1, 1).normalize();
    expect(update(8, 95)).toBe(true);
    expect(draw).toHaveBeenCalledTimes(6);
  } finally {
    draw.mockRestore();
    shadows.dispose();
    shared.uShadowMap.value = map;
    shared.uShadowOn.value = on;
    shared.uShadowTexel.value = texel;
    shared.uShadowMatrix.value.copy(matrix);
  }
});

it('traverses a moving scene once per view, including cached and disabled shadows', () => {
  const scene = new Scene();
  const body = new Group();
  const bone = new Bone();
  body.add(bone);
  const camera = new PerspectiveCamera();
  const spectator = new PerspectiveCamera();
  scene.add(body, camera);
  const updates = vi.spyOn(scene, 'updateMatrixWorld');
  const poses: number[] = [];
  const gl = {
    state: { buffers: { depth: { setMask() {} } } },
    setRenderTarget() {},
    clear() {},
    render(s: Scene, c: Camera) {
      // Mirror the two independent auto-update checks in Three's WebGLRenderer.
      if (s.matrixWorldAutoUpdate) s.updateMatrixWorld();
      if (!c.parent && c.matrixWorldAutoUpdate) c.updateMatrixWorld();
      poses.push(bone.matrixWorld.elements[12]);
    },
  } as unknown as WebGLRenderer;
  const ink = Object.assign(Object.create(InkRenderer.prototype), { scene, renderer: gl }) as InkRenderer;
  const map = shared.uShadowMap.value, on = shared.uShadowOn.value, texel = shared.uShadowTexel.value;
  const matrix = shared.uShadowMatrix.value.clone();
  const shadows = new SunShadows();
  const sun = new Vector3(0, 1, 1).normalize();
  const material = new MeshBasicMaterial();
  try {
    body.position.x = 1;
    bone.position.x = 2;
    const fresh = shadows.update(gl, scene, camera, sun, undefined, 0);
    expect(fresh).toBe(true);
    ink['drawScene'](camera, fresh);
    expect(camera.visible).toBe(true);
    body.position.x = 2;
    const cached = shadows.update(gl, scene, camera, sun, undefined, 16);
    expect(cached).toBe(false);
    ink['drawScene'](camera, cached);
    bone.position.x = 3;
    ink['drawScene'](camera, false);
    spectator.position.x = 100;
    body.position.x = 3;
    spectator.updateMatrixWorld();
    ink['drawScene'](spectator, shadows.update(gl, scene, spectator, sun, undefined, 32));
    expect(poses).toEqual([3, 3, 4, 5, 6, 6]);
    expect(updates).toHaveBeenCalledTimes(4);
    expect(scene.matrixWorldAutoUpdate).toBe(true);

    gl.render = () => { throw new Error('render failed'); };
    scene.overrideMaterial = material;
    expect(() => shadows.draw(gl, scene, camera)).toThrow('render failed');
    expect(scene.overrideMaterial).toBe(material);
    expect(camera.visible).toBe(true);
    expect(() => ink['drawScene'](camera, true)).toThrow('render failed');
    expect(scene.matrixWorldAutoUpdate).toBe(true);
    scene.matrixWorldAutoUpdate = false;
    expect(() => ink['drawScene'](camera, false)).toThrow('render failed');
    expect(scene.matrixWorldAutoUpdate).toBe(false);
  } finally {
    updates.mockRestore();
    shadows.dispose();
    material.dispose();
    shared.uShadowMap.value = map;
    shared.uShadowOn.value = on;
    shared.uShadowTexel.value = texel;
    shared.uShadowMatrix.value.copy(matrix);
  }
});

it('uses a discard-free depth shader and caches static shadows while redrawing dynamic SkinnedMeshes', () => {
  const map = shared.uShadowMap.value, on = shared.uShadowOn.value, texel = shared.uShadowTexel.value;
  const matrix = shared.uShadowMatrix.value.clone();
  const shadows = new SunShadows();
  const staticMesh = new Mesh(new BufferGeometry(), new MeshBasicMaterial());
  const dynamicMesh = new SkinnedMesh(new BufferGeometry(), new MeshBasicMaterial());
  const scene = new Scene(), camera = new PerspectiveCamera();
  scene.add(staticMesh, dynamicMesh);
  const sun = new Vector3(0, 1, 1).normalize();
  const rawGl = {
    READ_FRAMEBUFFER: 1,
    DRAW_FRAMEBUFFER: 2,
    DEPTH_BUFFER_BIT: 256,
    NEAREST: 9728,
    SCISSOR_TEST: 3089,
    isEnabled: vi.fn(() => true),
    disable: vi.fn(),
    enable: vi.fn(),
    bindFramebuffer: vi.fn(),
    blitFramebuffer: vi.fn(),
  };
  const fbos = new Map<object, { __webglFramebuffer: object }>();
  let staticDraws = 0, dynamicDraws = 0;
  const gl = {
    state: { buffers: { depth: { setMask() {} } } },
    getContext: () => rawGl,
    properties: {
      get(target: object) {
        let entry = fbos.get(target);
        if (!entry) fbos.set(target, (entry = { __webglFramebuffer: {} }));
        return entry;
      },
    },
    setRenderTarget() {},
    clear() {},
    render() {
      if (staticMesh.visible) staticDraws++;
      if (dynamicMesh.visible) dynamicDraws++;
    },
  } as unknown as WebGLRenderer;
  try {
    expect((shadows['material'] as ShaderMaterial).fragmentShader).not.toContain('discard');
    // Frame 0: draws static into staticRt, blits, then draws dynamic into rt.
    camera.position.set(0, 0, 0);
    camera.updateMatrixWorld();
    expect(shadows.update(gl, scene, camera, sun, undefined, 0)).toBe(true);
    expect(staticDraws).toBe(1);
    expect(dynamicDraws).toBe(1);
    expect(rawGl.blitFramebuffer).toHaveBeenCalledTimes(1);
    expect(rawGl.disable).toHaveBeenCalledWith(rawGl.SCISSOR_TEST);
    expect(rawGl.enable).toHaveBeenCalledWith(rawGl.SCISSOR_TEST);
    // Frame at t=50 ms, moved 0.8 m (< 1.8 m static reuse radius): reuses static cache, only redraws dynamic.
    camera.position.set(0.8, 0, 0);
    camera.updateMatrixWorld();
    expect(shadows.update(gl, scene, camera, sun, undefined, 50)).toBe(true);
    expect(staticDraws).toBe(1);
    expect(dynamicDraws).toBe(2);
    expect(rawGl.blitFramebuffer).toHaveBeenCalledTimes(2);
    // Frame at t=500 ms (> 400 ms TTL): refreshes static cache too.
    camera.position.set(0.9, 0, 0);
    camera.updateMatrixWorld();
    expect(shadows.update(gl, scene, camera, sun, undefined, 500)).toBe(true);
    expect(staticDraws).toBe(2);
    expect(dynamicDraws).toBe(3);
    expect(staticMesh.visible).toBe(true);
    expect(dynamicMesh.visible).toBe(true);
  } finally {
    shadows.dispose();
    staticMesh.geometry.dispose();
    (staticMesh.material as MeshBasicMaterial).dispose();
    dynamicMesh.geometry.dispose();
    (dynamicMesh.material as MeshBasicMaterial).dispose();
    shared.uShadowMap.value = map;
    shared.uShadowOn.value = on;
    shared.uShadowTexel.value = texel;
    shared.uShadowMatrix.value.copy(matrix);
  }
});
