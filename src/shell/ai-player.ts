import type { Action } from '@/content/bindings';
import clips from '@/content/ink-clips';
import { STARTING_INK_MODEL } from '@/content/wild-models';
import { localInk } from '@/systems/figures/ink-transition';
import type { OpenWorld } from '@/modes/open-world';
import { engineView } from './ai-perception';
import { AiWalking, isWalkDirection, walkingTurn } from './ai-walking';
import { DecisionPacing, localStride } from './ai-locomotion';
import { ActionFeedbackLog } from './ai-feedback';
import { aiRequest, AiRequestError, type AiRun } from './ai-session';
import { publishAiConversation, type ConversationNotice } from './ai-conversation';
import { AiActionScheduler } from './ai-action-scheduler';
import { AiInstinctDriver, instinctAttack } from './ai-instinct-driver';

export interface PlayerCommand {
  id?: string;
  action: string;
  intent?: string;
  ms?: number;
  right?: number;
  up?: number;
  targetId?: number;
}

interface DecisionReply extends PlayerCommand {
  contextEpoch: number;
  social?: ConversationNotice[];
  usage?: { prompt_tokens?: number | null; completion_tokens?: number | null } | null;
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
  let currentIntent: { id?: string; line: HTMLElement } | undefined;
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
      maxHp: combat.maxHp,
      position: player.position.toArray(),
      yaw: player.yaw,
      pitch: player.pitch,
      eye: player.eye.toArray(),
      grounded: player.grounded,
      flying: player.flying || player.gliding,
      water: player.waterMode,
      scene: game.ctx.scenes.active.name,
      attack: instinctAttack(game),
      ...(combat.infected ? { recovery: '在明澜祭坛洗礼可变回明澜' } : {}),
    };
  }
  function observe(combatOnly = false) {
    check();
    return {
      ...snapshot(),
      ...view(combatOnly),
      actions: actions(),
    };
  }
  function prepare({ id, action, intent, ms = 250, right = 0, up = 0 }: PlayerCommand, signal?: AbortSignal) {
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
    snapshot,
    prepare,
    annotate(id: string, intent: string) {
      if (currentIntent?.id !== id) return;
      currentIntent.line.textContent = intent.trim();
      currentIntent.line.hidden = !intent.trim();
    },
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
  reportStatus: (status: string) => void = () => {},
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
  const walking = new AiWalking(game.ctx.input);
  const feedback = new ActionFeedbackLog();
  const scheduler = new AiActionScheduler();
  const instinctLabel = panel.querySelector<HTMLElement>('.ai-watch-instinct')!;
  let currentRound: AbortController | undefined;
  let waitUntil = 0;
  let waitTimer: number | undefined;
  let stopReason = '';
  function finishWait(interrupted: boolean) {
    if (waitTimer === undefined) return;
    clearTimeout(waitTimer);
    waitTimer = undefined;
    waitUntil = 0;
    feedback.sample(
      controls.snapshot(),
      interrupted ? 'interrupted' : 'input_finished',
      interrupted ? '环境变化，停止等待' : '已完成等待或转向',
    );
  }
  function interrupt() {
    currentRound?.abort();
    finishWait(true);
    walking.stop(true);
    return scheduler.interrupt();
  }
  const instinct = new AiInstinctDriver(
    game,
    controls.snapshot,
    () => controls.observe(true),
    () => overlay.hidden && !game.net?.down && !signal.aborted,
    interrupt,
    (label) => {
      instinctLabel.textContent = label;
      instinctLabel.hidden = !label;
      panel.querySelector('.ai-watch-decision')?.classList.toggle('is-interrupted', !!label);
    },
  );
  walking.onStop = (interrupted) => {
    if (interrupted) currentRound?.abort();
    try {
      feedback.sample(
        controls.observe(),
        interrupted ? 'interrupted' : 'input_finished',
        interrupted
          ? stopReason || '环境或角色状态变化，已停止移动'
          : '移动输入结束；目标是否达成请依据当前观察',
      );
    } catch {
      /* Disconnect/menu prevents observing; never fabricate a success. */
    }
  };
  const stop = () => {
    finishWait(true);
    walking.stop(true);
    lifetime.abort();
    instinct.stop();
    void scheduler.interrupt();
    game.ctx.input.clear();
  };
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
  void (async () => {
    try {
      let previous: PlayerCommand | undefined;
      let feedbackEpoch: number | undefined;
      let failures = 0;
      let nextDecision = 0;
      const pacing = new DecisionPacing();
      while (!signal.aborted) {
        while (instinct.active && !signal.aborted) await delay(100, signal);
        const wait = nextDecision - performance.now();
        if (wait > 0) await delay(wait, signal);
        if (instinct.active) continue;
        const state = controls.observe();
        const instinctRevision = instinct.revision;
        const focus = game.ctx.interactions.focused;
        formLabel.textContent = state.form === 'ink' ? '墨怪' : '人类';
        feedback.sample(state);
        status.textContent = '';
        walking.interrupted = false;
        const round = new AbortController();
        currentRound = round;
        const abort = () => round.abort(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        const started = performance.now();
        nextDecision = started + 800;
        let issued: DecisionReply | undefined;
        let work: Promise<void> | undefined;
        let workError: unknown;
        const resetEpoch = (epoch: number) => {
          if (epoch === feedbackEpoch) return;
          if (feedbackEpoch !== undefined) {
            walking.stop();
            finishWait(true);
            feedback.reset();
            instinct.forgetFeedback();
          }
          previous = undefined;
          feedbackEpoch = epoch;
        };
        // A new interaction while waiting invalidates the old view. A dispatched
        // action may itself change focus, so leave its result to the action guard.
        const watch = setInterval(() => {
          if (round.signal.aborted || (issued && waitTimer === undefined)) return;
          const ctx = game.ctx;
          if (
            ctx.combat.hp < state.hp ||
            ctx.scenes.active.name !== state.scene ||
            ctx.interactions.focused !== focus ||
            ctx.combat.alive !== state.alive ||
            ctx.combat.infected !== (state.form === 'ink') ||
            ctx.state.observing !== state.observing
          ) {
            void interrupt();
          }
        }, 80);
        const deliver = (reply: DecisionReply) => {
          round.signal.throwIfAborted();
          resetEpoch(reply.contextEpoch);
          if (!reply.action || issued) return;
          issued = reply;
          pacing.record(performance.now() - started);
          work = scheduler
            .run(round.signal, async (actionSignal) => {
              // Pre-fetch while waiting, but respect the requested minimum pause.
              const left = waitUntil - performance.now();
              if (left > 0) await delay(left, actionSignal);
              finishWait(false);
              actionSignal.throwIfAborted();
              const { id, action, ms: duration, right, up, targetId, intent } = reply;
              const command = { id, action, ms: duration, right, up, targetId, intent };
              const latest = controls.observe();
              const target = targetId ? latest.objects.find((item) => item.id === targetId) : undefined;
              if (
                instinct.active ||
                instinct.revision !== instinctRevision ||
                walking.interrupted ||
                game.ctx.interactions.focused !== focus ||
                decisionOutdated(state, latest, command) ||
                (targetId &&
                  (!target ||
                    target.meters <= 2.1 ||
                    !latest.grounded ||
                    latest.flying ||
                    latest.water === 'swimming'))
              ) {
                walking.stop();
                feedback.begin(command, latest);
                feedback.sample(latest, 'not_executed', '角色、场景或可见目标已变化，重新观察');
                return;
              }
              previous = command;
              if (isWalkDirection(action) && duration !== 0) {
                feedback.sample(latest, 'input_finished', '已衔接下一动作；目标是否达成请依据当前观察');
                const { ms, key } = controls.prepare(
                  target ? { ...command, right: target.rightDeg } : command,
                  actionSignal,
                );
                const { scenes, interactions, combat, player } = game.ctx;
                const scene = scenes.active,
                  initialFocus = interactions.focused;
                const stride =
                  key === 'forward' && latest.grounded && !latest.flying && latest.water !== 'swimming'
                    ? localStride(game.ctx, targetId, () => controls.observe().objects)
                    : undefined;
                stopReason = '';
                walking.start(
                  key === 'forward' ? key : action,
                  ms,
                  () => {
                    if (
                      actionSignal.aborted ||
                      !overlay.hidden ||
                      game.net?.down ||
                      scenes.active !== scene ||
                      !combat.alive ||
                      combat.hp < latest.hp ||
                      combat.infected !== (latest.form === 'ink') ||
                      game.ctx.state.observing !== latest.observing ||
                      player.waterMode !== latest.water ||
                      (interactions.focused && interactions.focused !== initialFocus)
                    )
                      return false;
                    stopReason = stride?.() ?? '';
                    return !stopReason;
                  },
                  stride ? Math.max(3000, pacing.lead) : 3000,
                );
                feedback.begin(command, latest);
                await delay(pacing.sampleAfter(ms), actionSignal);
              } else {
                walking.stop();
                feedback.begin(command, latest);
                if (action === 'wait') {
                  const { ms } = controls.prepare(command, actionSignal);
                  waitUntil = performance.now() + ms;
                  waitTimer = window.setTimeout(() => finishWait(false), ms);
                  await delay(pacing.sampleAfter(ms), actionSignal);
                } else {
                  try {
                    const after = await controls.act(command, actionSignal);
                    feedback.sample(
                      after,
                      'input_finished',
                      '操作输入已结束；交互或攻击是否成功请依据观察变化',
                    );
                  } catch (error) {
                    feedback.sample(controls.snapshot(), 'interrupted', '动作被中断');
                    throw error;
                  }
                }
              }
            })
            .catch((error) => {
              workError = error;
              round.abort();
            });
        };
        try {
          const result = await aiRequest<DecisionReply>(
            'decide',
            round.signal,
            {
              id: config.id,
              room: config.room,
              token,
              invitation: config.invitation,
              observation: {
                ...state,
                previous,
                feedbackEpoch,
                feedback: [...feedback.receipts, ...instinct.feedback.receipts],
              },
            },
            deliver,
          );
          round.signal.throwIfAborted();
          if (!issued) deliver(result);
          else if (result.intent && result.id) {
            issued.intent = result.intent;
            if (previous?.id === result.id) previous.intent = result.intent;
            feedback.annotate(result.id, result.intent);
            controls.annotate(result.id, result.intent);
          }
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
          failures = 0;
          await work;
          if (workError) throw workError;
        } catch (error) {
          const interrupted = round.signal.aborted;
          round.abort();
          await work;
          if (signal.aborted) return;
          if (workError && !(workError instanceof DOMException && workError.name === 'AbortError'))
            throw workError;
          if (interrupted) continue;
          walking.stop(true);
          finishWait(true);
          const transient =
            error instanceof TypeError ||
            (error instanceof AiRequestError &&
              ([429, 502, 503, 504].includes(error.status) ||
                (error.status === 409 && error.message.startsWith('Agent 上下文'))));
          if (!transient || ++failures > 3) throw error;
          status.textContent = issued
            ? '动作已下发，后续回复中断 · 重新观察'
            : `模型暂时不可用 · 准备第 ${failures} 次重试`;
          await delay(750 * 2 ** (failures - 1), signal);
        } finally {
          clearInterval(watch);
          signal.removeEventListener('abort', abort);
          if (currentRound === round) currentRound = undefined;
        }
      }
    } catch (error) {
      finishWait(true);
      walking.stop(true);
      instinct.stop();
      if (signal.aborted) return;
      game.ctx.input.clear();
      status.textContent =
        '已停止 · ' +
        (error instanceof TypeError && error.message === 'Failed to fetch'
          ? '网络连接失败'
          : error instanceof Error
            ? error.message
            : String(error));
      reportStatus(status.textContent);
    }
  })();
}

declare global {
  interface Window {
    inkPlayer?: ReturnType<typeof playerControls>;
  }
}
