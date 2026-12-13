import type { GameContext } from '@/game/types';
import type { PlayerCommand } from './ai-player';
import { localStride, type VisibleWaypoint } from './ai-locomotion';

export const skillNames = {
  retrace: '返回上一个走过的地点',
  approach: '接近可见目标',
  follow: '跟随可见目标',
  talkTo: '走近并交谈',
  interactWith: '走近并执行主互动',
  explore: '向前探索至有新发现',
  inspect: '转身环视并记录新发现',
  retreat: '转向撤离',
  waitFor: '等待视野或互动变化',
};
export type Skill = keyof typeof skillNames;
export function isSkill(action: string): action is Skill {
  return Object.hasOwn(skillNames, action);
}

export function availableSkills(
  objects: readonly { kind: string; canTalk?: boolean; interaction?: { primary?: string } }[],
  human: boolean,
) {
  return {
    retrace: skillNames.retrace,
    explore: skillNames.explore,
    inspect: skillNames.inspect,
    retreat: skillNames.retreat,
    waitFor: skillNames.waitFor,
    ...(objects.length && { approach: skillNames.approach, follow: skillNames.follow }),
    ...(objects.some((o) => o.interaction?.primary) && { interactWith: skillNames.interactWith }),
    ...(human && objects.some((o) => o.canTalk) && { talkTo: skillNames.talkTo }),
  };
}

interface SkillView {
  visibleIds: readonly number[];
  prompt?: string;
  talkPrompt?: string;
  secondaryPrompt?: string;
  objects: readonly (VisibleWaypoint & {
    name: string;
    kind: string;
    canTalk?: boolean;
    interaction?: { primary?: string };
  })[];
}
interface SkillIO {
  prepare(command: PlayerCommand, signal: AbortSignal): unknown;
  now(): number;
  messagePending(): boolean;
  target(id: number): VisibleWaypoint | undefined;
  focused(id: number): boolean;
  observe(): SkillView;
  available(): boolean;
  record(event: string): void;
  delay(ms: number, signal: AbortSignal): Promise<void>;
}
type Result = { status: 'input_finished' | 'interrupted' | 'not_executed'; reason: string };
const finish = (reason: string): Result => ({ status: 'input_finished', reason });
const stop = (reason: string): Result => ({ status: 'interrupted', reason });

/** Timers only wake the controller. A new model call follows an event, failure or deadline. */
export async function runSkill(
  ctx: GameContext,
  command: PlayerCommand,
  initial: SkillView,
  io: SkillIO,
  signal: AbortSignal,
): Promise<Result> {
  const { action, targetId } = command;
  const withInteraction = action === 'talkTo' || action === 'interactWith';
  const needsTarget = withInteraction || action === 'approach' || action === 'follow';
  const target = initial.objects.find((o) => o.id === targetId);
  if (
    needsTarget !== !!targetId ||
    (needsTarget && !target) ||
    (withInteraction && target?.kind !== 'interactable') ||
    (action === 'talkTo' && !target?.canTalk) ||
    (action === 'interactWith' && !target?.interaction?.primary)
  )
    return { status: 'not_executed', reason: '目标类型不匹配或已不可见' };
  const { player, combat, scenes, input, interactions } = ctx;
  const destination = command.destination;
  const returning = action === 'retrace';
  function back(): VisibleWaypoint | undefined {
    if (!destination || destination.length !== 3 || !destination.every(Number.isFinite)) return;
    const dx = destination[0] - player.position.x,
      dz = destination[2] - player.position.z;
    const angle = player.yaw - Math.atan2(-dx, -dz);
    return {
      id: -1,
      meters: Math.hypot(dx, dz, destination[1] - player.position.y),
      rightDeg: (Math.atan2(Math.sin(angle), Math.cos(angle)) * 180) / Math.PI,
    };
  }
  const home = returning ? back() : undefined;
  if (returning && (!home || home.meters > 45)) return { status: 'not_executed', reason: '回溯地点已过期' };
  const right =
    home?.rightDeg ?? target?.rightDeg ?? (action === 'retreat' && !command.right ? 180 : command.right);
  io.prepare({ ...command, right }, signal);
  const scene = scenes.active,
    focus = interactions.focused;
  const initialYaw = player.yaw;
  const hp = combat.hp,
    infected = combat.infected,
    observing = ctx.state.observing;
  const duration = command.ms ?? (action === 'inspect' ? 2400 : 8000);
  const start = io.now(),
    end = start + duration;
  const known = new Set(initial.visibleIds);
  let moving = false,
    stride: ReturnType<typeof localStride> | undefined;
  let nextLook = 0,
    swept = 0;
  let waypoint: VisibleWaypoint | undefined;
  function move(on: boolean) {
    if (moving === on) return;
    input.setHeld('forward', on);
    moving = on;
    stride = on
      ? localStride(
          ctx,
          returning ? -1 : targetId,
          () => (waypoint ? [waypoint] : []),
          withInteraction ? 0.6 : 2.1,
          io.now,
        )
      : undefined;
  }
  function changed() {
    return (
      !io.available() ||
      scenes.active !== scene ||
      !combat.alive ||
      combat.infected !== infected ||
      combat.hp < hp ||
      ctx.state.observing !== observing ||
      player.flying ||
      player.gliding ||
      !player.grounded ||
      player.waterMode === 'swimming'
    );
  }
  async function activate(id: number): Promise<Result> {
    move(false);
    const item = interactions.focused;
    const key = action === 'talkTo' ? 'talk' : 'interact';
    const option = key === 'talk' ? item?.talk : item;
    if (!item || !io.focused(id) || !option?.label() || option.canHold?.() === false)
      return stop('当前目标没有可用的互动提示');
    const release = interactions.guardNext?.(item);
    let activated = false;
    const off = ctx.events.on('interaction:activated', (event) => {
      if (event.key === key) activated = true;
    });
    try {
      input.tap(key);
      input.setHeld(key, true);
      // Approach and charging are separate phases. A nine-second hold must
      // still work even if the approach consumed most of the movement budget.
      const until = io.now() + (option.holdSeconds ?? 0) * 1000 + 600;
      while (!activated && io.now() < until) {
        await io.delay(50, signal);
        if (!activated && (changed() || !io.focused(id))) return stop('互动条件已改变');
      }
      return activated ? finish('已触发目标互动，以实际事件为准') : stop('未观察到互动触发');
    } finally {
      input.setHeld(key, false);
      input.cancelTap?.(key);
      off();
      release?.();
    }
  }
  try {
    // Input.turnDegrees is consumed on the next simulation step. Don't steer or
    // probe the ground along the old heading while that change is still queued.
    if (targetId || right || command.up || action === 'retreat') {
      await io.delay(Math.min(80, duration), signal);
    }
    while (io.now() < end - 0.001) {
      signal.throwIfAborted();
      if (changed()) return stop('角色或环境发生变化');
      if (io.messagePending() && action !== 'retreat') return finish('收到伙伴消息，重新观察');
      const now = io.now();
      if (returning) {
        waypoint = back();
        if (!waypoint || waypoint.meters > 45) return stop('回溯地点不可达');
        if (waypoint.meters <= 2.1) return finish('已回到先前走过的地点');
        move(true);
      } else if (targetId) {
        waypoint = io.target(targetId);
        if (!waypoint) return stop('目标离开视野');
        if (withInteraction && io.focused(targetId)) return await activate(targetId);
        if (action === 'follow') {
          if (waypoint.meters <= 2.6) move(false);
          else if (waypoint.meters >= 3.6) move(true);
          if (!moving && Math.abs(waypoint.rightDeg) > 5) input.turnDegrees(waypoint.rightDeg, 0);
        } else if (waypoint.meters <= (withInteraction ? 0.6 : 2.1)) {
          return withInteraction ? stop('靠近后仍未聚焦指定目标') : finish('已靠近目标');
        } else move(true);
      } else {
        if (interactions.focused !== focus && action !== 'retreat') return finish('互动提示变化，重新观察');
        if (action === 'inspect') {
          const angle = Math.min(360, Math.floor(((now - start) / duration) * 8 + 1) * 45);
          if (angle > swept) {
            input.turnDegrees(angle - swept, 0);
            swept = angle;
          }
        } else if (action !== 'waitFor') move(true);
        if (action !== 'retreat' && now >= nextLook) {
          nextLook = now + (action === 'inspect' ? 160 : 500);
          const view = io.observe();
          if (
            action === 'waitFor' &&
            (view.prompt !== initial.prompt ||
              view.talkPrompt !== initial.talkPrompt ||
              view.secondaryPrompt !== initial.secondaryPrompt)
          )
            return finish('互动提示变化，重新观察');
          for (const object of view.objects) {
            if (known.has(object.id)) continue;
            known.add(object.id);
            const bearing = initialYaw - player.yaw + (object.rightDeg * Math.PI) / 180;
            const angle = Math.round((Math.atan2(Math.sin(bearing), Math.cos(bearing)) * 180) / Math.PI);
            io.record(
              `新发现 ${object.name}，距离 ${object.meters} 米，相对起始朝向${angle < 0 ? '左' : '右'}偏 ${Math.abs(angle)}°`,
            );
            if (action !== 'inspect') return finish('发现新的可见对象');
          }
          for (const id of view.visibleIds) known.add(id);
        }
      }
      const blocked = stride?.();
      if (blocked) return stop(blocked);
      await io.delay(Math.min(80, Math.max(0, end - io.now())), signal);
    }
    return withInteraction || action === 'approach' || returning
      ? stop('未在时限内到达目标')
      : finish('已到复评时间');
  } finally {
    move(false);
  }
}
