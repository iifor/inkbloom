import * as THREE from 'three';
import { gateway } from './gateways';
import { makeInkMaterial } from '@/engine/render/ink-material';
import { loadingFrame } from '@/game/loading';
import { sceneKey, type GameContext, type System } from '@/game/types';
import type { SceneRef } from '@/world/state';
import type { Chamber } from './chamber';
import { isDeepWell, type RealmSite } from '@/world/wilderness/realm-sites';
import { saveRealmProgress } from '@/shell/hints';
import { GATE_REACH, RealmTrail } from './trail';

export const REALMS = [
  { name: '沉灯窟', tint: 'teal', line: '循水轮穿过石窟，在三座洞厅唤醒境灯。' },
  { name: '赤霞断庭', tint: 'orange', line: '登上层层石阶，穿过两座门阙，重启观星台。' },
  { name: '莲影深潭', tint: 'purple', line: '沿水榭环桥寻访初荷渡、镜心亭和望月岛。' },
] as const;

async function generateOffThread(variant: number, seed: number, signal: AbortSignal) {
  if (typeof Worker === 'undefined') return;
  let worker: Worker | undefined;
  let cancel: () => void = () => {};
  try {
    const thread = new Worker(new URL('./dungeon-worker.ts', import.meta.url), { type: 'module' });
    worker = thread;
    return await new Promise<import('./garden').GardenPacket>((resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      thread.onmessage = (e) => resolve(e.data);
      thread.onmessageerror = reject;
      thread.onerror = (e) => {
        e.preventDefault();
        reject(e.message);
      };
      thread.postMessage({ variant, seed });
    });
  } catch (error) {
    signal.throwIfAborted();
    console.warn('墨境后台生成失败，切换到分帧建模', error);
    return undefined;
  } finally {
    signal.removeEventListener('abort', cancel);
    worker?.terminate();
  }
}

type Visit = {
  variant: number;
  origin: THREE.Vector3;
  instance?: Chamber;
  ready: boolean;
};

/** The overworld actor stays at the threshold. A visit owns a different
 * scene, camera, collision world and input target. No save/protocol remap. */
export class Dungeons implements System {
  readonly id = 'dungeons';
  readonly trail: RealmTrail;
  private visit?: Visit;
  private readonly gates = new Map<number, ReturnType<typeof gateway>>();
  private readonly animated = new Set<(t: number) => void>();
  private readonly paint = makeInkMaterial({ shadeBias: 0.24 });
  private readonly off: () => void;
  private readonly panel = document.createElement('section');
  private readonly progress: HTMLProgressElement;
  private readonly status: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly objective: HTMLElement;
  private readonly title: HTMLElement;
  private readonly heading: HTMLElement;
  private readonly buds: NodeListOf<HTMLElement>;
  private readonly map: HTMLCanvasElement;
  private readonly counter: HTMLElement;
  private lastMap = '';
  private previousHidden = false;
  private disposed = false;

  constructor(
    private readonly ctx: GameContext,
    private readonly hud: HTMLElement,
  ) {
    this.panel.className = 'realm';
    this.panel.hidden = true;
    this.panel.innerHTML = `
      <div class="realm-load" role="status">
        <svg class="realm-hills" viewBox="0 0 1440 540" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <path id="ridge" d="M0 20 Q47 90 79 93 L106 175 130 181 182 283 199 288 Q220 349 262 358 L304 324 324 333 338 320 355 331 383 410 426 401 465 431 529 427 Q686 512 845 464 L915 429 955 441 999 416 1012 357 1041 328 1089 379 1114 372 1152 316 1189 305 1218 215 1261 167 1310 223 1348 158 1373 132 1402 60 1440 0 V540 H0Z"/>
          </defs>
          <path stroke="currentColor" stroke-width="2" opacity=".5"
            d="M159 38h2 M320 108h2 M462 72h2 M1080 28h2 M1220 102h2 M1348 55h2 M984 162h2 M421 180h2"/>
          <g fill="currentColor">
            <use href="#ridge" opacity=".06" transform="translate(1440 -60) scale(-1 1)"/>
            <use href="#ridge" opacity=".11"/>
            <use href="#ridge" opacity=".17" transform="translate(1440 114) scale(-1 .88)"/>
          </g>
          <path fill="#030917" opacity=".72" d="M0 209 L58 268 88 362 128 337 173 407 275 441 316 436 358 465 419 467 578 512 H885 L1024 468 1106 470 1198 415 1245 420 1275 377 1326 353 1374 242 1393 267 1440 220 V540 H0Z"/>
        </svg>
        <div class="realm-seal" aria-hidden="true"><i></i></div>
        <small>墨　境</small><h2></h2><p></p>
        <progress max="4" value="0" aria-label="加载副本"></progress>
        <span></span><em>F　取消进入</em>
      </div>
      <div class="realm-play">
        <div class="realm-goal">
          <div class="realm-name"><small>墨境</small><strong></strong></div>
          <div class="realm-track"><span></span><i></i><i></i><i></i><b></b></div>
        </div>
        <div class="realm-back"><kbd>F</kbd> 返回入口</div>
        <aside class="realm-map"><canvas width="216" height="244" aria-label="墨境路线图"></canvas><div></div></aside>
        <div class="realm-tip" aria-live="polite"></div>
        <footer><kbd>WASD</kbd> 移动　 <kbd>Shift</kbd> 奔跑　 <kbd>空格</kbd> 跳跃　 <kbd>E</kbd> 交互</footer>
      </div>`;
    this.progress = this.panel.querySelector('progress')!;
    this.status = this.panel.querySelector('.realm-load span')!;
    this.hint = this.panel.querySelector('.realm-tip')!;
    this.objective = this.panel.querySelector('.realm-track span')!;
    this.buds = this.panel.querySelectorAll('.realm-track i');
    this.heading = this.panel.querySelector('.realm-track b')!;
    this.map = this.panel.querySelector('.realm-map canvas')!;
    this.counter = this.panel.querySelector('.realm-map div')!;
    this.title = this.panel.querySelector('strong')!;
    hud.after(this.panel);
    this.trail = new RealmTrail(ctx, REALMS, hud);
    this.off = ctx.events.on('player:hurt', () => this.leave('入口处受到伤害，已退出墨境'));
  }
  get active() {
    return !!this.visit;
  }
  /** The realm is loaded and the player is inside (debug tooling). */
  get inside(): boolean {
    return !!this.visit?.ready;
  }
  /** True while the player has listened to a village well and is actively following the realm compass. */
  get tracking(): boolean {
    return !!this.trail.target;
  }
  /** Debug tooling: go through the nearest realm gate within reach, as pressing E there
   * would. False when there is none. */
  enterNearest(): boolean {
    const gate = this.nearest;
    if (!gate || this.active) return false;
    void this.enter(gate.variant, gate.seed);
    return true;
  }

  updateOverworld() {
    this.trail.update();
    if (this.active || this.disposed) return;
    this.nearest = undefined;
    for (const tick of this.animated) tick(this.ctx.state.clock);
    this.approach(this.nearest);
  }

  private approach(gate: Dungeons['nearest']) {
    const { player, combat } = this.ctx;
    if (!gate || player.flying || player.gliding || !combat.alive) {
      this.approached = '';
      this.pending?.controller.abort();
      return;
    }
    const key = gate.variant + '/' + gate.seed;
    if (key === this.approached || gate.distance > 36 ** 2) return;
    this.approached = key;
    void this.preload(gate.variant, gate.seed).catch((error) => {
      if (error?.name !== 'AbortError') console.warn('墨境预加载失败', error);
    });
  }

  mount(parent: THREE.Group, ref: SceneRef, seed: number, pos: THREE.Vector3, site?: RealmSite) {
    const well = ref.kind === 'city';
    const clue = well && !isDeepWell(seed);
    const variant = site?.variant ?? (seed >>> 0) % REALMS.length;
    const key = clue ? -1 : variant + (well ? 3 : 0);
    let template = this.gates.get(key);
    if (!template)
      this.gates.set(key, (template = gateway(well, clue ? -1 : variant, REALMS[variant]!.tint)));
    const gate = new THREE.Mesh(template.frame, this.paint);
    gate.name = clue ? 'realm-clue' : 'realm-gate';
    gate.position.copy(pos);
    if (well) gate.rotation.y = Math.PI / 4;
    parent.add(gate);
    const { seal, foam, y } = template;
    const dial = seal ? new THREE.Mesh(seal, this.paint) : undefined;
    const spray = foam ? new THREE.Mesh(foam, this.paint) : undefined;
    if (dial) {
      dial.position.y = y!;
      gate.add(dial);
    }
    if (spray) gate.add(spray);
    const tick = (clock: number) => {
      const distance = this.ctx.player.position.distanceToSquared(pos);
      if (!clue && distance < (this.nearest?.distance ?? 48 ** 2)) this.nearest = { variant, seed, distance };
      const nearby = distance < 85 * 85;
      if (spray) spray.visible = nearby;
      if (!nearby) return;
      const t = clock + (seed % 103) * 0.37;
      if (well) {
        gate.position.y = pos.y + 0.066 * Math.sin(t * 2.1);
        gate.rotation.y = Math.PI / 4 + 0.46 * Math.sin(t * 1.2);
      }
      if (dial) {
        dial.rotation.z = t * 0.32;
        dial.position.y = y! + 0.036 * Math.sin(t * 1.85);
      }
      if (spray) spray.position.y = -((t * 2.55) % 0.6);
    };
    this.animated.add(tick);
    const unregister = site ? this.trail.register(site, pos) : undefined;
    const name = REALMS[variant]!.name;
    const remove = this.ctx.interactions.add({
      scene: sceneKey(ref),
      pos,
      radius: well ? 3.25 : GATE_REACH,
      observationName: clue ? '墨境 · 井中线索' : '墨境 · ' + name,
      availableToObserver: true,
      label: () => (this.active ? null : clue ? this.trail.label(pos) : 'E · 进入墨境「' + name + '」'),
      alt:
        well && !clue
          ? {
              label: () => (this.active ? null : this.trail.label(pos, 'F')),
              activate: () => this.trail.ask(pos, 'F'),
            }
          : undefined,
      activate: () => {
        const { player, arena, combat } = this.ctx;
        if (this.active || this.disposed || !combat.alive || arena?.inside || arena?.leaving) return;
        if (clue) {
          this.trail.ask(pos);
          return;
        }
        if (
          !player.grounded ||
          player.flying ||
          player.gliding ||
          player.dashing ||
          player.resting ||
          player.gettingUp ||
          player.pilotBoat ||
          player.waterMode === 'swimming'
        ) {
          this.ctx.events.emit('toast', { text: '请站稳后进入墨境' });
          return;
        }
        void this.enter(variant, seed);
      },
    });
    return () => {
      remove();
      unregister?.();
      this.animated.delete(tick);
      gate.removeFromParent();
    };
  }

  // One ready room bounds GPU residency. A visit borrows it until leave().
  private cached?: { key: string; room: Chamber };
  private pending?: { key: string; controller: AbortController; promise: Promise<Chamber> };
  private nearest?: { variant: number; seed: number; distance: number };
  private approached = '';

  private preload(variant: number, seed: number): Promise<Chamber> {
    const key = variant + '/' + seed;
    if (this.pending?.key === key && !this.pending.controller.signal.aborted) return this.pending.promise;
    this.pending?.controller.abort();
    if (this.cached?.key === key) return Promise.resolve(this.cached.room);
    const controller = new AbortController();
    const promise = this.prepare(variant, seed, controller.signal)
      .then((room) => {
        if (controller.signal.aborted) {
          room.dispose();
          controller.signal.throwIfAborted();
        }
        this.cached?.room.dispose();
        this.cached = { key, room };
        return room;
      })
      .finally(() => {
        controller.abort();
        if (this.pending?.controller === controller) this.pending = undefined;
      });
    this.pending = { key, controller, promise };
    return promise;
  }

  private async prepare(variant: number, seed: number, signal: AbortSignal) {
    const report = (step: number, label: string) => {
      signal.throwIfAborted();
      if (!this.visit) return;
      this.progress.value = step;
      this.status.textContent = label;
    };
    const next = async () => {
      await loadingFrame();
      signal.throwIfAborted();
    };
    report(1, '正在铺设石径');
    const [{ Chamber }, packet] = await Promise.all([
      import('./chamber'),
      generateOffThread(variant, seed, signal),
    ]);
    signal.throwIfAborted();
    const room = new Chamber(variant, seed, packet?.noise);
    try {
      room.buildFloor();
      report(2, '正在布置' + REALMS[variant]!.name);
      let frame = performance.now();
      for (const _ of room.buildSections(packet)) {
        if (performance.now() - frame >= 4) {
          await next();
          frame = performance.now();
        }
      }
      report(3, '正在点亮境门');
      await next();
      // During approach leave a full frame between batches. On explicit entry
      // the overworld pauses, so spend up to 6 ms on uploads per frame.
      frame = performance.now();
      await room.prepare(this.ctx.renderer.renderer, async () => {
        signal.throwIfAborted();
        if (!this.visit || performance.now() - frame >= 6) {
          await next();
          frame = performance.now();
        }
      });
      return room;
    } catch (error) {
      room.dispose();
      throw error;
    }
  }

  private async enter(variant: number, seed: number) {
    this.trail.cancel();
    const { input, player } = this.ctx;
    const visit: Visit = {
      variant,
      origin: player.position.clone(),
      ready: false,
    };
    this.visit = visit;
    input.clear();
    this.previousHidden = this.hud.hidden;
    this.hud.hidden = true;
    const theme = REALMS[variant]!;
    this.panel.dataset.stage = 'loading';
    this.panel.dataset.theme = String(variant);
    this.panel.querySelector('h2')!.textContent = this.title.textContent = theme.name;
    this.panel.querySelector('p')!.textContent = theme.line;
    this.progress.value = 0;
    this.status.textContent = '正在打开境门';
    this.panel.hidden = false;
    try {
      const chamber = await this.preload(variant, seed);
      if (this.visit !== visit) return;
      visit.instance = chamber;
      chamber.reset();
      this.lastMap = '';
      this.progress.value = 4;
      input.clear();
      visit.ready = true;
      this.panel.dataset.stage = 'inside';
      this.describe(chamber);
    } catch (error) {
      if (this.visit !== visit) return;
      console.warn('墨境加载失败', error);
      this.leave('墨境载入失败，已返回入口。按 E 可重试');
    }
  }

  private describe(chamber: Chamber) {
    this.drawMap(chamber);
    const { goal, hint, heading, progress } = chamber;
    if (this.heading.textContent !== heading) this.heading.textContent = heading;
    if (this.objective.dataset.count !== String(progress)) {
      this.objective.dataset.count = String(progress);
      this.objective.setAttribute('aria-label', goal + '，已点亮' + progress + '盏');
      this.buds.forEach((el, i) => el.classList.toggle('lit', chamber.lamps[i]!.lit));
    }
    if (this.objective.textContent !== goal) this.objective.textContent = goal;
    if (this.hint.textContent !== hint) this.hint.textContent = hint;
  }

  private drawMap(room: Chamber) {
    const p = room.body.pos;
    const found = room.echoes.filter((e) => e.found).length;
    const key = [
      Math.round(p.x * 2),
      Math.round(p.z * 2),
      Math.round(room.facing * 30),
      found,
      room.progress,
      room.destination,
    ].join('/');
    if (key === this.lastMap) return;
    this.lastMap = key;
    const g = this.map.getContext('2d');
    if (!g) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.map.width, this.map.height);
    g.setTransform(2.15, 0, 0, 2.15, 108, 204);
    const path = new Path2D();
    for (const tile of room.plan.tiles) path.rect(tile.x - 3, tile.z - 3, 6, 6);
    g.fillStyle = '#c2d6ce60';
    g.fill(path);
    g.save();
    g.lineWidth = 1.15;
    g.lineJoin = 'round';
    g.strokeStyle = room.open ? '#91ffdc' : '#ffda87';
    g.setLineDash([2.3, 1.35]);
    g.beginPath();
    g.moveTo(p.x, p.z);
    room.traceRoute((x, z) => g.lineTo(x, z));
    g.stroke();
    g.restore();
    const dot = (x: number, z: number, r: number, c: string) => {
      g.beginPath();
      g.arc(x, z, r, 0, Math.PI * 2);
      g.fillStyle = c;
      g.fill();
    };
    for (const tile of room.plan.tiles) {
      if (tile.mark === 'E' || tile.mark === 'S') {
        g.fillStyle = tile.mark === 'E' && room.open ? '#a8ffec' : '#ffda86';
        g.fillRect(tile.x - 3, tile.z - 1.1, 6, 2.2);
      }
    }
    for (const e of room.echoes) {
      g.save();
      g.translate(e.at.x, e.at.z);
      g.rotate(Math.PI / 4);
      if (e.found) {
        g.strokeStyle = '#c9ade9';
        g.lineWidth = 0.78;
        g.strokeRect(-1.36, -1.36, 2.72, 2.72);
      } else {
        g.fillStyle = '#e6c6ff';
        g.fillRect(-1.65, -1.65, 3.3, 3.3);
      }
      g.restore();
    }
    room.lamps.forEach(({ at, lit }, i) => {
      if (room.destination === i) dot(at.x, at.z, 4.55, '#ffd48363');
      dot(at.x, at.z, 2.92, '#142736');
      dot(at.x, at.z, 2.25, lit ? '#68ffe4' : '#ffc363');
    });
    g.translate(p.x, p.z);
    g.rotate(-room.facing);
    g.beginPath();
    g.moveTo(0, -4.26);
    g.lineTo(3, 2.86);
    g.lineTo(0, 1.53);
    g.lineTo(-3, 2.86);
    g.closePath();
    g.strokeStyle = '#10202c';
    g.lineWidth = 1.28;
    g.stroke();
    g.fillStyle = 'white';
    g.fill();
    const label = '◆ 残忆  ' + found + ' / 3';
    if (this.counter.textContent !== label) this.counter.textContent = label;
  }
  update(dt: number) {
    const v = this.visit;
    if (!v) return;
    const { input, player, arena, net, combat } = this.ctx;
    if (!combat.alive || arena?.inside || net?.down || player.position.distanceToSquared(v.origin) > 1) {
      this.leave('已离开墨境');
      return;
    }
    if (input.suspended) return;
    if (input.pressed('secondary')) {
      this.leave('已返回入口');
      return;
    }
    if (!v.ready || !v.instance) return;
    const result = v.instance.step(input, dt);
    if (result === 'complete') this.leave('三灯齐明 · ' + REALMS[v.variant]!.name + ' 已通关', true);
    else if (result === 'return') this.leave('已返回入口');
    else this.describe(v.instance);
  }

  render() {
    if (this.visit?.ready) this.visit.instance?.render(this.ctx.renderer.renderer);
  }

  private leave(text?: string, complete = false) {
    const v = this.visit;
    if (!v) return;
    this.visit = undefined;
    if (!v.ready) this.pending?.controller.abort();
    this.panel.hidden = true;
    this.hud.hidden = this.previousHidden;
    this.ctx.input.clear();
    const found = v.instance?.echoes.filter((e) => e.found).length ?? 0;
    const worldKey = `${this.ctx.state.id}:${this.ctx.state.seed}`;
    if (complete || found > 0) {
      const record = saveRealmProgress(worldKey, v.variant, complete, found);
      let rewardText = '';
      if (complete && record.relics >= 3 && (v.variant === 0 || v.variant === 1 || v.variant === 2)) {
        if (this.ctx.apply({ kind: 'claimRealm', variant: v.variant }).ok) {
          rewardText = ' · 属性点 +2 / 墨 +30';
        }
      }
      if (complete) {
        const rewarded = this.ctx.state.growth.milestones.includes(`realm:${v.variant}:relics`);
        const baseSub =
          found === 3
            ? '三灯齐明 · 残忆集齐'
            : rewarded
              ? `三灯齐明 · 残忆 ${found} / 3`
              : `三灯齐明 · 残忆 ${found} / 3（集齐可领赏）`;
        this.ctx.events.emit('title', {
          text: REALMS[v.variant]!.name,
          sub: baseSub + rewardText,
        });
      }
    }
    if (text) this.ctx.events.emit('toast', { text, seconds: 4 });
  }

  dispose() {
    this.disposed = true;
    this.leave();
    this.pending?.controller.abort();
    this.cached?.room.dispose();
    this.cached = undefined;
    this.off();
    this.panel.remove();
    this.trail.dispose();
    this.animated.clear();
    for (const g of this.gates.values()) {
      g.frame.dispose();
      g.seal?.dispose();
      g.foam?.dispose();
    }
    this.gates.clear();
    this.paint.dispose();
  }
}
