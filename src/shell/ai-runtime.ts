import type { OpenWorld } from '@/modes/open-world';
import type { playerControls, PlayerCommand } from './ai-player';
import { AiWalking, isWalkDirection } from './ai-walking';
import { DecisionPacing, localStride } from './ai-locomotion';
import { ActionFeedbackLog, type ActionFeedback } from './ai-feedback';
import { aiRequest, AiRequestError, rateLimitDelay, type AiRun } from './ai-session';
import type { ConversationNotice } from './ai-conversation';
import { AiActionScheduler } from './ai-action-scheduler';
import { AiInstinctDriver } from './ai-instinct-driver';
import { isSkill, runSkill } from './ai-skills';
import { listenForOutcomes, WorldJournal, type WorldFact } from './ai-events';

interface DecisionReply extends PlayerCommand {
  contextEpoch: number;
  social?: ConversationNotice[];
  usage?: { prompt_tokens?: number | null; completion_tokens?: number | null } | null;
}

type Observation = ReturnType<ReturnType<typeof playerControls>['observe']>;

/** The server accepts a 16 KiB observation. Aim points are used only by local
 * reflexes. Compact older details before dropping any unacknowledged receipt. */
export function decisionInput(
  state: Observation,
  feedbackEpoch: number | undefined,
  feedback: ActionFeedback[],
  worldEvents: WorldFact[] = [],
) {
  const objects = state.objects.map(({ aimPosition: _, ...object }) => object);
  const { visibleIds: _ids, ...publicState } = state;
  const input = {
    ...publicState,
    objects,
    feedbackEpoch,
    worldEvents,
    feedback: feedback.map((r) => ({ ...r })),
  };
  const encoder = new TextEncoder();
  const fits = () => encoder.encode(JSON.stringify(input)).length <= 16384;
  if (!fits()) {
    for (const receipt of input.feedback) {
      delete receipt.intent;
      if (receipt.events) receipt.events = receipt.events.slice(0, 1);
      if (fits()) break;
    }
    // Keep visible targets intact when long histories would push them out.
    for (const receipt of input.feedback) {
      if (fits()) break;
      delete receipt.events;
    }
    while (!fits() && input.objects.length > 1) {
      const tail = input.objects.length - 1;
      input.objects.splice(input.objects[tail]!.id === input.focusId ? tail - 1 : tail, 1);
    }
    if (!input.objects.some((o) => o.id === input.focusId)) delete input.focusId;
    input.actions = { ...input.actions };
    if (!input.objects.some((o) => o.canTalk)) delete input.actions.talkTo;
    if (!input.objects.some((o) => o.interaction?.primary)) delete input.actions.interactWith;
  }
  return input;
}
export function decisionOutdated(before: Observation, now: Observation, command: PlayerCommand): boolean {
  return (
    before.scene !== now.scene ||
    before.sceneKey !== now.sceneKey ||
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
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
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

export function simulationClock(loop?: Pick<OpenWorld['loop'], 'simulationMs'>) {
  const now = () => loop?.simulationMs ?? performance.now();
  return {
    now,
    async delay(ms: number, signal?: AbortSignal) {
      if (!loop) return delay(ms, signal);
      let sampled = now(),
        lastStep = performance.now();
      const deadline = sampled + ms;
      while (deadline - sampled > 0.001) {
        await delay(Math.max(1, Math.min(80, deadline - sampled)), signal);
        const next = now();
        if (next !== sampled) lastStep = performance.now();
        else if (performance.now() - lastStep > 5000) throw Error('游戏模拟已停止推进');
        sampled = next;
      }
    },
  };
}

interface AgentObserver {
  instinct(label: string): void;
  form(value: string): void;
  status(value: string): void;
  result(reply: DecisionReply): void;
  reportStatus(message: string, phase?: 'waiting' | 'ready' | 'error'): void;
}

/** The same controller runs while spectating or simulating an unselected player. */
export async function runAiPlayer(
  game: OpenWorld,
  controls: ReturnType<typeof playerControls>,
  config: AiRun,
  token: string,
  signal: AbortSignal,
  available: () => boolean,
  observer: AgentObserver,
): Promise<void> {
  if (signal.aborted) return;
  const { reportStatus } = observer;
  const { clock } = controls;
  const walking = new AiWalking(game.ctx.input, clock.now);
  const feedback = new ActionFeedbackLog(clock.now);
  const journal = new WorldJournal();
  const unsubscribe = listenForOutcomes(game.ctx, feedback, journal);
  let mailRevision = 0;
  window.addEventListener(
    'message',
    (event) => {
      if (
        event.origin === location.origin &&
        event.source === window.parent &&
        event.data?.type === 'miralan:ai-inbox'
      )
        mailRevision++;
    },
    { signal },
  );
  signal.addEventListener('abort', unsubscribe, { once: true });
  const scheduler = new AiActionScheduler();
  let currentRound: AbortController | undefined;
  let waitUntil = 0;
  let waitTimer: AbortController | undefined;
  let stopReason = '';
  function finishWait(interrupted: boolean) {
    if (waitTimer === undefined) return;
    waitTimer.abort();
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
    () => available() && !game.net?.down && !signal.aborted,
    interrupt,
    observer.instinct,
  );
  walking.onStop = (interrupted) => {
    if (interrupted) currentRound?.abort();
    try {
      feedback.sample(
        controls.snapshot(),
        interrupted ? 'interrupted' : 'input_finished',
        interrupted
          ? stopReason || '环境或角色状态变化，已停止移动'
          : '移动输入结束；目标是否达成请依据当前观察',
      );
    } catch {
      /* Disconnect/menu prevents observing; never fabricate a success. */
    }
  };
  signal.addEventListener(
    'abort',
    () => {
      finishWait(true);
      walking.stop(true);
      instinct.stop();
      void scheduler.interrupt();
      game.ctx.input.clear();
    },
    { once: true },
  );
  try {
    let preferredTarget: number | undefined;
    let feedbackEpoch: number | undefined;
    let failures = 0;
    let limited = 0;
    let nextDecision = 0;
    const pacing = new DecisionPacing();
    while (!signal.aborted) {
      while (instinct.active && !signal.aborted) await delay(100, signal);
      const wait = nextDecision - performance.now();
      if (wait > 0) {
        await delay(Math.ceil(Math.min(wait, 2_000_000_000)), signal);
        continue;
      }
      if (instinct.active) continue;
      const state = controls.observe(false, preferredTarget, true);
      const instinctRevision = instinct.revision;
      const focus = game.ctx.interactions.focused;
      observer.form(state.form);
      feedback.sample(state);
      const receipts = [...feedback.receipts, ...instinct.feedback.receipts];
      const inbox = mailRevision;
      const facts = feedbackEpoch === undefined ? [] : journal.batch();
      observer.status(limited ? '正在重新请求模型…' : '');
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
      let tailTimer: number | undefined;
      let receivedFinal = false;
      const resetEpoch = (epoch: number) => {
        if (epoch === feedbackEpoch) return;
        if (feedbackEpoch !== undefined) {
          walking.stop();
          finishWait(true);
          feedback.reset();
          journal.clear();
          instinct.forgetFeedback();
        }
        preferredTarget = undefined;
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
        if (limited) {
          limited = 0;
          observer.status('');
          reportStatus('正在游玩', 'ready');
        }
        resetEpoch(reply.contextEpoch);
        feedback.acknowledge(receipts);
        journal.acknowledge(facts);
        instinct.feedback.acknowledge(receipts);
        if (!reply.action || issued) return;
        issued = reply;
        pacing.record(performance.now() - started);
        work = scheduler
          .run(round.signal, async (actionSignal) => {
            // Pre-fetch while waiting, but respect the requested minimum pause.
            const left = waitUntil - clock.now();
            if (left > 0) await clock.delay(left, actionSignal);
            finishWait(false);
            actionSignal.throwIfAborted();
            const { id, action, ms: duration, right, up, targetId, intent } = reply;
            const command = {
              id,
              action,
              ms: duration,
              right,
              up,
              targetId,
              intent,
              destination: reply.destination,
            };
            const latest = controls.observe(false, targetId, true);
            const target = targetId ? latest.objects.find((item) => item.id === targetId) : undefined;
            if (
              instinct.active ||
              instinct.revision !== instinctRevision ||
              walking.interrupted ||
              game.ctx.interactions.focused !== focus ||
              decisionOutdated(state, latest, command) ||
              (targetId &&
                (!target ||
                  (action === 'forward' && target.meters <= 2.1) ||
                  !latest.grounded ||
                  latest.flying ||
                  latest.water === 'swimming'))
            ) {
              walking.stop();
              feedback.begin(command, latest);
              feedback.sample(latest, 'not_executed', '角色、场景或可见目标已变化，重新观察');
              return;
            }
            preferredTarget = targetId;
            if (isSkill(action)) {
              walking.stop();
              feedback.begin(command, latest);
              try {
                const result = await runSkill(
                  game.ctx,
                  command,
                  latest,
                  {
                    ...controls,
                    delay: clock.delay,
                    now: clock.now,
                    messagePending: () => inbox !== mailRevision,
                    available: () => available() && !game.net?.down && !instinct.active,
                    record: (event) => feedback.record(event),
                  },
                  actionSignal,
                );
                feedback.sample(controls.snapshot(), result.status, result.reason);
              } catch (error) {
                feedback.sample(controls.snapshot(), 'interrupted', '技能被中断');
                throw error;
              }
              return;
            }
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
                  ? localStride(
                      game.ctx,
                      targetId,
                      () => {
                        const waypoint = targetId && controls.target(targetId);
                        return waypoint ? [waypoint] : [];
                      },
                      2.1,
                      clock.now,
                    )
                  : undefined;
              stopReason = '';
              walking.start(
                key === 'forward' ? key : action,
                ms,
                () => {
                  if (
                    actionSignal.aborted ||
                    !available() ||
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
              await clock.delay(pacing.sampleAfter(ms), actionSignal);
            } else {
              walking.stop();
              feedback.begin(command, latest);
              if (action === 'wait') {
                const { ms } = controls.prepare(command, actionSignal);
                waitUntil = clock.now() + ms;
                const timer = (waitTimer = new AbortController());
                void clock.delay(ms, timer.signal).then(
                  () => {
                    if (waitTimer === timer) finishWait(false);
                  },
                  () => {
                    if (waitTimer === timer) finishWait(true);
                  },
                );
                await clock.delay(pacing.sampleAfter(ms), actionSignal);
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
          .then(() => {
            // Once the next observation is due, a stalled metadata tail must not
            // keep the agent idle until the 40-second provider timeout.
            if (!receivedFinal && !round.signal.aborted) {
              tailTimer = window.setTimeout(() => round.abort(), 2000);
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
            observation: decisionInput(state, feedbackEpoch, receipts, facts),
          },
          deliver,
        );
        receivedFinal = true;
        clearTimeout(tailTimer);
        round.signal.throwIfAborted();
        if (!issued) deliver(result);
        else if (result.intent && result.id) {
          issued.intent = result.intent;
          feedback.annotate(result.id, result.intent);
          controls.annotate(result.id, result.intent);
        }
        observer.result(result);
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
        const retry = rateLimitDelay(error, limited);
        if (retry !== undefined) {
          limited++;
          failures = 0;
          nextDecision = performance.now() + retry;
          const at = new Date(Date.now() + retry).toLocaleTimeString('zh-CN', { hour12: false });
          const cause =
            error instanceof AiRequestError && error.limit === 'local' ? '游戏请求繁忙' : '模型限流（429）';
          const message = `${cause} · ${at} 自动重试`;
          observer.status(message);
          reportStatus(message, 'waiting');
          continue;
        }
        const transient =
          error instanceof TypeError ||
          (error instanceof AiRequestError &&
            ([502, 503, 504].includes(error.status) ||
              (error.status === 409 && error.message.startsWith('Agent 上下文'))));
        if (!transient || ++failures > 3) throw error;
        observer.status(
          issued ? '动作已下发，后续回复中断 · 重新观察' : `模型暂时不可用 · 准备第 ${failures} 次重试`,
        );
        await delay(750 * 2 ** (failures - 1), signal);
      } finally {
        clearTimeout(tailTimer);
        clearInterval(watch);
        signal.removeEventListener('abort', abort);
        if (currentRound === round) currentRound = undefined;
      }
    }
  } catch (error) {
    finishWait(true);
    walking.stop(true);
    instinct.stop();
    unsubscribe();
    if (signal.aborted) return;
    game.ctx.input.clear();
    const message =
      '已停止 · ' +
      (error instanceof TypeError && error.message === 'Failed to fetch'
        ? '网络连接失败'
        : error instanceof Error
          ? error.message
          : String(error));
    observer.status(message);
    reportStatus(message, 'error');
  }
}
