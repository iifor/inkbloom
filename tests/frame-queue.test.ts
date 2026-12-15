import { expect, it, vi } from 'vitest';
import { GpuFrameQueue } from '@/engine/render/frame-queue';
import { PassTimer } from '@/engine/render/pass-timer';
import { ResumeResolution } from '@/engine/render/resume-resolution';
import { InkRenderer } from '@/engine/render/renderer';
import { Loop } from '@/game/loop';

function fixture() {
  let next = 0;
  const status = new Map<WebGLSync, number>();
  const gl = {
    SYNC_GPU_COMMANDS_COMPLETE: 1,
    ALREADY_SIGNALED: 2,
    CONDITION_SATISFIED: 3,
    TIMEOUT_EXPIRED: 4,
    WAIT_FAILED: 5,
    isContextLost: vi.fn(() => false),
    clientWaitSync: vi.fn((sync: WebGLSync, _flags: number, _timeout: number) => status.get(sync) ?? 4),
    fenceSync: vi.fn(() => ({ id: ++next }) as WebGLSync | null),
    deleteSync: vi.fn(),
    flush: vi.fn(),
  };
  const queue = new GpuFrameQueue(gl as unknown as WebGL2RenderingContext);
  return { gl, queue, status, fences: () => gl.fenceSync.mock.results.map((r) => r.value as WebGLSync) };
}

it('allows four in-flight frames and polls them without a blocking wait', () => {
  const h = fixture();
  for (let i = 0; i < 4; i++) {
    expect(h.queue.ready()).toBe(true);
    h.queue.submitted();
  }
  for (let i = 0; i < 20; i++) expect(h.queue.ready()).toBe(false);
  expect(h.gl.fenceSync).toHaveBeenCalledTimes(4);
  expect(h.gl.flush).toHaveBeenCalledOnce();
  expect(h.queue.deferred).toBe(20);
  expect(h.queue.depth).toBe(4);
  expect(h.gl.clientWaitSync.mock.calls.every((args) => args[1] === 0 && args[2] === 0)).toBe(true);
  h.status.set(h.fences()[0]!, h.gl.CONDITION_SATISFIED);
  expect(h.queue.ready()).toBe(true);
  expect(h.gl.deleteSync).toHaveBeenCalledWith(h.fences()[0]);
  h.queue.submitted();
  expect(h.queue.ready()).toBe(false);
  expect(h.gl.flush).toHaveBeenCalledTimes(2);
});

it('leaves normal animation-frame presentation to the browser while capacity remains', () => {
  const h = fixture();
  for (let i = 0; i < 60; i++) {
    if (i >= 2) h.status.set(h.fences()[i - 2]!, h.gl.ALREADY_SIGNALED);
    expect(h.queue.ready()).toBe(true);
    h.queue.submitted();
  }
  expect(h.queue.depth).toBe(2);
  expect(h.queue.deferred).toBe(0);
  expect(h.gl.flush).not.toHaveBeenCalled();
});

it('keeps drawing when completion notifications arrive four updates behind', () => {
  const h = fixture();
  for (let i = 0; i < 20; i++) {
    if (i >= 4) h.status.set(h.fences()[i - 4]!, h.gl.CONDITION_SATISFIED);
    expect(h.queue.ready()).toBe(true);
    h.queue.submitted();
  }
  expect(h.gl.fenceSync).toHaveBeenCalledTimes(20);
  expect(h.gl.deleteSync).toHaveBeenCalledTimes(16);
  expect(h.queue.ready()).toBe(false);
});

it('releases every completed fence and all remaining fences on disposal', () => {
  const h = fixture();
  for (let i = 0; i < 3; i++) h.queue.submitted();
  h.status.set(h.fences()[0]!, h.gl.ALREADY_SIGNALED);
  h.status.set(h.fences()[1]!, h.gl.CONDITION_SATISFIED);
  expect(h.queue.ready()).toBe(true);
  expect(h.gl.deleteSync).toHaveBeenCalledTimes(2);
  h.queue.dispose();
  h.queue.dispose();
  expect(h.gl.deleteSync).toHaveBeenCalledTimes(3);
  expect(h.queue.ready()).toBe(true);
});

it('clears lost-context fences and resumes tracking after restoration', () => {
  const h = fixture();
  h.queue.submitted();
  h.gl.isContextLost.mockReturnValue(true);
  expect(h.queue.ready()).toBe(false);
  h.queue.submitted();
  expect(h.gl.fenceSync).toHaveBeenCalledTimes(1);
  expect(h.gl.deleteSync).toHaveBeenCalledTimes(1);
  h.gl.isContextLost.mockReturnValue(false);
  expect(h.queue.ready()).toBe(true);
  h.queue.submitted();
  expect(h.gl.fenceSync).toHaveBeenCalledTimes(2);
});

it.each(['wait', 'allocation'])('fails open on %s errors instead of freezing output', (failure) => {
  const h = fixture();
  h.queue.submitted();
  if (failure === 'wait') {
    h.status.set(h.fences()[0]!, h.gl.WAIT_FAILED);
    expect(h.queue.ready()).toBe(true);
  } else {
    h.gl.fenceSync.mockReturnValueOnce(null);
    h.queue.submitted();
  }
  const fences = h.gl.fenceSync.mock.calls.length;
  for (let i = 0; i < 5; i++) {
    expect(h.queue.ready()).toBe(true);
    h.queue.submitted();
  }
  expect(h.gl.fenceSync).toHaveBeenCalledTimes(fences);
  expect(h.gl.deleteSync).toHaveBeenCalledTimes(1);
  h.gl.isContextLost.mockReturnValue(true);
  expect(h.queue.ready()).toBe(false);
  h.gl.isContextLost.mockReturnValue(false);
  h.queue.submitted();
  expect(h.gl.fenceSync).toHaveBeenCalledTimes(fences + 1);
});

function rendererFixture() {
  const h = fixture();
  const draw = vi.fn();
  const renderer = Object.assign(Object.create(InkRenderer.prototype) as object, {
    camera: { visible: true },
    frameQueue: h.queue,
    timer: new PassTimer(),
    resumeResolution: new ResumeResolution(),
    draw,
    renderer: { info: { render: { calls: 4, triangles: 200 } } },
    frameStats: { frames: 0, calls: 0, triangles: 0 },
  }) as unknown as InkRenderer;
  return { ...h, draw, renderer };
}

it('attributes polling and submission separately and does not downscale after a blocked fence', () => {
  const h = rendererFixture();
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  try {
    const r = h.renderer;
    r.passTimes = new Map();
    h.gl.fenceSync.mockImplementationOnce(() => {
      now += 678;
      return {} as WebGLSync;
    });
    expect(r.renderFrame()).toBe(true);
    expect(r['resumeResolution'].update(690, 690)).toBe(false);
    h.gl.clientWaitSync.mockImplementationOnce(() => {
      now += 3;
      return h.gl.TIMEOUT_EXPIRED;
    });
    for (let i = 0; i < 3; i++) expect(r.renderFrame()).toBe(true);
    expect(r.renderFrame()).toBe(false);
    expect(r.pendingGpuFrames).toBe(4);
    expect(r.deferredGpuFrames).toBe(1);
    expect(r.submissionTimes.get('(queue submit)')).toBe(678);
    expect(r.submissionTimes.get('(queue poll)')).toBe(3);
    r.passTimes = null;
  } finally {
    clock.mockRestore();
  }
});

it('continues input and simulation and draws the latest state when capacity returns', () => {
  const h = rendererFixture();
  let input = 0,
    world = 0;
  const drawn: number[] = [];
  h.draw.mockImplementation(() => drawn.push(world));
  const loop = new Loop(
    [{ id: 'world', update: () => world++ }],
    () => input++,
    () => {
      h.renderer.renderFrame();
    },
    vi.fn(),
  );
  loop.profile = new Map();
  for (let i = 0; i < 10; i++) loop.step(1 / 60);
  expect(input).toBe(10);
  expect(world).toBe(10);
  expect(loop.steps).toBe(10);
  expect(drawn).toEqual([1, 2, 3, 4]);
  expect(h.renderer.frameStats).toEqual({ frames: 4, calls: 16, triangles: 800 });
  h.status.set(h.fences()[0]!, h.gl.ALREADY_SIGNALED);
  loop.step(1 / 60);
  expect(drawn).toEqual([1, 2, 3, 4, 11]);
});

it('only prepares the latest pose after a saturated queue can accept the view', () => {
  const h = rendererFixture();
  const prepare = vi.fn();
  for (let i = 0; i < 4; i++) h.renderer.renderFrame();
  expect(h.renderer.renderFrame(undefined, undefined, prepare)).toBe(false);
  expect(prepare).not.toHaveBeenCalled();
  h.status.set(h.fences()[0]!, h.gl.ALREADY_SIGNALED);
  expect(h.renderer.renderFrame(undefined, undefined, prepare)).toBe(true);
  expect(prepare).toHaveBeenCalledOnce();
  expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(h.draw.mock.invocationCallOrder[4]!);
});

it('keeps explicit loading/capture renders unpaced and restores the camera after errors', () => {
  const h = rendererFixture();
  for (let i = 0; i < 4; i++) h.renderer.renderFrame();
  expect(h.renderer.renderFrame()).toBe(false);
  h.renderer.render();
  expect(h.renderer.frameStats.frames).toBe(5);
  h.status.set(h.fences()[0]!, h.gl.ALREADY_SIGNALED);
  h.draw.mockImplementation(() => {
    throw Error('draw failed');
  });
  expect(() => h.renderer.renderFrame(undefined, {} as typeof h.renderer.camera)).toThrow('draw failed');
  expect(h.renderer.camera.visible).toBe(true);
  expect(h.renderer.frameStats.frames).toBe(5);
  expect(h.gl.fenceSync).toHaveBeenCalledTimes(5);
});
