import type { Action } from '@/content/bindings';
import clips from '@/content/ink-clips';
import { STARTING_INK_MODEL } from '@/content/wild-models';
import { localInk } from '@/systems/figures/ink-transition';
import type { OpenWorld } from '@/modes/open-world';
import { engineView } from './ai-perception';
import { AiWalking, isWalkDirection, walkingTurn } from './ai-walking';
import { aiRequest, AiRequestError, type AiRun } from './ai-session';

export interface PlayerCommand {
  action: string;
  intent?: string;
  ms?: number;
  right?: number;
  up?: number;
}

export function playerControls(
  game: OpenWorld,
  canvas: HTMLCanvasElement,
  overlay: HTMLElement,
  readout?: HTMLElement,
) {
  const { combat, input, player, state } = game.ctx;
  const view = engineView(game.ctx);
  const decision = readout ?? document.createElement('aside');
  if (!readout) {
    decision.className = 'ai-decision';
    decision.setAttribute('role', 'status');
    canvas.insertAdjacentElement('afterend', decision);
  }
  let busy = false;
  function actions(): Partial<Record<Action | 'wait', string>> {
    const common = {
      wait: '等待或转向',
      forward: '向前',
      back: player.grounded ? '转身向后走' : '后退',
      left: player.grounded ? '左转后向前走' : '向左',
      right: player.grounded ? '右转后向前走' : '向右',
      interact: '执行当前互动提示，必要时长按',
    };
    if (!combat.alive) return { wait: '等待复活' };
    if (!combat.infected)
      return {
        ...common,
        jump: '跳跃',
        sit: '坐下',
        lieDown: '躺下',
        secondary: '次要互动',
        talk: '交谈',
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
      ...(native.Attack ? { use: '攻击' } : {}),
      ...(native.Jump ? { jump: '跳跃' } : {}),
    };
  }
  function check() {
    if (game.net?.down) throw Error(game.net.down);
    if (!overlay.hidden) throw Error('游戏菜单已打开');
  }
  function observe() {
    check();
    return {
      form: combat.infected ? 'ink' : 'human',
      alive: combat.alive,
      observing: state.observing,
      hp: combat.hp,
      maxHp: combat.maxHp,
      position: player.position.toArray(),
      yaw: player.yaw,
      water: player.waterMode,
      ...(combat.infected ? { recovery: '联机时可由伙伴用画笔恢复人形' } : {}),
      ...view(),
      actions: actions(),
    };
  }
  function prepare({ action, intent, ms = 250, right = 0, up = 0 }: PlayerCommand, signal?: AbortSignal) {
    check();
    signal?.throwIfAborted();
    const available = actions();
    if (busy || !Object.hasOwn(available, action)) throw Error('当前无法执行该动作');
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
        : [action === 'interact' ? '互动' : available[action as Action]];
    if (right) details.push((right > 0 ? '右转' : '左转') + Math.abs(right) + '°');
    if (up) details.push((up > 0 ? '抬头' : '低头') + Math.abs(up) + '°');
    const actionLine = document.createElement('div');
    actionLine.textContent = details.join(' · ');
    const intentLine = document.createElement('div');
    intentLine.textContent = typeof intent === 'string' ? intent.trim() : '';
    if (readout) {
      const entry = document.createElement('li');
      const content = document.createElement('div');
      const heading = document.createElement('div');
      heading.className = 'ai-watch-heading';
      const compass = document.createElement('i');
      compass.setAttribute('aria-hidden', 'true');
      const turn = right + (player.grounded && !player.flying && player.waterMode !== 'swimming' && ms > 0 && isWalkDirection(action) ? walkingTurn[action] : 0);
      compass.style.transform = `rotate(${turn}deg)`;
      const bearing = document.createElement('small');
      bearing.textContent = `航向偏角  ${turn > 0 ? '+' : ''}${turn}°`;
      actionLine.append(bearing);
      heading.append(compass, actionLine);
      content.append(heading);
      intentLine.className = 'ai-watch-intent';
      if (intentLine.textContent && intentLine.textContent !== actionLine.textContent)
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
        entry.animate([{ transform: 'translateY(-100%)', opacity: 0 }, { transform: 'none', opacity: 1 }], timing);
        const matrix = new DOMMatrixReadOnly(startAngle === 'none' ? undefined : startAngle);
        const from = Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
        const delta = ((turn - from + 540) % 360) - 180;
        compass.animate([{ transform: `rotate(${from}deg)` }, { transform: `rotate(${from + delta}deg)` }],
          { ...timing, duration: 400 });
        if (previous) {
          previous.setAttribute('aria-hidden', 'true');
          readout.append(previous);
          const exit = previous.animate(
            [{ transform: exitFrom, opacity: 1 }, { transform: 'translateY(100%)', opacity: 0 }],
            { ...timing, fill: 'forwards' },
          );
          exit.onfinish = () => previous.remove();
        }
      }
    } else {
      decision.replaceChildren(intentLine, actionLine);
    }
    const groundWalk = ms > 0 && player.grounded && !player.flying && player.waterMode !== 'swimming' && isWalkDirection(action);
    input.turnDegrees(right + (groundWalk ? walkingTurn[action] : 0), up);
    return { ms, key: groundWalk ? 'forward' as const : action as Action };
  }
  return {
    observe,
    prepare,
    async act(command: PlayerCommand, signal?: AbortSignal) {
      const { ms, key } = prepare(command, signal);
      const { action } = command;
      busy = true;
      try {
        if (action !== 'wait') {
          input.tap(key);
          input.setHeld(key, true);
        }
        await delay(ms, signal);
      } finally {
        if (action !== 'wait') input.setHeld(key, false);
        busy = false;
      }
      return observe();
    },
  };
}

type Observation = ReturnType<ReturnType<typeof playerControls>['observe']>;
export function decisionOutdated(before: Observation, now: Observation, command: PlayerCommand): boolean {
  return (
    before.scene !== now.scene ||
    before.form !== now.form ||
    before.observing !== now.observing ||
    before.alive !== now.alive ||
    now.hp < before.hp ||
    !Object.hasOwn(now.actions, command.action) ||
    (command.action === 'interact' && before.prompt !== now.prompt) ||
    (command.action === 'secondary' && before.secondaryPrompt !== now.secondaryPrompt) ||
    (command.action === 'talk' && before.talkPrompt !== now.talkPrompt)
  );
}
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      window.clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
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
): void {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const panel = document.createElement('aside');
  panel.className = 'ai-watch';
  panel.innerHTML = `
    <header><div class="ai-watch-identity"><span class="ai-watch-eyebrow">AI 观战</span><div><strong></strong> <span data-form></span></div></div>
      <button type="button">↶ 停止并返回</button></header>
    <div class="ai-watch-info"><label>生命 <progress max="100" value="0"></progress></label> <b data-hp>—</b></div>
    <div role="status"></div>
    <section class="ai-watch-decision" aria-label="当前决策">
      <h2>当前决策</h2>
      <ol class="ai-watch-action" aria-label="当前行动"></ol>
    </section>
    <footer class="ai-watch-meter" aria-label="最近一次已采用决策的模型用量">
      <div class="ai-watch-meter-heading">模型调用 <span>本次用量 · <b data-total>—</b> tokens</span></div>
      <div class="ai-watch-usage">
        <span>输入 <b data-usage-input>—</b></span>
        <span>输出 <b data-usage-output>—</b></span>
      </div>
      <div class="ai-watch-ratio" aria-hidden="true" hidden><i></i></div>
    </footer>`;
  panel.querySelector('strong')!.textContent = config.nickname;
  const status = panel.querySelector<HTMLElement>('[role="status"]')!;
  const formLabel = panel.querySelector<HTMLElement>('[data-form]')!;
  const hp = panel.querySelector<HTMLElement>('[data-hp]')!;
  const health = panel.querySelector('progress')!;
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
  const walking = new AiWalking(game.ctx.input);
  const stop = () => {
    walking.stop();
    lifetime.abort();
    game.ctx.input.clear();
  };
  panel.querySelector('button')!.onclick = () => {
    stop();
    leave();
  };
  window.addEventListener('pagehide', stop, { signal, once: true });
  canvas.addEventListener('pointerdown', () => game.audio.start(), { signal, once: true });
  canvas.insertAdjacentElement('afterend', panel);

  const pending = new AbortController();
  const connectionLost = () => {
    stop();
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
  void (async () => {
    try {
      let previous: PlayerCommand | undefined;
      let failures = 0;
      let nextDecision = 0;
      while (!signal.aborted) {
        const wait = nextDecision - performance.now();
        if (wait > 0) await delay(wait, signal);
        const state = controls.observe();
        const form = state.form === 'ink' ? '墨怪' : '人类';
        formLabel.textContent = form;
        hp.textContent = String(Math.ceil(state.hp));
        health.max = Math.max(1, state.maxHp);
        health.value = state.hp;
        status.textContent = '';
        // Once stopped, the new observation is a valid starting point again.
        walking.interrupted = false;
        let command: PlayerCommand;
        let usage: { prompt_tokens?: number | null; completion_tokens?: number | null } | null;
        try {
          nextDecision = performance.now() + 800;
          ({ usage, ...command } = await aiRequest<PlayerCommand & { usage: typeof usage }>(
            'decide',
            signal,
            {
              id: config.id,
              token,
              observation: { ...state, previous },
            },
          ));
          failures = 0;
        } catch (error) {
          walking.stop();
          const transient =
            error instanceof TypeError ||
            (error instanceof AiRequestError && [429, 502, 503, 504].includes(error.status));
          if (!transient || signal.aborted || ++failures > 3) throw error;
          status.textContent = `模型暂时不可用 · 准备第 ${failures} 次重试`;
          await delay(750 * 2 ** (failures - 1), signal);
          continue;
        }
        signal.throwIfAborted();
        const latest = controls.observe();
        if (walking.interrupted || decisionOutdated(state, latest, command)) {
          walking.stop();
          continue;
        }
        inputTokens.textContent = formatTokens(usage?.prompt_tokens);
        outputTokens.textContent = formatTokens(usage?.completion_tokens);
        const total = usage?.prompt_tokens != null && usage.completion_tokens != null
          ? usage.prompt_tokens + usage.completion_tokens : null;
        totalLabel.textContent = total == null ? '—' : formatTokens(total);
        ratio.parentElement!.hidden = !total;
        ratio.style.width = total ? `${100 * usage!.prompt_tokens! / total}%` : '0';
        if (isWalkDirection(command.action) && command.ms !== 0) {
          const { ms, key } = controls.prepare(command, signal);
          const { scenes, interactions, combat, player } = game.ctx;
          const scene = scenes.active,
            focus = interactions.focused;
          walking.start(
            key === 'forward' ? key : command.action,
            ms,
            () =>
              !signal.aborted &&
              overlay.hidden &&
              !game.net?.down &&
              scenes.active === scene &&
              combat.alive &&
              combat.hp >= latest.hp &&
              combat.infected === (latest.form === 'ink') &&
              game.ctx.state.observing === latest.observing &&
              player.waterMode === latest.water &&
              (!interactions.focused || interactions.focused === focus),
          );
          // Sample after movement begins, leaving time for inference before the planned stride ends.
          await delay(Math.max(120, ms - 1800), signal);
        } else {
          walking.stop();
          await controls.act(command, signal);
        }
        previous = command;
      }
    } catch (error) {
      walking.stop();
      if (signal.aborted) return;
      game.ctx.input.clear();
      status.textContent = '已停止 · ' + (error instanceof TypeError && error.message === 'Failed to fetch'
        ? '网络连接失败'
        : error instanceof Error ? error.message : String(error));
    }
  })();
}

declare global {
  interface Window {
    inkPlayer?: ReturnType<typeof playerControls>;
  }
}
