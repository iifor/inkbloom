import { afterEach, expect, it, vi } from 'vitest';
import { Input } from '@/engine/input/input';
import { controlsGuide } from '@/shell/controls-guide';
import { Hud } from '@/shell/hud';
import { InkTransition, localInk } from '@/systems/figures/ink-transition';
import { ObjectiveSystem } from '@/shell/objectives';
import { InteractionSystem } from '@/systems/interaction/interaction';
import type { SceneManager } from '@/systems/scenes/scene-manager';
import { ToolBelt } from '@/systems/tools/tool';
import { createWilderness } from '@/world/wilderness/generator';
import { headless } from './support/headless';
import { cityStates } from '@/world/state';
import { generateCity } from '@/world/city/layout';

// Exercise the same named input actions as the game, with a minimal text-only HUD.
function opening() {
  const { ctx } = headless();
  ctx.state.observing = true;
  const input = new Input({} as HTMLCanvasElement, new AbortController().signal, false);
  const interactions = new InteractionSystem(ctx);
  Object.assign(ctx, { input, interactions, wilderness: createWilderness(ctx.state.seed) });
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

afterEach(() => vi.restoreAllMocks());

it('starts with just the place name and never binds identity to a tool slot', () => {
  const { step, choose, text, ctx } = opening();
  step();
  expect(text('titleText')).toBeTruthy();
  expect(text('goal')).toBe('');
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
  expect(text('goal')).toBe('');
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
