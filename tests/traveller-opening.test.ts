import { TUNING } from '@/content/tuning';
import { afterEach, expect, it, vi } from 'vitest';
import { CityScene } from '@/systems/city/city-scene';
import { Input } from '@/engine/input/input';
import { controlsGuide } from '@/shell/controls-guide';
import { clearTravellerSights, loadTravellerSights, saveTravellerSights } from '@/shell/hints';
import { Hud } from '@/shell/hud';
import { InkTransition, localInk } from '@/systems/figures/ink-transition';
import { ObjectiveSystem } from '@/shell/objectives';
import { InteractionSystem } from '@/systems/interaction/interaction';
import type { SceneManager } from '@/systems/scenes/scene-manager';
import { ToolBelt } from '@/systems/tools/tool';
import { createWilderness } from '@/world/wilderness/generator';
import { headless } from './support/headless';
import { cityStates, peacefulVillage } from '@/world/state';
import { generateCity, placeCity } from '@/world/city/layout';

// Exercise the same named input actions as the game, with a minimal text-only HUD.
function opening() {
  const { ctx } = headless();
  ctx.state.observing = true;
  const input = new Input({} as HTMLCanvasElement, new AbortController().signal, false);
  const interactions = new InteractionSystem(ctx);
  // Village names and gates come with layouts worked out in the background; none are ready here.
  const cities = { byId: () => undefined, nameOf: () => undefined };
  Object.assign(ctx, { input, interactions, cities, wilderness: createWilderness(ctx.state.seed) });
  const scenes = ctx.scenes as SceneManager;
  const belt = new ToolBelt(ctx, []);
  const objectives = new ObjectiveSystem(ctx, scenes);
  const elements = new Map<string, HTMLElement>();
  const root = {
    querySelector(key: string) {
      if (!elements.has(key)) elements.set(key, {
        classList: { toggle() {} }, style: {}, parentElement: { classList: { toggle() {} } },
      } as unknown as HTMLElement);
      return elements.get(key);
    },
  } as unknown as HTMLElement;
  const hud = new Hud(ctx, root, belt, scenes, objectives);
  const choose = vi.fn();
  hud.traveller = { active: () => true, choose };
  function step(...keys: Parameters<Input['tap']>[0][]) {
    keys.forEach(key => input.tap(key));
    input.update();
    interactions.update();
    if (ctx.state.observing) objectives.update(0.3);
    hud.update();
  }
  const text = (key: string) => elements.get(`[data-k="${key}"]`)?.textContent;
  return { ctx, hud, input, interactions, step, choose, text, objectives };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('starts with the place name and somewhere to walk, and never binds identity to a tool slot', () => {
  const { step, choose, text, ctx } = opening();
  step();
  expect(text('titleText')).toBeTruthy();
  expect(text('goal')).toMatch(/^沿路/);
  expect(text('goal')).not.toMatch(/明澜|玄墨/);
  step('forward', 'slot1');
  step('slot2');
  expect(text('travellerHint')).toBe('');
  expect(ctx.state.observing).toBe(true);
  expect(choose).not.toHaveBeenCalled();
  step('goal');
  expect(choose).toHaveBeenCalledOnce();
});

it.each(['use', 'interact', 'roleMelee', 'roleRanged', 'skill', 'alt'] as const)(
  'gives one temporary hint for %s without opening the menu',
  key => {
    const time = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const { step, choose, text } = opening();
    step(key);
    expect(text('travellerHint')).toContain('J');
    time.mockReturnValue(5100);
    step(key);
    expect(text('travellerHint')).toBe('');
    expect(choose).not.toHaveBeenCalled();
  },
);

it('leaves E to the nearby ritual and ignores J until the player has control', () => {
  const { ctx, hud, step, interactions, text, input, choose } = opening();
  const activate = vi.fn();
  interactions.add({ availableToObserver: true, scene: 'wild', pos: ctx.player.position, radius: 3,
    label: () => 'E 接受泉墨', activate });
  step('interact');
  expect(activate).toHaveBeenCalledOnce();
  expect(text('travellerHint')).toBe('');
  input.suspended = true;
  step('goal');
  input.suspended = false;
  hud.traveller!.active = () => false;
  step('goal');
  expect(choose).not.toHaveBeenCalled();
});

it('clears the hint on J and restores objective recall after the choice', () => {
  const { ctx, step, choose, text, objectives } = opening();
  step('use');
  step('goal');
  expect(text('travellerHint')).toBe('');
  ctx.state.observing = false;
  objectives.text = '前往村庄';
  step('goal');
  expect(text('goal')).toBe('前往村庄');
  expect(text('res')).toContain('Lv');
  expect(choose).toHaveBeenCalledOnce();
  expect(controlsGuide(null, undefined, false, true)).toContain('选择身份');
  expect(controlsGuide(null, undefined, false)).toContain('查看当前目标');
});

it('distinguishes village control from player faction and current ink bonuses', () => {
  const { ctx, step, text } = opening();
  const layout = generateCity('c0_0', 42, 1);
  const ref = { kind: 'city' as const, id: layout.id };
  Object.assign(ctx.scenes.active, { ref, name: '青湾' });
  cityStates(ctx.state, layout.id, layout);
  const saved = ctx.state.cities.get(layout.id)!;
  Object.assign(saved, { completed: false, peaceful: true });
  step();
  expect(text('place')).toBe('青湾');
  expect(text('res')).toBe('');
  ctx.state.observing = false;
  ctx.state.infectedAt = { scene: ref, x: 0, y: 0, z: 0, kills: 2, infections: 3, lostStacks: 1 };
  step('goal');
  expect(text('place')).toBe('青湾 · 明澜村落');
  expect(text('res')).toContain('玄墨 Lv 2 · 同化加成 2 层');
  saved.peaceful = false;
  step();
  expect(text('place')).toBe('青湾 · 玄墨聚落');
  saved.completed = true;
  step();
  expect(text('place')).toBe('青湾 · 明澜村落 · 祭坛修过');
  ctx.state.infectedAt = null;
  ctx.state.observing = true;
  step();
  expect(text('place')).toBe('青湾');
  expect(text('goal')).not.toMatch(/明澜|玄墨/);
  expect(text('res')).toBe('');
});

it.each([
  ['yongchao', '泉眼'],
  ['feiling', '花印'],
] as const)('shows spirit-specific marks and cast states for %s', (model, mark) => {
  const { ctx, step, text } = opening();
  ctx.state.observing = false;
  ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0 };
  const form = new InkTransition(true);
  form.model = model;
  localInk.set(ctx, form);
  step();
  expect(text('recast')).toBe('先留' + mark);
  expect(text('artHint')).toContain(mark);
  expect(controlsGuide(model, undefined, false)).toContain('按 G');
  form.pattern.place([0, 0, 0], ctx.state.clock);
  step();
  expect(text('recast')).toBe('可释放');
  form.pattern.cast(model, ctx.state.clock, [0, 0, 0]);
  step();
  expect(text('recast')).toBe('发动中');
  ctx.state.clock += 1;
  form.pattern.resolve(ctx.state.clock);
  step();
  expect(text('recast')).toMatch(/秒$/);
});

it('remembers what a traveller has seen across reloads and clears it after choosing', () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  });
  const first = opening();
  const key = `${first.ctx.state.id}:${first.ctx.state.seed}`;
  saveTravellerSights(key, { altar: true, ink: false });
  first.step();
  expect(first.text('goal')).toContain('地面是黑的');
  // A fresh session on the same world resumes at Step 3 instead of restarting at Step 1.
  const reloaded = opening();
  reloaded.step();
  expect(reloaded.text('goal')).toContain('地面是黑的');
  // Choosing a faction clears the persisted tour progress.
  reloaded.ctx.state.observing = false;
  reloaded.objectives.update(0.3);
  expect(loadTravellerSights(key)).toEqual({ altar: false, ink: false });
  clearTravellerSights(key);
});

it('guides a traveller toward the nearest loaded gate of the target village', () => {
  const { ctx, objectives } = opening();
  const town = ctx.wilderness.entrancesNear(0, 0, 3).find((e) => peacefulVillage(ctx.state, e.cityId))!;
  const layout = {
    ...placeCity(generateCity(town.cityId, town.seed, town.chunks, town.gate), { x: town.ox, z: town.oz }),
    gates: [
      { ix: 0, iz: 16, dir: 0, main: true },
      { ix: 31, iz: 16, dir: 2, main: false },
    ],
  };
  Object.assign(ctx.cities, {
    byId: (id: string) => (id === town.cityId ? layout : undefined),
    nameOf: (e: { cityId: string }) => (e.cityId === town.cityId ? layout.name : null),
  });
  // Stand just outside the east gate (ix = 31), far from the west main gate (ix = 0).
  ctx.player.position.set(layout.ox + 31.5 * layout.cell + 40, 0, layout.oz + 16.5 * layout.cell);
  objectives.update(0.3);
  // Distance should reflect the nearby east gate (~40 m), not the west main gate (~164 m).
  const match = /(\d+) 米/.exec(objectives.text);
  expect(match).not.toBeNull();
  expect(Number(match![1])).toBeLessThan(70);
});

it('points out of a village through the gate facing the next destination', () => {
  const { ctx, objectives } = opening();
  const key = `${ctx.state.id}:${ctx.state.seed}`;
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  });
  saveTravellerSights(key, { altar: true, ink: false });
  const minglan = ctx.wilderness.entrancesNear(0, 0, 3).find((e) => peacefulVillage(ctx.state, e.cityId))!;
  const xuanmo = ctx.wilderness
    .entrancesNear(minglan.x, minglan.z, 3)
    .filter((e) => !peacefulVillage(ctx.state, e.cityId))
    .sort((a, b) => Math.hypot(a.x - minglan.x, a.z - minglan.z) - Math.hypot(b.x - minglan.x, b.z - minglan.z))[0]!;
  const placed = placeCity(generateCity(minglan.cityId, minglan.seed, minglan.chunks, minglan.gate), {
    x: minglan.ox,
    z: minglan.oz,
  });
  // Place two opposite gates along the dominant axis toward the Xuanmo village; put the FAR gate first as gates[0].
  const dx = xuanmo.x - minglan.x;
  const dz = xuanmo.z - minglan.z;
  const farGate = Math.abs(dx) >= Math.abs(dz)
    ? { ix: dx > 0 ? 0 : placed.n - 1, iz: Math.floor(placed.n / 2), dir: dx > 0 ? 0 : 2, main: true }
    : { ix: Math.floor(placed.n / 2), iz: dz > 0 ? 0 : placed.n - 1, dir: dz > 0 ? 1 : 3, main: true };
  const nearGate = Math.abs(dx) >= Math.abs(dz)
    ? { ix: dx > 0 ? placed.n - 1 : 0, iz: Math.floor(placed.n / 2), dir: dx > 0 ? 2 : 0, main: false }
    : { ix: Math.floor(placed.n / 2), iz: dz > 0 ? placed.n - 1 : 0, dir: dz > 0 ? 3 : 1, main: false };
  const layout = { ...placed, gates: [farGate, nearGate] };
  cityStates(ctx.state, layout.id, layout);
  const cityScene = Object.create(CityScene.prototype, {
    ref: { value: { kind: 'city', id: layout.id } },
    name: { value: layout.name },
    layout: { value: layout },
    completed: { value: false },
    peaceful: { value: true },
    physics: { value: {} },
    monsters: { value: { group: { living: () => [] } } },
  });
  Object.assign(ctx.scenes, { active: cityScene });
  // Stand in the middle of the village, facing toward the Xuanmo village.
  ctx.player.position.set(minglan.x, 0, minglan.z);
  ctx.player.yaw = Math.atan2(-(xuanmo.x - minglan.x), -(xuanmo.z - minglan.z));
  objectives.update(0.3);
  expect(objectives.text).toContain('出村');
  // Facing the Xuanmo village, the chosen exit gate should lie ahead (↑ / ↖ / ↗), not behind.
  expect(objectives.text).toMatch(/[↑↖↗]/);
  clearTravellerSights(key);
});

it.each(['villager', 'ink'] as const)('protects a traveller joining %s only once, even before the next frame', faction => {
  const { ctx, combat, log } = headless();
  ctx.state.observing = true;
  ctx.state.player = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0, yaw: 0 };
  combat.update(0);
  expect(ctx.apply({ kind: 'chooseFaction', faction }).ok).toBe(true);
  expect(combat.damagePlayer(20)).toBe(0);
  combat.update(TUNING.combat.respawnGrace - 0.01);
  expect(combat.damagePlayer(20)).toBe(0);
  combat.update(0.02);
  expect(combat.damagePlayer(20)).toBeGreaterThan(0);
  ctx.state.infectedAt = faction === 'ink' ? null : ctx.state.player;
  combat.update(0);
  expect(combat.damagePlayer(20)).toBeGreaterThan(0);
  expect(log.filter(e => e.type === 'player:joinedFaction')).toHaveLength(1);
  expect(log).toContainEqual({ type: 'toast', payload: expect.objectContaining({ seconds: TUNING.combat.respawnGrace }) });
});

it.each(['villager', 'ink'] as const)('routes %s out of the enemy village only on the initial visit', faction => {
  const { ctx, combat } = headless();
  const wild = ctx.scenes.active;
  const objectives = new ObjectiveSystem(ctx, ctx.scenes as SceneManager);
  const wilderness = createWilderness(ctx.state.seed);
  Object.assign(ctx, { wilderness, cities: { byId: () => undefined, nameOf: () => undefined } });
  const town = wilderness.entrancesNear(0, 0, 3).find(e => peacefulVillage(ctx.state, e.cityId) === (faction === 'ink'))!;
  const layout = {
    ...placeCity(generateCity(town.cityId, town.seed, town.chunks, town.gate), { x: town.ox, z: town.oz }),
    gates: [{ ix: 0, iz: 16, dir: 0, main: true }, { ix: 31, iz: 16, dir: 2, main: false }],
  };
  cityStates(ctx.state, layout.id, layout);
  const city = Object.assign(Object.create(CityScene.prototype), {
    ctx, layout, ref: { kind: 'city', id: layout.id }, physics: {}, monsters: { group: { living: () => [] } },
  });
  Object.assign(ctx.scenes, { active: city });
  ctx.player.position.set(layout.ox + 31.5 * layout.cell - 12, 0, layout.oz + 16.5 * layout.cell);
  ctx.state.observing = true;
  combat.update(0);
  objectives.update(0);
  // As with a server reply, no local patch event.
  ctx.state.observing = false;
  if (faction === 'ink') ctx.state.infectedAt = { scene: city.ref, x: 0, y: 0, z: 0 };
  combat.update(0);
  objectives.update(0);
  expect(objectives.text).toMatch(/先从最近的村门出村.*12 米/);
  combat.update(TUNING.combat.respawnGrace + 1);
  objectives.update(0.3);
  expect(objectives.text).toContain('最近的村门');
  Object.assign(ctx.scenes, { active: wild });
  objectives.update(0.01);
  expect(objectives.text).not.toContain('最近的村门');
  Object.assign(ctx.scenes, { active: city });
  objectives.update(0.3);
  expect(objectives.text).not.toContain('最近的村门');
});
