import { Vector3 } from 'three';
import type { OpenWorld } from '@/modes/open-world';
import type { GameEvents } from '@/game/events';
import type { Action } from '@/content/bindings';
import { humanAttack, ROLE_ATTACKS, attackBinding } from '@/content/role-combat';
import { inkPlayerModel } from '@/content/player-model-roster';
import { ENEMIES, enemyIndex } from '@/content/enemies';
import { STARTING_INK_MODEL } from '@/content/wild-models';
import clips from '@/content/ink-clips';
import { localInk } from '@/systems/figures/ink-transition';
import { AiInstinct, type InstinctSnapshot } from './ai-instinct';
import { ActionFeedbackLog } from './ai-feedback';

export function instinctAttack(game: OpenWorld) {
  const { combat, player } = game.ctx;
  if (!combat.infected) {
    const attack = humanAttack(player.currentLook?.character);
    return (
      attack && {
        range: attack.range,
        interval: attack.interval,
        hold: player.currentLook?.character === 'rpg/Ranger' ? 350 : 180,
        key: attackBinding(attack).action as Action,
      }
    );
  }
  const model = localInk.get(game.ctx)?.model ?? STARTING_INK_MODEL;
  const role = inkPlayerModel(model);
  const attack = role && ROLE_ATTACKS[role.key];
  const seconds = attack?.interval ?? clips[model].Attack;
  return seconds
    ? {
        range: attack?.range ?? 1.3 + ENEMIES[enemyIndex(model)]!.halfWidth,
        interval: seconds,
        hold: 180,
        key: attack ? (attackBinding(attack).action as Action) : undefined,
      }
    : undefined;
}

/** Check the actual collision world before reflex locomotion; no blind cliff escape. */
export function instinctStepSafe(game: Pick<OpenWorld, 'ctx'>): boolean {
  const { player, scenes } = game.ctx;
  const direction = new Vector3(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
  const waist = player.position.clone().add(new Vector3(0, 0.6, 0));
  if (scenes.active.physics.raycast(waist, direction, 1.4)) return false;
  const ahead = waist.addScaledVector(direction, 1.4).add(new Vector3(0, 0.6, 0));
  const ground = scenes.active.physics.raycast(ahead, new Vector3(0, -1, 0), 2.4);
  return !!ground;
}

export class AiInstinctDriver {
  readonly feedback = new ActionFeedbackLog(() => performance.now(), 4);
  readonly policy = new AiInstinct();
  revision = 0;
  active = false;
  private stopped = false;
  private busy = false;
  private mode = '';
  private savedSlot?: number;
  private scope = '';
  private scene;
  private hit?: {
    event: GameEvents['player:hurt'];
    at: number;
    scope: string;
    scene: OpenWorld['ctx']['scenes']['active'];
  };
  private last = performance.now();
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly off: () => void;

  constructor(
    private readonly game: OpenWorld,
    private readonly light: () => Omit<InstinctSnapshot, 'objects'>,
    private readonly sense: () => InstinctSnapshot,
    private readonly available: () => boolean,
    private readonly interrupt: () => Promise<void>,
    private readonly display: (label: string) => void,
  ) {
    this.scene = game.ctx.scenes.active;
    this.scope = this.scopeKey();
    this.off = game.ctx.events.on('player:hurt', (hit) => {
      if (this.stopped || !this.available()) return;
      if (hit.fall || !hit.from || hit.amount + hit.absorbed <= 0) return;
      this.hit = {
        event: hit,
        at: performance.now(),
        scope: this.scopeKey(),
        scene: this.game.ctx.scenes.active,
      };
      void this.tick();
    });
    this.timer = setInterval(() => {
      void this.tick();
    }, 100);
  }

  private scopeKey(): string {
    const s = this.light();
    return [
      s.scene,
      s.form,
      s.alive,
      s.observing,
      s.flying,
      s.water,
      this.game.ctx.player.currentLook?.character,
      localInk.get(this.game.ctx)?.model,
      this.available(),
    ].join('|');
  }
  private finish(reason: string): void {
    if (!this.active) return;
    this.game.ctx.input.clear();
    this.feedback.sample(this.light(), 'input_finished', reason);
    if (this.savedSlot !== undefined && this.game.belt.index === 0) this.game.belt.select(this.savedSlot);
    this.savedSlot = undefined;
    this.active = false;
    this.mode = '';
    this.revision++;
    this.display('');
  }
  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.off();
    this.hit = undefined;
    this.policy.clear();
    this.finish('AI 已停止，防御输入已释放');
  }
  forgetFeedback(): void {
    this.feedback.reset();
    this.mode = ''; // An ongoing reaction begins a fresh receipt in the new memory epoch.
  }
  private async tick(): Promise<void> {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      const scope = this.scopeKey();
      if (scope !== this.scope || this.scene !== this.game.ctx.scenes.active) {
        this.scope = scope;
        this.scene = this.game.ctx.scenes.active;
        this.revision++;
        this.policy.clear();
        await this.interrupt();
        this.game.ctx.input.clear();
        this.finish('角色或场景状态变化，防御已结束');
      }
      if (this.stopped || !this.available()) return;
      // Reconcile a just-changed form/model before accepting its first real hit.
      // A hit received in a different scene must not survive that transition.
      const hit = this.hit;
      this.hit = undefined;
      if (
        hit &&
        hit.scene === this.game.ctx.scenes.active &&
        hit.scope === this.scopeKey() &&
        this.policy.hurt({ ...this.light(), objects: [] }, hit.event, hit.at)
      )
        this.revision++;
      if (!this.policy.pending) {
        this.finish('威胁消失或防御时限结束；交回模型决策');
        return;
      }
      if (!this.active) {
        this.active = true; // Reserve ownership before awaiting the old input's cleanup.
        await this.interrupt();
        if (this.stopped) return;
        this.game.ctx.input.clear();
        if (this.scene !== this.game.ctx.scenes.active || this.scope !== this.scopeKey()) {
          this.policy.clear();
          this.finish('控制交接期间角色或场景发生变化');
          return;
        }
        if (!this.game.ctx.combat.infected && instinctAttack(this.game)) {
          this.savedSlot = this.game.belt.index;
          this.game.belt.select(0);
        }
      }
      const now = performance.now(),
        dt = (now - this.last) / 1000;
      this.last = now;
      const snapshot = this.sense();
      const action = this.policy.step(snapshot, now, dt);
      if (!action) {
        this.game.ctx.input.setHeld('use', false);
        this.game.ctx.input.setHeld('forward', false);
        if (!this.policy.pending) this.finish('威胁消失或防御时限结束；交回模型决策');
        return;
      }
      if (this.mode !== action.mode) {
        this.feedback.sample(snapshot, 'input_finished', '防御阶段切换，未推断击杀或目标成功');
        this.feedback.begin({ action: action.mode, source: 'instinct', intent: action.label }, snapshot);
        this.mode = action.mode;
      }
      const safe = !action.forward || instinctStepSafe(this.game);
      this.display(action.label + (safe ? '' : ' · 前方受阻，停止前进'));
      const input = this.game.ctx.input;
      input.turnDegrees(action.right, action.up);
      input.setHeld('forward', action.forward && safe);
      input.setHeld('use', action.use);
      const key = instinctAttack(this.game)?.key;
      if (key) input.setHeld(key, action.use); // Standard move, only after confirming target and range.
      this.feedback.sample(snapshot);
    } catch {
      // A scene may unload between sensing and applying input. Never leave held keys behind.
      this.policy.clear();
      this.finish('环境暂不可用，防御已停止');
    } finally {
      this.busy = false;
    }
  }
}
