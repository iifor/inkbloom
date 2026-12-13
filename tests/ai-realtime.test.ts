import { afterEach, expect, it, vi } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { aiRequest } from '@/shell/ai-session';
import { watchAiPlayer } from '@/shell/ai-player';
import { decisionInput } from '@/shell/ai-runtime';
import { DecisionPacing, localStride } from '@/shell/ai-locomotion';
import type { OpenWorld } from '@/modes/open-world';
import { headless } from './support/headless';
import { InteractionSystem } from '@/systems/interaction/interaction';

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

function runtime(registered: unknown[] = [], loop?: { simulationMs: number }) {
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
  const parent = {};
  const onMessage: Array<(event: unknown) => void> = [];
  vi.stubGlobal('location', { origin: 'http://localhost' });
  vi.stubGlobal('window', {
    parent,
    addEventListener(type: string, listener: (event: unknown) => void) {
      if (type === 'message') onMessage.push(listener);
    },
    setTimeout,
    clearTimeout,
  });
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('document', { createElement: node });
  const h = headless();
  h.physics.ground = () => 0;
  Object.assign(h.ctx, {
    renderer: { camera: new PerspectiveCamera(70, 1, 0.1, 100) },
    interactions: { registered, focused: null },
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
  const report = vi.fn();
  watchAiPlayer(
    { ctx: h.ctx, loop } as OpenWorld,
    node(),
    { hidden: true } as HTMLElement,
    { id: 'test', room: 'test', nickname: 'test' },
    'test',
    cut.signal,
    () => {},
    () => {},
    report,
  );
  return {
    report,
    notify: (source: unknown = parent) =>
      onMessage.forEach((listener) =>
        listener({ origin: location.origin, source, data: { type: 'miralan:ai-inbox' } }),
      ),
    h,
    inputs,
    turnDegrees,
    requests,
    stop: () => cut.abort(),
    tick: (ms: number) => vi.advanceTimersByTimeAsync(ms),
  };
}

it('backs off through repeated 429s, then resumes with a fresh observation and resets the delay', async () => {
  const r = runtime();
  vi.spyOn(Math, 'random').mockReturnValue(0);
  for (const [index, seconds] of [15, 10, 20, 40, 80, 120, 120].entries()) {
    r.requests[index]!.resolve(
      new Response('限流', {
        status: 429,
        headers: { 'X-AI-Limit': 'provider', 'Retry-After': index === 0 ? '15' : '5' },
      }),
    );
    await r.tick(seconds * 1000 - 1);
    expect(r.requests).toHaveLength(index + 1);
    expect(r.report).toHaveBeenLastCalledWith(expect.stringContaining('自动重试'), 'waiting');
    r.h.ctx.player.position.x = index + 1;
    await r.tick(1);
    expect(r.requests[index + 1]!.body.observation.position[0]).toBe(index + 1);
  }
  r.requests[7]!.resolve(Response.json({ ...action, action: 'wait', ms: 0 }));
  await r.tick(800);
  expect(r.report).toHaveBeenLastCalledWith('正在游玩', 'ready');
  r.requests[8]!.resolve(new Response('模型返回 429 Too Many Requests', { status: 502 }));
  await r.tick(5000);
  expect(r.requests).toHaveLength(10);
  r.stop();
});

it('cancels scheduled recovery on exit and never retries a confirmed quota error', async () => {
  const r = runtime();
  r.requests[0]!.resolve(new Response('上游限流', { status: 429, headers: { 'Retry-After': '60' } }));
  await r.tick(1);
  r.stop();
  await r.tick(65000);
  expect(r.requests).toHaveLength(1);
  const q = runtime();
  q.requests[0]!.resolve(
    new Response('模型服务额度不足', { status: 429, headers: { 'X-AI-Limit': 'quota' } }),
  );
  await q.tick(65000);
  expect(q.requests).toHaveLength(1);
  expect(q.report).toHaveBeenCalledWith(expect.stringContaining('额度不足'), 'error');
  q.stop();
});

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

function traveller() {
  return {
    scene: 'wild',
    pos: new Vector3(0, 0, -8),
    label: () => '询问路线',
    talk: { label: () => '交谈', activate() {} },
    radius: 4,
    activate() {},
  };
}

it('charges after approaching for the full simulated hold time even under dropped frames', async () => {
  const item = { ...traveller(), holdSeconds: 9, activate: vi.fn() };
  const loop = { simulationMs: 0 };
  const r = runtime([item], loop);
  const system = new InteractionSystem(r.h.ctx);
  system.add(item);
  Object.assign(r.h.ctx, { interactions: system });
  let pressed = false;
  r.h.ctx.input.tap = () => {
    pressed = true;
  };
  r.h.ctx.input.pressed = (k) => pressed && k === 'interact';
  const timer = setInterval(() => {
    loop.simulationMs += 50;
    system.update(0.05);
    pressed = false;
  }, 100);
  const first = r.requests[0]!.body.observation;
  expect(first.actions.talk).toBeUndefined();
  expect(first.actions.interact).toBeUndefined();
  expect(first.objects[0].interaction.holdSeconds).toBe(9);
  r.requests[0]!.resolve(
    Response.json({ id: 'long', contextEpoch: 1, action: 'interactWith', targetId: first.objects[0].id }),
  );
  await r.tick(900);
  item.pos.z = -3;
  await r.tick(17000);
  expect(item.activate).not.toHaveBeenCalled();
  await r.tick(1900);
  expect(item.activate).toHaveBeenCalledTimes(1);
  expect(r.requests[1]!.body.observation.feedback[0].events).toContain('触发互动 interact');
  clearInterval(timer);
  system.dispose();
  r.stop();
});

it('never treats a change in observation rank as discovery', async () => {
  const items = Array.from({ length: 19 }, (_, i) => ({ ...traveller(), pos: new Vector3(0, 0, -5 - i) }));
  const r = runtime(items);
  expect(r.requests[0]!.body.observation.visibleIds).toBeUndefined();
  r.requests[0]!.resolve(Response.json({ ...action, action: 'waitFor' }));
  await r.tick(250);
  items[18]!.pos.z = -21.8;
  await r.tick(1000);
  expect(r.requests).toHaveLength(1);
  r.stop();
});

it('keeps late events during idle and later skills separate, retrying until acknowledged', async () => {
  const r = runtime();
  r.requests[0]!.resolve(Response.json({ ...action, action: 'use', ms: 250 }));
  await r.tick(350);
  r.h.ctx.events.emit('shot:hit', { killed: true, heavy: false });
  await r.tick(500);
  const sent = r.requests[1]!.body.observation.worldEvents;
  expect(sent[0].text).toContain('命中');
  r.requests[1]!.resolve(new Response('retry', { status: 503 }));
  await r.tick(900);
  expect(r.requests[2]!.body.observation.worldEvents).toEqual(sent);
  r.requests[2]!.resolve(Response.json({ ...action, action: 'waitFor', id: 'b', ms: 1000 }));
  await r.tick(150);
  r.h.ctx.events.emit('ink:impact', { at: { x: 0, y: 1, z: 0 }, result: 'hit' });
  await r.tick(1000);
  const after = r.requests[3]!.body.observation;
  expect(after.feedback[0].events).toBeUndefined();
  expect(after.worldEvents.map((e: { text: string }) => e.text)).toEqual(['近身接触 hit']);
  r.stop();
});

it('fits crowded observations and action receipts into the API byte budget', () => {
  const r = runtime(Array.from({ length: 18 }, traveller));
  const state = r.requests[0]!.body.observation;
  const receipts = Array.from({ length: 12 }, (_, i) => ({
    id: String(i),
    action: 'inspect',
    elapsedMs: 100,
    meters: 0,
    hpDelta: 0,
    scene: '河谷',
    form: 'human',
    status: 'input_finished' as const,
    intent: '试'.repeat(160),
    events: Array(6).fill('新'.repeat(160)),
  }));
  const input = decisionInput(state, 2, receipts);
  expect(new TextEncoder().encode(JSON.stringify(input)).length).toBeLessThanOrEqual(16384);
  expect(input.feedback).toHaveLength(12);
  expect(input.objects).toHaveLength(18);
  expect(receipts[0]!.events).toHaveLength(6);
  const worldEvents = Array.from({ length: 6 }, (_, i) => ({
    id: 'id' + i,
    text: '新'.repeat(100),
    scene: '河谷',
    at: i,
  }));
  const focusId = state.objects.at(-1).id;
  const packed = decisionInput(
    {
      ...state,
      focusId,
      objects: state.objects.map((o: { id: number }) => ({
        ...o,
        canTalk: o.id === focusId,
        interaction: { primary: '查'.repeat(96), secondary: '接'.repeat(96) },
      })),
    },
    2,
    receipts,
    worldEvents,
  );
  expect(packed.objects.some((o) => o.id === focusId)).toBe(true);
  expect(packed.worldEvents).toEqual(worldEvents);
  expect(packed.feedback).toHaveLength(12);
  expect(new TextEncoder().encode(JSON.stringify(packed)).length).toBeLessThanOrEqual(16384);
  r.stop();
});

it('follows without polling the model, waits nearby, resumes and stops on lost visibility', async () => {
  const item = traveller();
  const r = runtime([item]);
  const targetId = r.requests[0]!.body.observation.objects[0].id;
  r.requests[0]!.resolve(Response.json({ ...action, action: 'follow', targetId }));
  await r.tick(300);
  expect(r.h.held.has('forward')).toBe(true);
  item.pos.z = -2.4;
  await r.tick(1300);
  expect(r.requests).toHaveLength(1);
  expect(r.h.held.has('forward')).toBe(false);
  item.pos.z = -6;
  await r.tick(180);
  expect(r.h.held.has('forward')).toBe(true);
  item.pos.z = 6;
  await r.tick(100);
  expect(r.h.held.size).toBe(0);
  expect(r.requests[1]!.body.observation.feedback[0].reason).toContain('离开视野');
  r.stop();
});

it('only talks to the selected interaction and acknowledges terminal receipts after a reply', async () => {
  const item = traveller();
  const r = runtime([item]);
  const targetId = r.requests[0]!.body.observation.objects[0].id;
  r.requests[0]!.resolve(Response.json({ ...action, action: 'talkTo', targetId }));
  await r.tick(180);
  Object.assign(r.h.ctx.interactions, { focused: traveller() });
  await r.tick(100);
  expect(r.h.held.has('talk')).toBe(false);
  item.pos.z = -3;
  Object.assign(r.h.ctx.interactions, { focused: item });
  await r.tick(100);
  expect(r.h.held.has('talk')).toBe(true);
  const bus = r.h.ctx.events;
  bus.emit('patch:applied', { patch: { kind: 'recover' }, remote: true });
  bus.emit('traveller:reply', { words: '沿河向北' });
  bus.emit('interaction:activated', { key: 'talk' });
  await r.tick(500);
  expect(r.h.held.size).toBe(0);
  expect(r.requests[1]!.body.observation.feedback[0]).toMatchObject({
    status: 'input_finished',
    events: ['旅行者说：沿河向北', '触发互动 talk'],
  });
  r.requests[1]!.resolve(Response.json({ ...action, action: 'wait', id: 'next', ms: 10 }));
  await r.tick(850);
  expect(r.requests[2]!.body.observation.feedback.map((f: { id: string }) => f.id)).toEqual(['next']);
  r.stop();
});

it('wakes waitFor on a new visible object without issuing periodic decisions', async () => {
  const items: unknown[] = [];
  const r = runtime(items);
  r.requests[0]!.resolve(Response.json({ ...action, action: 'waitFor', ms: 10000 }));
  await r.tick(3900);
  expect(r.requests).toHaveLength(1);
  items.push(traveller());
  await r.tick(650);
  expect(r.requests[1]!.body.observation.feedback[0].events[0]).toContain('询问路线');
  r.stop();
});

it('cancels a stalled metadata tail only after work settles and does not repeat input', async () => {
  const r = runtime(),
    f = fixture();
  r.requests[0]!.resolve(f.response);
  f.send(frame('action', { ...action, action: 'waitFor', ms: 3000 }));
  await r.tick(4900);
  expect(r.requests).toHaveLength(1);
  await r.tick(200);
  expect(r.requests[0]!.signal.aborted).toBe(true);
  expect(r.requests[1]!.body.observation.feedback[0].status).toBe('input_finished');
  expect(r.turnDegrees).toHaveBeenCalledTimes(1);
  r.stop();
});

it('checks the exact target at input consumption and reports a real held interaction only once', () => {
  const h = headless();
  const interactions = new InteractionSystem(h.ctx);
  const selected = { ...traveller(), pos: new Vector3(0, 0, -2), activate: vi.fn(), holdSeconds: 0.2 };
  const other = { ...traveller(), pos: new Vector3(0, 0, -1), activate: vi.fn() };
  interactions.add(selected);
  const release = interactions.guardNext(selected);
  const removeOther = interactions.add(other);
  h.ctx.input.pressed = (key) => key === 'interact';
  h.held.add('interact');
  const activated = vi.fn();
  h.ctx.events.on('interaction:activated', activated);
  interactions.update();
  expect(other.activate).not.toHaveBeenCalled();
  removeOther();
  interactions.update();
  h.ctx.input.pressed = () => false;
  interactions.update(0.1);
  expect(activated).not.toHaveBeenCalled();
  interactions.update(0.1);
  expect(selected.activate).toHaveBeenCalledTimes(1);
  expect(activated).toHaveBeenCalledTimes(1);
  release();
  interactions.dispose();
});

it('stops approaching at the target, without assuming any interaction', async () => {
  const item = traveller();
  const r = runtime([item]);
  const targetId = r.requests[0]!.body.observation.objects[0].id;
  r.requests[0]!.resolve(Response.json({ ...action, action: 'approach', targetId }));
  await r.tick(160);
  item.pos.z = -2;
  await r.tick(700);
  expect(r.inputs).toEqual([
    ['forward', true],
    ['forward', false],
  ]);
  expect(r.requests[1]!.body.observation.feedback[0].reason).toBe('已靠近目标');
  r.stop();
});

it.each(['explore', 'retreat'])('releases %s movement on damage before a fresh decision', async (skill) => {
  const r = runtime();
  r.requests[0]!.resolve(Response.json({ ...action, action: skill }));
  await r.tick(320);
  expect(r.h.held.has('forward')).toBe(true);
  if (skill === 'retreat') expect(r.turnDegrees).toHaveBeenCalledWith(180, 0);
  r.h.combat.damagePlayer(5);
  await r.tick(500);
  expect(r.h.held.size).toBe(0);
  expect(r.requests[1]!.body.observation.feedback[0].status).toBe('interrupted');
  r.stop();
});

it('returns to a supplied breadcrumb and releases the movement key on arrival', async () => {
  const r = runtime();
  const p = r.h.ctx.player.position;
  r.requests[0]!.resolve(Response.json({ ...action, action: 'retrace', destination: [p.x, p.y, p.z - 8] }));
  await r.tick(200);
  expect(r.h.held.has('forward')).toBe(true);
  p.z -= 7;
  await r.tick(400);
  expect(r.h.held.size).toBe(0);
  expect(r.requests).toHaveLength(1);
  await r.tick(200);
  expect(r.requests[1]!.body.observation.feedback[0].reason).toContain('已回到');
  r.stop();
});

it('only a wake-up from the lobby interrupts exploration to read the actual inbox', async () => {
  const r = runtime();
  r.requests[0]!.resolve(Response.json({ ...action, action: 'explore' }));
  await r.tick(160);
  r.notify({});
  await r.tick(160);
  expect(r.requests).toHaveLength(1);
  expect(r.h.held.has('forward')).toBe(true);
  r.notify();
  await r.tick(240);
  expect(r.h.held.size).toBe(0);
  expect(r.requests).toHaveLength(1);
  await r.tick(240);
  expect(r.requests[1]!.body.observation.feedback[0].reason).toContain('伙伴消息');
  r.stop();
});

it('inspects a full turn and returns discoveries after the scan', async () => {
  const items: unknown[] = [];
  const r = runtime(items);
  r.requests[0]!.resolve(Response.json({ ...action, action: 'inspect', ms: 2400 }));
  await r.tick(200);
  items.push(traveller());
  await r.tick(2250);
  expect(r.turnDegrees.mock.calls.reduce((total, [angle]) => total + angle, 0)).toBe(360);
  expect(r.requests[1]!.body.observation.feedback[0].events).toHaveLength(1);
  r.stop();
});
