import { afterEach, expect, it, vi } from 'vitest';
import { PerspectiveCamera } from 'three';
import { aiRequest } from '@/shell/ai-session';
import { watchAiPlayer } from '@/shell/ai-player';
import { DecisionPacing, localStride } from '@/shell/ai-locomotion';
import type { OpenWorld } from '@/modes/open-world';
import { headless } from './support/headless';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const action = { id: 'a', contextEpoch: 2, action: 'forward', ms: 4000 };
const frame = (type: string, data: unknown) => JSON.stringify({ type, data }) + '\n';
const enc = new TextEncoder();
function fixture() {
  let wire!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      wire = c;
    },
  });
  const response = new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } });
  return { response, wire, send: (s: string) => wire.enqueue(enc.encode(s)) };
}

it('dispatches a fragmented command once before metadata, including split UTF-8', async () => {
  const f = fixture();
  vi.stubGlobal('fetch', async () => f.response);
  let started!: () => void;
  const early = new Promise<void>((resolve) => {
    started = resolve;
  });
  const onAction = vi.fn(started);
  const result = aiRequest('decide', new AbortController().signal, undefined, onAction);
  const first = frame('action', action);
  f.send(first.slice(0, -2));
  expect(onAction).not.toHaveBeenCalled();
  f.send(first.slice(-2));
  await early;
  const final = { ...action, intent: '抵达岸边' };
  for (const byte of enc.encode(frame('done', final))) f.wire.enqueue(Uint8Array.of(byte));
  expect(await result).toEqual(final);
  expect(onAction).toHaveBeenCalledExactlyOnceWith(action);
});

it.each(['truncated', 'mismatch', 'duplicate', 'abort', 'provider'])(
  'rejects %s without replaying input',
  async (mode) => {
    const f = fixture();
    vi.stubGlobal('fetch', async () => f.response);
    const ctrl = new AbortController();
    const cb = vi.fn(() => {
      if (mode === 'abort') ctrl.abort();
    });
    const result = aiRequest('decide', ctrl.signal, undefined, cb);
    f.send(frame('action', action));
    if (mode === 'mismatch') f.send(frame('done', { ...action, id: 'other' }));
    if (mode === 'duplicate') f.send(frame('action', action));
    if (mode === 'provider') f.send('{"type":"error","status":502,"message":"断开"}\n');
    f.wire.close();
    await expect(result).rejects.toThrow();
    expect(cb).toHaveBeenCalledTimes(1);
  },
);

function runtime() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  const node = (): any => ({
    style: {},
    classList: { toggle() {} },
    parentElement: {},
    addEventListener() {},
    querySelector: node,
    append() {},
    replaceChildren() {},
    insertAdjacentElement() {},
    setAttribute() {},
  });
  vi.stubGlobal('window', { addEventListener() {}, setTimeout, clearTimeout });
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('document', { createElement: node });
  const h = headless();
  h.physics.ground = () => 0;
  Object.assign(h.ctx, {
    renderer: { camera: new PerspectiveCamera(70, 1, 0.1, 100) },
    interactions: { registered: [], focused: null },
  });
  const inputs: Array<[string, boolean]> = [];
  const turnDegrees = vi.fn();
  Object.assign(h.ctx.input, {
    turnDegrees,
    tap() {},
    clear() {
      h.held.clear();
    },
    setHeld: (key: string, on: boolean) => {
      inputs.push([key, on]);
      if (on) h.held.add(key);
      else h.held.delete(key);
    },
  });
  const requests: Array<{ signal: AbortSignal; body: any; resolve: (res: Response) => void }> = [];
  vi.stubGlobal(
    'fetch',
    (_: string, options: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const signal = options.signal!;
        requests.push({ signal, body: JSON.parse(String(options.body)), resolve });
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  );
  const cut = new AbortController();
  watchAiPlayer(
    { ctx: h.ctx } as OpenWorld,
    node(),
    { hidden: true } as HTMLElement,
    { id: 'test', room: 'test', nickname: 'test' },
    'test',
    cut.signal,
    () => {},
    () => {},
  );
  return {
    h,
    inputs,
    turnDegrees,
    requests,
    stop: () => cut.abort(),
    tick: (ms: number) => vi.advanceTimersByTimeAsync(ms),
  };
}

it('runs live controls while the stream is open, cancels on a new interaction and re-observes', async () => {
  const r = runtime(),
    f = fixture();
  r.requests[0]!.resolve(f.response);
  f.send(frame('action', action));
  await r.tick(100);
  expect(r.inputs).toEqual([['forward', true]]);
  Object.assign(r.h.ctx.interactions, { focused: { label: () => '靠岸' } });
  await r.tick(100);
  expect(r.requests[0]!.signal.aborted).toBe(true);
  expect(r.h.held.size).toBe(0);
  await r.tick(650);
  expect(r.requests).toHaveLength(2);
  expect(r.requests[1]!.body.observation.feedback[0]).toMatchObject({ id: 'a', status: 'interrupted' });
  expect(r.requests[1]!.body.observation.prompt).toBe('靠岸');
  r.stop();
});

it('does not hold up the next observation for an explicit wait or shorten its duration', async () => {
  const r = runtime();
  await r.tick(2000);
  r.requests[0]!.resolve(Response.json({ ...action, action: 'wait', ms: 1500, right: 20 }));
  await r.tick(200);
  expect(r.requests).toHaveLength(2);
  r.requests[1]!.resolve(Response.json({ ...action, id: 'b' }));
  await r.tick(1200);
  expect(r.inputs).toHaveLength(0);
  await r.tick(150);
  expect(r.inputs).toEqual([['forward', true]]);
  r.stop();
});

it('starts walking on the first frame at 600 ms even when completion takes 4400 ms', async () => {
  const r = runtime();
  const f = fixture();
  await r.tick(600);
  r.requests[0]!.resolve(f.response);
  f.send(frame('action', action));
  await r.tick(1);
  expect(r.inputs).toEqual([['forward', true]]);
  for (let i = 0; i < 10; i++) {
    r.h.ctx.player.position.z -= 2;
    await r.tick(380);
  }
  expect(r.requests).toHaveLength(1);
  f.send(frame('done', action));
  await r.tick(1);
  expect(r.requests).toHaveLength(2);
  r.requests[1]!.resolve(Response.json({ ...action, id: 'b' }));
  await r.tick(10);
  expect(r.inputs).toEqual([['forward', true]]);
  r.stop();
});

it('drops an already buffered follow-up if the interaction changes during the minimum wait', async () => {
  const r = runtime();
  await r.tick(2000);
  r.requests[0]!.resolve(Response.json({ ...action, action: 'wait', ms: 1500 }));
  await r.tick(200);
  r.requests[1]!.resolve(Response.json({ ...action, id: 'b' }));
  await r.tick(10);
  Object.assign(r.h.ctx.interactions, { focused: { label: () => '交谈' } });
  await r.tick(1500);
  expect(r.inputs).toHaveLength(0);
  expect(r.requests[1]!.signal.aborted).toBe(true);
  expect(r.requests[2]!.body.observation.prompt).toBe('交谈');
  r.stop();
});

it('takes a clear side around a narrow obstacle and resumes the original heading', async () => {
  const r = runtime();
  r.h.physics.addBox('post', { x: -0.12, y: 0, z: -1.2 }, { x: 0.12, y: 2, z: -0.9 });
  const stride = localStride(r.h.ctx, undefined, () => []);
  expect(stride()).toBeUndefined();
  expect(r.turnDegrees).toHaveBeenCalledWith(35, 0);
  r.h.ctx.player.position.set(1.5, 0, -2);
  r.h.ctx.player.yaw = (-35 * Math.PI) / 180;
  await r.tick(410);
  expect(stride()).toBeUndefined();
  expect(r.turnDegrees).toHaveBeenLastCalledWith(-35, 0);
  r.stop();
});

it('does not reapply a streamed turn, annotates its receipt and cancels stale inference on damage', async () => {
  const r = runtime(),
    f = fixture();
  await r.tick(1200);
  r.requests[0]!.resolve(f.response);
  f.send(frame('action', { ...action, right: 22 }));
  await r.tick(200);
  expect(r.turnDegrees).toHaveBeenCalledExactlyOnceWith(22, 0);
  f.send(frame('done', { ...action, right: 22, intent: '继续往前' }));
  for (let i = 0; i < 7; i++) {
    r.h.ctx.player.position.z -= 2;
    await r.tick(400);
  }
  expect(r.requests).toHaveLength(2);
  expect(r.requests[1]!.body.observation.feedback[0].intent).toBe('继续往前');
  expect(r.turnDegrees).toHaveBeenCalledTimes(1);
  r.h.combat.damagePlayer(5);
  await r.tick(100);
  expect(r.requests[1]!.signal.aborted).toBe(true);
  expect(r.h.held.size).toBe(0);
  r.stop();
});

it('stops a held key on stream failure and uses fresh observations on retry', async () => {
  const r = runtime(),
    f = fixture();
  r.requests[0]!.resolve(f.response);
  f.send(frame('action', action));
  await r.tick(80);
  f.wire.close();
  await r.tick(100);
  expect(r.inputs).toEqual([
    ['forward', true],
    ['forward', false],
  ]);
  await r.tick(750);
  expect(r.requests).toHaveLength(2);
  expect(r.requests[1]!.body.observation.feedback[0].status).toBe('interrupted');
  r.stop();
});

it('steers to a visible waypoint, stops on loss, range, a drop or lack of progress', async () => {
  const r = runtime();
  let objects = [{ id: 5, meters: 9, rightDeg: 20 }];
  const stride = localStride(r.h.ctx, 5, () => objects);
  expect(stride()).toBeUndefined();
  expect(r.turnDegrees).toHaveBeenCalledWith(16, 0);
  objects = [];
  await r.tick(170);
  expect(stride()).toContain('离开视野');
  objects = [{ id: 5, meters: 1.8, rightDeg: 4 }];
  await r.tick(170);
  expect(stride()).toContain('靠近目标');
  r.h.physics.ground = () => -10;
  expect(stride()).toContain('落脚点');
  await r.tick(900);
  expect(stride()).toContain('受阻');
  r.stop();
});

it('adapts lookahead to first action latency with bounded history and lead', () => {
  const p = new DecisionPacing();
  p.record(4200);
  expect(p.sampleAfter(4000)).toBe(160);
  for (let i = 0; i < 8; i++) p.record(500);
  expect(p.sampleAfter(4000)).toBe(3380);
  for (let i = 0; i < 4; i++) p.record(30000);
  expect(p.lead).toBe(5200);
});
