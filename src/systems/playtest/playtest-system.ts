// Keep a per-world playtest report of village control, combat and ink changes.
// It stays in local storage unless exported by the player from the pause menu.
import type { GameContext, System } from '@/game/types';
import {
  type CityLog,
  addEvent,
  addFlow,
  addSample,
  noteClaim,
  PLAYTEST_VERSION,
  parseLog,
  report,
  type PlaytestLog,
} from '@/world/playtest';
import { levelOf } from '@/world/progression';
import type { KeyValue } from '@/world/store';
import { WEAPONS } from '@/content/weapons';

const SAMPLE_EVERY = 60;
const PERSIST_EVERY_MS = 30_000;

export class PlaytestSystem implements System {
  readonly id = 'playtest';
  readonly log: PlaytestLog;
  private readonly key: string;
  private readonly release: (() => void)[] = [];
  private lastInk: number;
  private lastClock: number;
  private sampleT = 0;
  private persistedAt = performance.now();
  private readonly onHide = (): void => this.persist();

  constructor(
    private readonly ctx: GameContext,
    private readonly kv: KeyValue | null,
  ) {
    const state = ctx.state;
    this.key = `inkbloom:playtest:v${PLAYTEST_VERSION}:${state.id}`;
    let stored: string | null = null;
    try {
      stored = kv?.getItem(this.key) ?? null;
    } catch {
      stored = null;
    }
    this.log = parseLog(stored, state.id, new Date());
    this.log.sessions++;
    this.lastClock = state.clock;
    this.lastInk = state.inventory.ink;
    addEvent(this.log, { t: state.clock, kind: 'session', text: `第 ${this.log.sessions} 次打开` });

    const on = ctx.events.on.bind(ctx.events);
    const c = this.log.combat;
    this.release.push(
      on('patch:applied', ({ patch, remote }) => {
        // Control changes are visible to both factions, including nearby players online.
        if (patch.kind === 'restoreAltar' || patch.kind === 'captureVillage') {
          const { ref, name } = ctx.scenes.active;
          if (ref.kind === 'city' && ref.id === patch.city) {
            const reclaimed = patch.kind === 'restoreAltar';
            noteClaim(this.city(ref.id, name), reclaimed ? 'villager' : 'ink', state.clock);
            addEvent(this.log, {
              t: state.clock,
              kind: 'city',
              text: reclaimed ? `明澜夺回${name}的祭坛` : `玄墨占领${name}`,
            });
          }
        }
        const ink = state.inventory.ink;
        if (!remote) addFlow(this.log, patch.kind, ink - this.lastInk);
        this.lastInk = ink;
      }),
      on('patch:rejected', ({ reason }) => {
        // numbers vary ("需要 3，剩 1"); the reason is the same wall
        const r = reason.replace(/\d+/g, 'N');
        this.log.rejections[r] = (this.log.rejections[r] ?? 0) + 1;
      }),
      on('weapon:fired', () => c.shots++),
      on('shot:hit', () => c.hits++),
      on('monster:hit', ({ amount }) => (c.dealt += amount)),
      on('monster:died', ({ amount }) => {
        c.dealt += amount;
        c.kills++;
      }),
      on('player:hurt', ({ amount, absorbed }) => {
        c.taken += amount;
        c.absorbed += absorbed;
      }),
      on('player:died', ({ lostInk }) => {
        c.deaths++;
        addEvent(this.log, {
          t: state.clock,
          kind: 'death',
          text: `${this.where()}：倒下，掉了 ${lostInk} 墨`,
        });
      }),
      on('growth:level', ({ level }) =>
        addEvent(this.log, { t: state.clock, kind: 'level', text: `升到 ${level} 级` }),
      ),
      on('weapon:unlocked', ({ key }) =>
        addEvent(this.log, {
          t: state.clock,
          kind: 'unlock',
          text: `解锁武器 ${WEAPONS.find((w) => w.key === key)?.name ?? key}`,
        }),
      ),
      on('scene:entered', ({ ref, name }) => {
        if (ref.kind !== 'city') return;
        this.city(ref.id, name);
        addEvent(this.log, { t: state.clock, kind: 'city', text: `进入${name}` });
      }),
    );
    window.addEventListener('pagehide', this.onHide);
  }

  private city(id: string, name: string): CityLog {
    return (this.log.cities[id] ??= { name, firstEntered: this.ctx.state.clock, seconds: 0, firstClaim: {} });
  }

  private where(): string {
    const scene = this.ctx.scenes.active;
    return scene.ref.kind === 'city' ? scene.name : '野外';
  }

  update(): void {
    const { state, scenes } = this.ctx;
    const d = state.clock - this.lastClock;
    this.lastClock = state.clock;
    // a paused or reloaded clock does not count as play
    if (d <= 0 || d > 5) return;
    const ref = scenes.active.ref;
    if (ref.kind === 'city') this.city(ref.id, scenes.active.name).seconds += d;
    else this.log.wildSeconds += d;

    this.sampleT -= d;
    if (this.sampleT <= 0) {
      this.sampleT = SAMPLE_EVERY;
      addSample(this.log, {
        t: Math.round(state.clock),
        level: levelOf(state.growth.xp),
        ink: state.inventory.ink,
        scene: this.where(),
      });
    }
    if (performance.now() - this.persistedAt > PERSIST_EVERY_MS) this.persist();
  }

  /** The report as Markdown. */
  report(): string {
    return report(this.log, this.ctx.state.clock);
  }

  persist(): void {
    this.persistedAt = performance.now();
    try {
      this.kv?.setItem(this.key, JSON.stringify(this.log));
    } catch {
      // storage full or blocked: the log lives on in memory and can still be exported
    }
  }

  dispose(): void {
    this.persist();
    window.removeEventListener('pagehide', this.onHide);
    for (const r of this.release) r();
  }
}
