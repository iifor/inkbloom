import type { NpcBattles, NpcEnemy, NpcFighter } from './npc-combat';
import type { AlarmVillage, Movement } from './village-alarm';
import type { Waypoint } from '@/world/nav/path';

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

  constructor(private readonly village: AlarmVillage, private readonly battles: NpcBattles) {}

  update(now: number, daytime: boolean, centre: Waypoint,
    recruit: (at: Waypoint, count: number) => { party: NpcFighter[]; rally: Waypoint } | undefined): void {
    this.members = this.members.filter(p => {
      if (p.alive && !p.alarmRole) return true;
      p.expedition = undefined;
      return false;
    });
    if (!this.members.length) {
      if (!daytime || now < this.next || this.battles.alarms.active(this.village)) return;
      this.next = now + 12;
      let nearest = Infinity;
      this.quarry = undefined;
      for (const enemy of this.battles.enemies) {
        if (enemy.localPlayer || enemy.physics !== this.village.physics || !enemy.alive() ||
            this.village.contains?.(enemy.position)) continue;
        const d = distance(centre, enemy.position);
        if ((this.village.outsideDistance?.(enemy.position) ?? d) > 100 || d >= nearest) continue;
        nearest = d;
        this.quarry = enemy;
      }
      if (!this.quarry) return;
      const recruits = recruit(this.quarry.position, 5 + Math.floor(Math.random() * 6));
      if (!recruits || recruits.party.length < 5) return;
      this.members = recruits.party;
      this.next = now + 180;
      this.rally = recruits.rally;
      this.order('assemble', this.members[0]!.position, now + 75);
      return;
    }
    const here = (p: NpcFighter) => distance(p.position, p.expedition!.goal) <= 5;
    if (this.phase === 'return') {
      if (now >= this.deadline || this.members.every(p => distance(p.position, this.rally) <= 6)) this.dispose();
      return;
    }
    if (!daytime || !this.quarry?.alive() || this.members.length < 5 || this.battles.alarms.active(this.village)) {
      this.order('return', this.rally, now + 110);
    } else if (this.phase === 'assemble' && (this.members.every(here) || now >= this.deadline)) {
      this.members = this.members.filter(p => {
        if (here(p)) return true;
        p.expedition = undefined;
        return false;
      });
      if (this.members.length >= 5) this.order('outbound', this.quarry.position, now + 110);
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
    for (const p of this.members) p.expedition = undefined;
    this.members = [];
    this.quarry = undefined;
  }
}
