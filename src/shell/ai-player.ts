import type { Action } from '@/content/bindings';
import clips from '@/content/ink-clips';
import { STARTING_INK_MODEL } from '@/content/wild-models';
import { localInk } from '@/systems/figures/ink-transition';
import type { OpenWorld } from '@/modes/open-world';
import { sceneKey } from '@/game/types';
import { engineView } from './ai-perception';
import { isWalkDirection, walkingTurn } from './ai-walking';
import type { AiRun } from './ai-session';
import { publishAiConversation } from './ai-conversation';
import { instinctAttack } from './ai-instinct-driver';
import { availableSkills, isSkill, skillNames, type Skill } from './ai-skills';
import { simulationClock, runAiPlayer } from './ai-runtime';
export { decisionOutdated } from './ai-runtime';

export interface PlayerCommand {
  id?: string;
  action: string;
  intent?: string;
  ms?: number;
  right?: number;
  up?: number;
  targetId?: number;
  destination?: [number, number, number];
}

export function playerControls(
  game: OpenWorld,
  canvas: HTMLCanvasElement,
  overlay: HTMLElement,
  readout?: HTMLElement,
) {
  const { combat, input, player, state } = game.ctx;
  const view = engineView(game.ctx);
  const clock = simulationClock(game.loop);
  const decision = readout ?? document.createElement('aside');
  if (!readout) {
    decision.className = 'ai-decision';
    decision.setAttribute('role', 'status');
    canvas.insertAdjacentElement('afterend', decision);
  }
  let busy = false;
  let currentIntent: { id?: string; line: HTMLElement } | undefined;
  function actions(): Partial<Record<Action | 'wait', string>> {
    const focus = game.ctx.interactions.focused;
    const common = {
      wait: '等待或转向',
      forward: '向前',
      back: player.grounded ? '转身向后走' : '后退',
      left: player.grounded ? '左转后向前走' : '向左',
      right: player.grounded ? '右转后向前走' : '向右',
      ...(focus?.label() && focus.canHold?.() !== false ? { interact: '执行当前互动提示，必要时长按' } : {}),
    };
    if (!combat.alive) return { wait: '等待复活' };
    if (!combat.infected)
      return {
        ...common,
        jump: '跳跃',
        sit: '坐下',
        lieDown: '躺下',
        ...(focus?.alt?.label() && focus.alt.canHold?.() !== false ? { secondary: '次要互动' } : {}),
        ...(focus?.talk?.label() && focus.talk.canHold?.() !== false ? { talk: '交谈' } : {}),
        use: '使用手持物品',
        skill: '武器技能',
        alt: '副操作',
        slot1: '快捷栏1',
        slot2: '快捷栏2',
        slot3: '快捷栏3',
        slot4: '快捷栏4',
      };
    const native = clips[localInk.get(game.ctx)?.model ?? STARTING_INK_MODEL];
    return {
      ...common,
      sprint: '奔跑',
      debugFly: '切换飞行',
      ...(native.Attack &&
      player.grounded &&
      !player.flying &&
      !player.gliding &&
      player.waterMode !== 'swimming'
        ? { use: '攻击' }
        : {}),
      ...(native.Jump ? { jump: '跳跃' } : {}),
    };
  }
  function check() {
    if (game.net?.down) throw Error(game.net.down);
    if (!overlay.hidden) throw Error('游戏菜单已打开');
  }
  function snapshot() {
    return {
      form: combat.infected ? 'ink' : 'human',
      alive: combat.alive,
      observing: state.observing,
      hp: combat.hp,
      ink: state.inventory.ink,
      pigment: state.inventory.generic,
      maxHp: combat.maxHp,
      position: player.position.toArray(),
      yaw: player.yaw,
      pitch: player.pitch,
      eye: player.eye.toArray(),
      grounded: player.grounded,
      flying: player.flying || player.gliding,
      water: player.waterMode,
      scene: game.ctx.scenes.active.name,
      sceneKey: sceneKey(game.ctx.scenes.active.ref),
      attack: instinctAttack(game),
      ...(combat.infected ? { recovery: '在明澜祭坛洗礼可变回明澜' } : {}),
    };
  }
  function observe(combatOnly = false, preferred?: number, includeSkills = false) {
    check();
    const visible = view(combatOnly, preferred);
    const skills: Partial<Record<Skill, string>> =
      includeSkills &&
      !combatOnly &&
      combat.alive &&
      player.grounded &&
      !player.flying &&
      !player.gliding &&
      player.waterMode !== 'swimming'
        ? availableSkills(visible.objects, !combat.infected)
        : {};
    return {
      ...snapshot(),
      ...visible,
      actions: { ...actions(), ...skills },
    };
  }
  function prepare({ id, action, intent, ms = 250, right = 0, up = 0 }: PlayerCommand, signal?: AbortSignal) {
    check();
    signal?.throwIfAborted();
    const available = actions();
    if (busy || (!isSkill(action) && !Object.hasOwn(available, action))) throw Error('当前无法执行该动作');
    if (
      ![ms, right, up].every(Number.isFinite) ||
      ms < 0 ||
      ms > 12000 ||
      Math.abs(right) > 180 ||
      Math.abs(up) > 85
    )
      throw Error('动作参数超出范围');
    const details =
      action === 'wait' && combat.alive
        ? right || up
          ? []
          : ['等待']
        : [
            isSkill(action)
              ? skillNames[action]
              : action === 'interact'
                ? '互动'
                : available[action as Action],
          ];
    if (right) details.push((right > 0 ? '右转' : '左转') + Math.abs(right) + '°');
    if (up) details.push((up > 0 ? '抬头' : '低头') + Math.abs(up) + '°');
    const actionLine = document.createElement('div');
    actionLine.textContent = details.join(' · ');
    const intentLine = document.createElement('div');
    intentLine.textContent = typeof intent === 'string' ? intent.trim() : '';
    currentIntent = { id, line: intentLine };
    if (readout) {
      const entry = document.createElement('li');
      const content = document.createElement('div');
      const heading = document.createElement('div');
      heading.className = 'ai-watch-heading';
      const compass = document.createElement('i');
      compass.setAttribute('aria-hidden', 'true');
      const turn =
        right +
        (player.grounded &&
        !player.flying &&
        player.waterMode !== 'swimming' &&
        ms > 0 &&
        isWalkDirection(action)
          ? walkingTurn[action]
          : 0);
      compass.style.transform = `rotate(${turn}deg)`;
      const bearing = document.createElement('small');
      bearing.textContent = `航向偏角  ${turn > 0 ? '+' : ''}${turn}°`;
      actionLine.append(bearing);
      heading.append(compass, actionLine);
      content.append(heading);
      intentLine.className = 'ai-watch-intent';
      intentLine.hidden = !intentLine.textContent;
      content.append(intentLine);
      entry.append(content);
      const previous = readout.firstElementChild;
      const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
      const oldCompass = previous?.querySelector('.ai-watch-heading i');
      const startAngle = motion && oldCompass ? getComputedStyle(oldCompass).transform : 'none';
      const exitFrom = motion && previous ? getComputedStyle(previous).transform : 'none';
      readout.replaceChildren(entry);
      if (motion) {
        const timing = { duration: 300, easing: 'cubic-bezier(.22,.68,.25,1)' };
        entry.animate(
          [
            { transform: 'translateY(-100%)', opacity: 0 },
            { transform: 'none', opacity: 1 },
          ],
          timing,
        );
        const matrix = new DOMMatrixReadOnly(startAngle === 'none' ? undefined : startAngle);
        const from = (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI;
        const delta = ((turn - from + 540) % 360) - 180;
        compass.animate([{ transform: `rotate(${from}deg)` }, { transform: `rotate(${from + delta}deg)` }], {
          ...timing,
          duration: 400,
        });
        if (previous) {
          previous.setAttribute('aria-hidden', 'true');
          readout.append(previous);
          const exit = previous.animate(
            [
              { transform: exitFrom, opacity: 1 },
              { transform: 'translateY(100%)', opacity: 0 },
            ],
            { ...timing, fill: 'forwards' },
          );
          exit.onfinish = () => previous.remove();
        }
      }
    } else {
      decision.replaceChildren(intentLine, actionLine);
    }
    const groundWalk =
      ms > 0 &&
      player.grounded &&
      !player.flying &&
      player.waterMode !== 'swimming' &&
      isWalkDirection(action);
    input.turnDegrees(right + (groundWalk ? walkingTurn[action] : 0), up);
    return { ms, key: groundWalk ? ('forward' as const) : (action as Action) };
  }
  return {
    observe,
    clock,
    target: view.target,
    focused: view.focused,
    snapshot,
    prepare,
    annotate(id: string, intent: string) {
      if (currentIntent?.id !== id) return;
      currentIntent.line.textContent = intent.trim();
      currentIntent.line.hidden = !intent.trim();
    },
    async act(command: PlayerCommand, signal?: AbortSignal) {
      if (isSkill(command.action)) throw Error('持续行动需要 AI 调度器');
      const item = game.ctx.interactions.focused;
      const option =
        command.action === 'interact'
          ? item
          : command.action === 'secondary'
            ? item?.alt
            : command.action === 'talk'
              ? item?.talk
              : null;
      const { ms, key } = prepare(command, signal);
      const release = option && item ? game.ctx.interactions.guardNext?.(item) : undefined;
      const { action } = command;
      busy = true;
      try {
        if (action !== 'wait') {
          input.tap(key);
          input.setHeld(key, true);
        }
        await clock.delay(option?.holdSeconds ? Math.max(ms, option.holdSeconds * 1000 + 150) : ms, signal);
      } finally {
        if (action !== 'wait') input.setHeld(key, false);
        if (release) {
          input.cancelTap?.(key);
          release();
        }
        busy = false;
      }
      return observe();
    },
  };
}

export function watchAiPlayer(
  game: OpenWorld,
  canvas: HTMLCanvasElement,
  overlay: HTMLElement,
  config: AiRun,
  token: string,
  disconnected: AbortSignal,
  reconnect: (label: HTMLElement, signal: AbortSignal) => void,
  leave: () => void,
  reportStatus: (status: string, phase?: 'waiting' | 'ready' | 'error') => void = () => {},
): void {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const panel = document.createElement('aside');
  panel.className = 'ai-watch';
  panel.innerHTML = `
    <header><div class="ai-watch-identity"><span class="ai-watch-eyebrow">AI 观战</span><div><strong></strong> <span data-form></span></div></div>
      <button type="button">↶ 停止并返回</button></header>
    <div role="status"></div>
    <div class="ai-watch-instinct" role="status" hidden></div>
    <section class="ai-watch-decision" aria-label="当前决策">
      <h2>当前决策</h2>
      <ol class="ai-watch-action" aria-label="当前行动"></ol>
    </section>
    <footer class="ai-watch-meter" aria-label="最近一次已采用决策的模型用量">
      <div class="ai-watch-meter-heading"><span class="ai-watch-meter-title">模型调用</span> <span>本次用量 · <b data-total>—</b> tokens</span></div>
      <div class="ai-watch-usage">
        <span>输入 <b data-usage-input>—</b></span>
        <span>输出 <b data-usage-output>—</b></span>
      </div>
      <div class="ai-watch-ratio" aria-hidden="true" hidden><i></i></div>
    </footer>`;
  panel.querySelector('strong')!.textContent = config.nickname;
  const status = panel.querySelector<HTMLElement>('[role="status"]')!;
  const formLabel = panel.querySelector<HTMLElement>('[data-form]')!;
  const totalLabel = panel.querySelector<HTMLElement>('[data-total]')!;
  const ratio = panel.querySelector<HTMLElement>('.ai-watch-ratio i')!;
  const controls = playerControls(
    game,
    canvas,
    overlay,
    panel.querySelector<HTMLElement>('.ai-watch-action')!,
  );
  const inputTokens = panel.querySelector<HTMLElement>('[data-usage-input]')!;
  const outputTokens = panel.querySelector<HTMLElement>('[data-usage-output]')!;
  const formatTokens = (count: number | null | undefined) =>
    count == null ? '未报告' : count.toLocaleString('zh-CN');
  const instinctLabel = panel.querySelector<HTMLElement>('.ai-watch-instinct')!;
  const stop = () => lifetime.abort();
  panel.querySelector('button')!.onclick = () => {
    stop();
    leave();
  };
  window.addEventListener('pagehide', stop, { signal, once: true });
  canvas.addEventListener('pointerdown', () => game.audio.start(), { signal, once: true });
  // Keep the readout scrollable in the parent while the game iframe stays inert.
  const host = window.frameElement?.nextElementSibling;
  if (host?.classList.contains('ai-watch-host')) {
    host.replaceChildren(panel);
    window.addEventListener('pagehide', () => panel.remove(), { once: true });
  } else {
    canvas.insertAdjacentElement('afterend', panel);
  }

  const pending = new AbortController();
  const connectionLost = () => {
    stop();
    reportStatus('联机断开，等待重连');
    if (disconnected.reason === true) reconnect(status, pending.signal);
    else status.textContent = game.net?.down ?? '已离开联机';
  };
  panel.querySelector('button')!.addEventListener('click', () => pending.abort(), { capture: true });
  window.addEventListener('pagehide', () => pending.abort(), { once: true });
  if (disconnected.aborted) {
    connectionLost();
    return;
  }
  disconnected.addEventListener('abort', connectionLost, { once: true, signal });
  void runAiPlayer(game, controls, config, token, signal, () => overlay.hidden, {
    reportStatus,
    status: (message) => {
      status.textContent = message;
    },
    form: (value) => {
      formLabel.textContent = value === 'ink' ? '墨怪' : '人类';
    },
    instinct: (label) => {
      instinctLabel.textContent = label;
      instinctLabel.hidden = !label;
      panel.querySelector('.ai-watch-decision')?.classList.toggle('is-interrupted', !!label);
    },
    result(result) {
      if (result.social) {
        publishAiConversation(result.social);
        if (window.parent !== window)
          window.parent.postMessage(
            { type: 'miralan:ai-conversation', social: result.social },
            location.origin,
          );
      }
      const { usage } = result;
      inputTokens.textContent = formatTokens(usage?.prompt_tokens);
      outputTokens.textContent = formatTokens(usage?.completion_tokens);
      const total =
        usage?.prompt_tokens != null && usage.completion_tokens != null
          ? usage.prompt_tokens + usage.completion_tokens
          : null;
      totalLabel.textContent = total == null ? '—' : formatTokens(total);
      ratio.parentElement!.hidden = !total;
      ratio.style.width = total ? `${(100 * usage!.prompt_tokens!) / total}%` : '0';
    },
  });
}

declare global {
  interface Window {
    inkPlayer?: ReturnType<typeof playerControls>;
  }
}
