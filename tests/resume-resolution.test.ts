import { afterEach, expect, it, vi } from 'vitest';
import { PerspectiveCamera, Vector2, WebGLRenderTarget } from 'three';
import { ResumeResolution } from '@/engine/render/resume-resolution';
import { ResolutionGovernor } from '@/engine/render/resolution';
import { InkRenderer } from '@/engine/render/renderer';

afterEach(() => vi.unstubAllGlobals());

it('limits only the first 320 ms after a long interruption', () => {
  const resume = new ResumeResolution();
  expect(resume.update(100, 16)).toBe(false);
  expect(resume.pixelBudget).toBe(Infinity);
  expect(resume.update(1000, 900)).toBe(true);
  expect(resume.pixelBudget).toBe(960 * 540);
  expect(resume.update(1159, 16)).toBe(false);
  expect(resume.update(1160, 1)).toBe(true);
  expect(resume.pixelBudget).toBe(1920 * 1080);
  expect(resume.update(1320, 16)).toBe(true);
  expect(resume.pixelBudget).toBe(Infinity);
  expect(resume.update(1336, 16)).toBe(false);
});

it('keeps ordinary cadence and short hitches full size, but restarts after another long pause', () => {
  const resume = new ResumeResolution();
  for (const gap of [8, 16, 33, 100, 250, 500]) {
    expect(resume.update(1000, gap)).toBe(false);
    expect(resume.pixelBudget).toBe(Infinity);
  }
  resume.update(2000, 1000);
  resume.update(2160, 160);
  expect(resume.update(3160, 1000)).toBe(true);
  expect(resume.pixelBudget).toBe(960 * 540);
  expect(resume.update(3500, 340)).toBe(true);
  expect(resume.pixelBudget).toBe(Infinity);
});

function fixture(w = 3840, h = 2160) {
  const size = new Vector2(w, h);
  let ratio = 1;
  const renderer = {
    domElement: { clientWidth: w, clientHeight: h },
    getSize: (out: Vector2) => out.copy(size),
    getPixelRatio: () => ratio,
    setDrawingBufferSize: vi.fn((x: number, y: number, r: number) => {
      size.set(x, y);
      ratio = r;
    }),
  };
  const effects = Object.fromEntries(
    ['precipitation', 'critters', 'steam', 'spray', 'smoke', 'birds', 'glow'].map((name) => [
      name,
      { setSize: vi.fn() },
    ]),
  );
  const resume = new ResumeResolution(),
    governor = new ResolutionGovernor();
  const fields = {
    renderer,
    ...effects,
    governor,
    resumeResolution: resume,
    resumeScale: 1,
    pixelBudget: 3.2e6,
    pixelRatio: 1,
    maxPixelRatio: 1,
    startScale: 1,
    quality: 'high',
    qualityDpr: 1,
    brushSpread: 2.1,
    rt: new WebGLRenderTarget(w, h),
    paintRt: new WebGLRenderTarget(w, h),
    brushRt: new WebGLRenderTarget(w, h),
    brush: { uniforms: { uTexel: { value: new Vector2() }, uSpread: { value: 0 }, uAspect: { value: 0 } } },
    post: {
      defines: {} as Record<string, string>,
      uniforms: { uRes: { value: new Vector2() }, uAspect: { value: 0 } },
      needsUpdate: false,
    },
    fxaa: { uniforms: { resolution: { value: new Vector2() } } },
    camera: new PerspectiveCamera(),
  };
  const ink = Object.assign(Object.create(InkRenderer.prototype), fields) as InkRenderer;
  return { ink, fields, renderer, resume, governor };
}

it('does not reset an unchanged drawing buffer and applies a real size change once', () => {
  const { ink, renderer, fields } = fixture();
  ink.resize();
  expect(renderer.setDrawingBufferSize).not.toHaveBeenCalled();
  renderer.domElement.clientWidth = 2560;
  renderer.domElement.clientHeight = 1440;
  ink.resize();
  expect(renderer.setDrawingBufferSize).toHaveBeenCalledExactlyOnceWith(2560, 1440, 1);
  expect(fields.rt.width).toBe(2560);
  expect(fields.brush.uniforms.uTexel.value.toArray()).toEqual([1 / 2560, 1 / 1440]);
  ink.resize();
  expect(renderer.setDrawingBufferSize).toHaveBeenCalledTimes(1);
});

it('restores full buffers and accurate size uniforms without changing the quality governor', () => {
  const { ink, fields, resume, governor } = fixture();
  resume.update(1000, 1000);
  ink.resize();
  expect(fields.rt.width).toBe(960);
  expect(fields.rt.height).toBe(540);
  expect(fields.post.uniforms.uRes.value.toArray()).toEqual([960, 540]);
  expect(fields.fxaa.uniforms.resolution.value.toArray()).toEqual([1 / 960, 1 / 540]);
  expect(ink.resolutionScale).toBe(0.25);
  expect(governor.scale).toBe(1);
  resume.update(1160, 160);
  ink.resize();
  expect(fields.paintRt.width).toBe(1920);
  expect(fields.paintRt.height).toBe(1080);
  resume.update(1320, 160);
  ink.resize();
  expect(fields.brushRt.width).toBe(3840);
  expect(fields.brushRt.height).toBe(2160);
  expect(fields.post.uniforms.uRes.value.toArray()).toEqual([3840, 2160]);
  expect(ink.resolutionScale).toBe(1);
  expect(fields.camera.aspect).toBe(16 / 9);
});

it('does not shrink an already small display during recovery', () => {
  const { ink, resume, renderer } = fixture(960, 540);
  resume.update(1000, 1000);
  ink.resize();
  expect(renderer.setDrawingBufferSize).not.toHaveBeenCalled();
  expect(ink.resolutionScale).toBe(1);
});

it('keeps the canvas stable across automatic resolution and recovery while resizing scene passes', () => {
  const { ink, fields, governor, resume, renderer } = fixture();
  for (const scale of [0.9, 1, 0.8, 0.5, 1]) {
    governor.scale = scale;
    ink['pixelRatio'] = scale;
    ink.resize();
    expect(fields.rt.width).toBe(Math.floor(3840 * scale));
    expect(fields.paintRt.width).toBe(fields.rt.width);
    expect(fields.brushRt.width).toBe(fields.rt.width);
    expect(fields.fxaa.uniforms.resolution.value.x).toBe(1 / fields.rt.width);
  }
  resume.update(1000, 1000);
  ink.resize();
  expect(fields.rt.width).toBe(960);
  expect(renderer.setDrawingBufferSize).not.toHaveBeenCalled();
  expect(renderer.getPixelRatio()).toBe(1);
});

it('still applies display and quality changes to the presentation buffer on high-DPI screens', () => {
  vi.stubGlobal('window', { devicePixelRatio: 2 });
  const { ink, fields, renderer } = fixture(1920, 1080);
  ink.setQuality('high');
  const outputRatio = renderer.getPixelRatio();
  expect(outputRatio).toBeGreaterThan(1);
  expect(outputRatio).toBeLessThanOrEqual(2);
  fields.governor.scale = 0.5;
  ink['pixelRatio'] = 1;
  renderer.setDrawingBufferSize.mockClear();
  ink.resize();
  expect(renderer.setDrawingBufferSize).not.toHaveBeenCalled();
  expect(renderer.getPixelRatio()).toBe(outputRatio);
  ink.setQuality('low');
  expect(renderer.setDrawingBufferSize).toHaveBeenCalledExactlyOnceWith(1920, 1080, 1);
  expect(fields.rt.width).toBe(1920);
});

it('preserves automatic quality when unrelated settings reapply the same quality', () => {
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  const { ink, fields, governor, renderer } = fixture();
  governor.scale = 0.7;
  ink['pixelRatio'] = 0.7;
  ink.setQuality('high');
  expect(governor.scale).toBe(0.7);
  expect(ink.resolutionScale).toBe(0.7);
  renderer.setDrawingBufferSize.mockClear();
  ink.setQuality('high');
  expect(renderer.setDrawingBufferSize).not.toHaveBeenCalled();
  ink.setQuality('low');
  expect(governor.scale).toBe(1);
  expect(fields.post.defines.CHEAP).toBe('');
  expect(fields.post.needsUpdate).toBe(true);
});
