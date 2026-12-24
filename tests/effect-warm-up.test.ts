import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { Steam } from '@/engine/render/steam';
import { WakeField } from '@/engine/render/wake-field';
import { warmShaders } from '@/engine/render/warm-up';
import { SunShadows } from '@/engine/render/sun-shadows';
import { shared } from '@/engine/render/ink-material';
import { InkRenderer } from '@/engine/render/renderer';
import { makePaintScene } from '@/engine/render/paint-pass';
import { paintVert, postFrag } from '@/engine/render/paint-shader';
import { disposeTree } from '@/engine/resources';

it('reuses only one recent shadow map and redraws after a jump, light change or interruption', () => {
  const previous = [shared.uShadowMap.value, shared.uShadowTexel.value, shared.uShadowOn.value] as const;
  const matrix = shared.uShadowMatrix.value.clone();
  const shadows = new SunShadows();
  const draw = vi.spyOn(shadows, 'draw').mockImplementation(() => true);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const sun = new THREE.Vector3(1, 1, 0).normalize();
  const frame = (now: number) => {
    camera.updateMatrixWorld();
    shadows.update({} as THREE.WebGLRenderer, scene, camera, sun, undefined, now);
  };
  try {
    frame(0);
    const first = shared.uShadowMatrix.value.clone();
    camera.position.x += 0.12;
    frame(16);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(shared.uShadowMatrix.value.equals(first)).toBe(true);
    frame(32);
    expect(draw).toHaveBeenCalledTimes(2);
    camera.position.z += 25;
    frame(48);
    sun.set(0, 1, 1).normalize();
    frame(64);
    shared.uShadowOn.value = 0;
    frame(80);
    frame(120);
    expect(draw).toHaveBeenCalledTimes(6);
  } finally {
    shadows.dispose();
    [shared.uShadowMap.value, shared.uShadowTexel.value, shared.uShadowOn.value] = previous;
    shared.uShadowMatrix.value.copy(matrix);
  }
});

it('keeps all character probes until asynchronous preparation finishes, then removes them', async () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  scene.add(camera);
  const variants = new Set<string>();
  const wilderness = new Set<string>();
  const extras = new Set<string>();
  const renderer = {
    scene,
    camera,
    async prepareShaders() {
      await Promise.resolve();
      scene.traverse((object) => {
        if (object instanceof THREE.LineSegments) wilderness.add('web');
        if (!(object instanceof THREE.Mesh)) return;
        if (object.material instanceof THREE.MeshBasicMaterial) {
          if (object.material.transparent && !object.material.depthWrite) wilderness.add('ink-pool');
          return;
        }
        const defines = (object.material as THREE.ShaderMaterial).defines;
        if ('BOAT' in defines) wilderness.add('boat');
        if ('PROP_ALBEDO' in defines) extras.add(object instanceof THREE.InstancedMesh ? 'prop-instanced' : 'prop-mesh');
        if ('WIND' in defines && !('REEDS' in defines)) extras.add('wind-foliage');
        if ('FADED_ALBEDO' in defines) extras.add('faded-albedo');
        if ('DUO_FINISH' in defines) extras.add('duo-finish');
        if (object instanceof THREE.InstancedMesh) {
          if ('TREE' in defines && !object.instanceColor) wilderness.add('tree');
          if ('WATERWEED' in defines && !object.instanceColor) wilderness.add('weed');
          if ('FISH' in defines && object.instanceColor && object.geometry.hasAttribute('uv'))
            wilderness.add('fish');
        }
        const paint = (object.material as THREE.ShaderMaterial).defines.CHARACTER_PAINT !== undefined;
        const joints =
          object instanceof THREE.SkinnedMesh
            ? object.geometry.getAttribute('skinIndex').array.constructor.name
            : 'rigid';
        const cloth = (object.material as THREE.ShaderMaterial).defines.CLOTH !== undefined;
        const albedo = (object.material as THREE.ShaderMaterial).defines.CHARACTER_ALBEDO !== undefined;
        const kind = paint ? 'character' : 'plain';
        variants.add(`${albedo ? 'albedo-' : ''}${kind}:${cloth ? 'cloth' : 'bare'}:${joints}`);
      });
    },
  };
  const preparation = warmShaders(renderer as unknown as InkRenderer, vi.fn(), async () => {});
  expect(camera.children.length).toBeGreaterThan(0);
  await preparation;
  expect([...wilderness].sort()).toEqual(['boat', 'fish', 'ink-pool', 'tree', 'web', 'weed']);
  expect([...extras].sort()).toEqual(['duo-finish', 'faded-albedo', 'prop-instanced', 'prop-mesh', 'wind-foliage']);
  for (const kind of ['character', 'plain', 'albedo-character', 'albedo-plain'])
    for (const joints of ['rigid', 'Uint8Array', 'Uint16Array'])
      expect(variants.has(`${kind}:bare:${joints}`)).toBe(true);
  for (const kind of ['character', 'plain', 'albedo-character'])
    for (const joints of ['rigid', 'Uint8Array', 'Uint16Array'])
      expect(variants.has(`${kind}:cloth:${joints}`)).toBe(true);
  expect(scene.children).toEqual([camera]);
  expect(camera.children).toHaveLength(0);
});

it('prepares both steam programs without enabling an absent source', () => {
  const render = vi.fn();
  const renderer = { render } as unknown as THREE.WebGLRenderer;
  const camera = new THREE.PerspectiveCamera();
  for (const chimney of [false, true]) {
    const steam = new Steam(new THREE.Texture(), chimney);
    steam.warmUp(renderer, camera);
    expect(render).toHaveBeenCalledTimes(1);
    steam.render(renderer, camera, 10, 0);
    expect(render).toHaveBeenCalledTimes(1);
    steam.set([{ x: 0, y: 1, z: 0, r: 2 }], 1, 0, 0);
    steam.render(renderer, camera, 11, 0);
    expect(render).toHaveBeenCalledTimes(2);
    steam.dispose();
    render.mockClear();
  }
});

it('removes temporary probes if asynchronous compilation fails', async () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  scene.add(camera);
  const renderer = {
    scene,
    camera,
    prepareShaders: async () => {
      throw new Error('context lost');
    },
  } as unknown as InkRenderer;
  await expect(warmShaders(renderer, vi.fn(), async () => {})).rejects.toThrow('context lost');
  expect(scene.children).toEqual([camera]);
  expect(camera.children).toHaveLength(0);
});

it('precompiles shadow variants and restores scene materials even when compilation fails', async () => {
  const shadows = new SunShadows();
  const scene = new THREE.Scene();
  const material = new THREE.MeshBasicMaterial();
  const geometry = new THREE.BufferGeometry();
  const mesh = new THREE.Mesh(geometry, material);
  scene.add(mesh);
  const target = new THREE.WebGLRenderTarget(2, 2);
  const setRenderTarget = vi.fn();
  const renderer = {
    getRenderTarget: () => target,
    setRenderTarget,
    compileAsync: async () => {
      expect(mesh.material).not.toBe(material);
      await Promise.resolve();
      throw new Error('context lost');
    },
  } as unknown as THREE.WebGLRenderer;
  await expect(shadows.prepare(renderer, scene)).rejects.toThrow('context lost');
  expect(mesh.material).toBe(material);
  expect(setRenderTarget).toHaveBeenLastCalledWith(target);
  shadows.dispose();
  material.dispose();
  geometry.dispose();
  target.dispose();
});

it('prepares the ripple target without adding a wake or changing the render target', () => {
  const target = new THREE.WebGLRenderTarget(2, 2);
  const render = vi.fn();
  const setRenderTarget = vi.fn();
  const renderer = {
    render,
    setRenderTarget,
    getRenderTarget: () => target,
  } as unknown as THREE.WebGLRenderer;
  const wakes = new WakeField();
  wakes.warmUp(renderer);
  expect(setRenderTarget).toHaveBeenLastCalledWith(target);
  expect(render).toHaveBeenCalledTimes(1);
  expect(wakes.render(renderer, new THREE.Vector3(), 10)).toBe(false);
  expect(render).toHaveBeenCalledTimes(1);
  wakes.add(0, 0, 10, true, 1);
  expect(wakes.render(renderer, new THREE.Vector3(), 10.1)).toBe(true);
  expect(render).toHaveBeenCalledTimes(2);
  expect(wakes.render(renderer, new THREE.Vector3(), 13)).toBe(false);
  wakes.dispose();
  target.dispose();
});

it.each([false, true])(
  'warms sky, ordinary surfaces and water in one scene at the selected quality cheap=%s',
  async (cheap) => {
    const material = new THREE.ShaderMaterial({
      defines: { OTHER: 1 },
      uniforms: { uCheapPaint: { value: cheap } },
      vertexShader: paintVert,
      fragmentShader: postFrag,
      depthTest: false,
      depthWrite: false,
    });
    const postScene = makePaintScene(material);
    const layers = postScene.children as THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>[];
    expect(layers).toHaveLength(3);
    expect(layers[0]!.material.defines.PAINT_SKY).toBe(1);
    expect(layers[1]!.material).toBe(material);
    expect(layers[2]!.material.defines.PAINT_WATER).toBe(1);
    for (const layer of layers) {
      expect(layer.geometry).toBe(layers[0]!.geometry);
      expect(layer.material.uniforms).toBe(material.uniforms);
      expect(layer.material.fragmentShader).toBe(postFrag);
      expect(layer.material.vertexShader).toBe(paintVert);
      expect(layer.material.depthTest || layer.material.depthWrite).toBe(false);
    }
    const target = new THREE.WebGLRenderTarget(2, 2);
    const order: string[] = [];
    const setRenderTarget = vi.fn();
    const renderer = {
      getRenderTarget: () => target,
      setRenderTarget,
      async compileAsync(scene: THREE.Scene) {
        expect(scene).toBe(postScene);
        order.push(`compile:${material.uniforms.uCheapPaint!.value}`);
        await Promise.resolve();
        order.push('compiled');
      },
      render(scene: THREE.Scene) {
        expect(scene).toBe(postScene);
        order.push(`draw:${material.uniforms.uCheapPaint!.value}`);
      },
    };
    const ink = Object.assign(Object.create(InkRenderer.prototype), {
      renderer,
      post: material,
      paintRt: {},
      postScene,
      postCam: {},
      async waitForFrame(yieldFrame: () => Promise<void>) {
        await yieldFrame();
        order.push('ready');
      },
    }) as InkRenderer;
    await ink['preparePaint'](async () => {
      order.push('yield');
    });
    expect(order).toEqual([
      `compile:${cheap}`,
      'compiled',
      `draw:${cheap}`,
      'yield',
      'ready',
    ]);
    expect(material.uniforms.uCheapPaint!.value).toBe(cheap);
    expect(material.defines.OTHER).toBe(1);
    expect(setRenderTarget).toHaveBeenLastCalledWith(target);
    const freeQuad = vi.spyOn(layers[0]!.geometry, 'dispose');
    const freeMaterials = layers.map((layer) => vi.spyOn(layer.material, 'dispose'));
    disposeTree(postScene);
    expect(freeQuad).toHaveBeenCalledTimes(1);
    for (const free of freeMaterials) expect(free).toHaveBeenCalledTimes(1);
    target.dispose();
  },
);

it('restores the selected paint quality and target if asynchronous preparation fails', async () => {
  const post = new THREE.ShaderMaterial({ uniforms: { uCheapPaint: { value: true } } });
  const target = new THREE.WebGLRenderTarget(2, 2),
    setRenderTarget = vi.fn(),
    render = vi.fn();
  const ink = Object.assign(Object.create(InkRenderer.prototype), {
    post,
    paintRt: {},
    postScene: {},
    postCam: {},
    renderer: {
      getRenderTarget: () => target,
      setRenderTarget,
      render,
      async compileAsync() {
        throw Error('context lost');
      },
    },
  }) as InkRenderer;
  await expect(ink['preparePaint'](async () => {})).rejects.toThrow('context lost');
  expect(post.uniforms.uCheapPaint!.value).toBe(true);
  expect(render).not.toHaveBeenCalled();
  expect(setRenderTarget).toHaveBeenLastCalledWith(target);
  post.dispose();
  target.dispose();
});
