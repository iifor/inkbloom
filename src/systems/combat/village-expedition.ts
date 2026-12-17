import type { NpcBattles, NpcEnemy, NpcFighter } from './npc-combat';
import type { AlarmVillage, Movement } from './village-alarm';
import type { Waypoint } from '@/world/nav/path';
import { findPath } from '@/world/nav/path';
import { COUNTERATTACK, type Counterattack } from '@/world/counterattack';
import { CounterattackTrial } from './counterattack-trial';

export interface ExpeditionOrder extends Movement {
  village: AlarmVillage;
  goal: Waypoint;
}

const distance = (a: Waypoint, b: Waypoint) => Math.hypot(a.x - b.x, a.z - b.z);

/** One party per settlement. It scouts a patch of countryside, then uses normal NPC perception and combat. */
export class VillageExpedition {
  private members: NpcFighter[] = [];
  private phase: 'assemble' | 'outbound' | 'return' = 'assemble';
  private deadline = 0;
  private next = 0;
  private rally: Waypoint = { x: 0, z: 0 };
  private quarry?: NpcEnemy;
  private readonly trial?: CounterattackTrial;
  private startedAt = 0;
  private used = false;
  private pending?: Counterattack;

  constructor(private readonly village: AlarmVillage, private readonly battles: NpcBattles) {
    if (battles.ctx) this.trial = new CounterattackTrial(battles.ctx, village.id);
  }

  /** `size`: the party the village can spare (`partySize` of its living residents). `recruit`
   * gives at most `count`, nearest the quarry first, always leaving two at home. */
  update(now: number, daytime: boolean, centre: Waypoint, size: number,
    recruit: (at: Waypoint, count: number) => { party: NpcFighter[]; rally: Waypoint } | undefined): void {
    this.members = this.members.filter(p => {
      if (p.alive && !p.alarmRole) return true;
      p.expedition = undefined;
      return false;
    });
    if (!this.members.length) {
      if (this.used) {
        // The village may go out again once its trial is over and its cooldown has passed.
        this.trial?.finish();
        if (!this.trial?.record?.finished) return;
        this.used = false;
      }
      this.pending ??= this.trial?.take('expedition');
      const started = this.pending;
      if (started && (started.finished || now - started.at >= 30)) {
        this.used = true;
        this.trial?.finish();
        return;
      }
      if (this.trial && !started && (!this.trial.ready || !this.battles.ctx?.state.infectedAt)) return;
      if (!daytime || now < this.next || this.battles.alarms.active(this.village)) return;
      this.next = now + 12;
      let nearest = Infinity;
      this.quarry = undefined;
      for (const enemy of this.battles.enemies) {
        if (enemy.localPlayer || enemy.thrown || enemy.physics !== this.village.physics || !enemy.alive() ||
            this.village.contains?.(enemy.position)) continue;
        const d = distance(centre, enemy.position);
        if ((this.village.outsideDistance?.(enemy.position) ?? d) > 100 || d >= nearest) continue;
        nearest = d;
        this.quarry = enemy;
      }
      if (!this.quarry) return;
      // A big village sends more; short-handed, it still goes if it can find the old three.
      const recruits = recruit(this.quarry.position, size);
      if (!recruits || recruits.party.length < Math.min(size, COUNTERATTACK.size)) return;
      if (!findPath(this.village.area().grid, recruits.party[0]!.position, this.quarry.position, 600)) return;
      if (this.trial && !started) {
        this.trial.request('expedition');
        this.next = now;
        return;
      }
      this.members = recruits.party.slice(0, size);
      this.pending = undefined;
      this.used = true;
      this.startedAt = now;
      this.next = now + COUNTERATTACK.cooldown;
      this.rally = recruits.rally;
      this.order('assemble', this.members[0]!.position, now + 75);
      return;
    }
    const here = (p: NpcFighter) => distance(p.position, p.expedition!.goal) <= 5;
    if (this.phase === 'return') {
      if (now >= this.deadline || this.members.every(p => distance(p.position, this.rally) <= 6)) this.dispose();
      return;
    }
    if (now - this.startedAt >= COUNTERATTACK.lifetime || this.trial?.record?.finished) { this.dispose(); return; }
    if (!daytime || !this.quarry?.alive() || this.members.length < 2 || this.battles.alarms.active(this.village)) {
      this.order('return', this.rally, now + 110);
    } else if (this.phase === 'assemble' && (this.members.every(here) || now >= this.deadline)) {
      this.members = this.members.filter(p => {
        if (here(p)) return true;
        p.expedition = undefined;
        return false;
      });
      if (this.members.length >= 2) this.order('outbound', this.quarry.position, now + 110);
      else this.dispose();
    } else if (this.phase === 'outbound' && (now >= this.deadline ||
        (this.members.every(here) && !this.members.some(p => p.target)))) {
      this.order('return', this.rally, now + 110);
    }
  }

  private order(phase: typeof this.phase, point: Waypoint, deadline: number): void {
    this.phase = phase;
    this.deadline = deadline;
    this.members.forEach((p, i) => {
      const angle = i * 2 * Math.PI / this.members.length;
      p.expedition = { village: this.village, repath: 0, blocked: 0,
        goal: { x: point.x + 1.8 * Math.cos(angle), z: point.z + 1.8 * Math.sin(angle) } };
    });
  }

  dispose(): void {
    if (this.used) this.trial?.finish();
    for (const p of this.members) p.expedition = undefined;
    this.members = [];
    this.quarry = undefined;
  }
}
