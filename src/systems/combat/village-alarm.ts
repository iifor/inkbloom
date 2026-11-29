import { Vector3 } from 'three';
import { TUNING } from '@/content/tuning';
import type { GameContext } from '@/game/types';
import type { Box, PhysicsWorld, Vec3Like } from '@/engine/physics/world';
import type { Neighbourhood } from '@/world/city/resident-routine';
import { findPath, type Waypoint } from '@/world/nav/path';
import { footHeight, walkNpc } from '@/systems/figures/npc-walking';
import type { NpcBattles, NpcEnemy, NpcFighter } from './npc-combat';

export interface AlarmVillage {
  readonly id: string;
  readonly physics: PhysicsWorld;
  readonly altar: Waypoint | null;
  area(): Neighbourhood;
  /** Includes residents without a currently allocated model. */
  gather(at: Waypoint, radius: number): NpcFighter[];
}

interface Incident {
  village: AlarmVillage;
  centre: Vector3;
  threats: Set<NpcEnemy>;
  started: number;
  relayed: boolean;
}

interface Response {
  incident: Incident;
  role: 'report' | 'help';
  goal?: Waypoint;
  path?: Waypoint[];
  repath: number;
  blocked: number;
}

/** Local NPC simulation, like ordinary NPC fights. Hearing is independent of audio mute. */
export class VillageAlarms {
  private readonly villages = new Map<NpcFighter, AlarmVillage>();
  private readonly incidents = new Map<AlarmVillage, Incident>();
  private readonly orders = new Map<NpcFighter, Response>();
  private readonly quietUntil = new Map<AlarmVillage, number>();
  private checkedAt = -Infinity;

  constructor(
    private readonly battles: NpcBattles,
    private readonly ctx?: GameContext,
  ) {}

  enrol(person: NpcFighter, village: AlarmVillage): void {
    this.villages.set(person, village);
  }

  remove(person: NpcFighter): void {
    this.villages.delete(person);
    this.orders.delete(person);
  }

  unregister(village: AlarmVillage): void {
    this.end(village);
    this.quietUntil.delete(village);
    for (const [person, home] of this.villages) if (home === village) this.remove(person);
  }

  role(person: NpcFighter): 'report' | 'help' | undefined {
    return this.orders.get(person)?.role;
  }

  attacked(person: NpcFighter, enemy?: NpcEnemy): void {
    const village = this.villages.get(person);
    if (
      !this.ctx ||
      !village ||
      !enemy?.alive() ||
      enemy.physics !== person.physics ||
      this.ctx.arena?.inside
    )
      return;
    const now = this.ctx.state.clock;
    let incident = this.incidents.get(village);
    if (incident) {
      incident.threats.add(enemy);
      return;
    }
    incident = {
      village,
      centre: person.position.clone(),
      threats: new Set([enemy]),
      started: now,
      relayed: false,
    };
    this.incidents.set(village, incident);
    if (now >= (this.quietUntil.get(village) ?? 0)) this.shout(person, false);
    const heard = village
      .gather(person.position, TUNING.villageAlarm.shoutRadius)
      .filter((p) => p.alive && p.physics === person.physics);
    if (!heard.includes(person)) heard.push(person);
    for (const p of heard) this.assign(p, incident, 'help');
    if (!village.altar) return;
    const candidates = heard.filter((p) => p !== person && !p.target);
    // Keep a defender at the scene when there are enough listeners for both jobs.
    const [lo, hi] = TUNING.villageAlarm.runners;
    const count = Math.min(
      lo + Math.floor(Math.random() * (hi - lo + 1)),
      Math.max(1, candidates.length - 1),
    );
    for (let i = 0; i < count && candidates.length; i++) {
      const p = candidates.splice(Math.floor(Math.random() * candidates.length), 1)[0]!;
      this.assign(p, incident, 'report');
    }
  }

  private assign(person: NpcFighter, incident: Incident, role: Response['role']): void {
    if (!person.alive) return;
    const order: Response = { incident, role, repath: 0, blocked: 0 };
    if (role === 'report') {
      const altar = incident.village.altar!;
      const angle = Math.atan2(person.position.z - altar.z, person.position.x - altar.x);
      // Report beside the platform; its solid plinth is not a walkable destination.
      order.goal = { x: altar.x + Math.cos(angle) * 3.8, z: altar.z + Math.sin(angle) * 3.8 };
      person.target = undefined;
      person.swing = -1;
    }
    this.orders.set(person, order);
  }

  private shout(person: NpcFighter, altar: boolean): void {
    this.ctx?.events.emit('npc:alarm', {
      at: { x: person.position.x, y: person.position.y + 1.4, z: person.position.z },
      voice: person.voiceSeed,
      radius: altar ? TUNING.villageAlarm.altarRadius : TUNING.villageAlarm.shoutRadius,
      stage: altar ? 'altar' : 'attack',
    });
  }

  update(): void {
    const now = this.ctx?.state.clock ?? 0;
    if (now === this.checkedAt) return;
    this.checkedAt = now;
    for (const [village, incident] of this.incidents) {
      for (const enemy of this.battles.enemies)
        if (
          enemy.physics === village.physics &&
          enemy.alive() &&
          Math.hypot(enemy.position.x - incident.centre.x, enemy.position.z - incident.centre.z) <=
            TUNING.villageAlarm.defenceRadius
        )
          incident.threats.add(enemy);
      for (const enemy of incident.threats)
        if (
          !enemy.alive() ||
          Math.hypot(enemy.position.x - incident.centre.x, enemy.position.z - incident.centre.z) >
            TUNING.villageAlarm.defenceRadius
        )
          incident.threats.delete(enemy);
      if (!incident.threats.size || now - incident.started > TUNING.villageAlarm.maxSeconds) {
        this.end(village);
        this.quietUntil.set(village, now + TUNING.villageAlarm.cooldownSeconds);
      }
    }
    for (const [person] of this.orders) if (!person.alive) this.orders.delete(person);
  }

  enemy(person: NpcFighter): NpcEnemy | undefined {
    const order = this.orders.get(person);
    if (!order || order.role !== 'help') return;
    return [...order.incident.threats]
      .filter((e) => e.alive())
      .sort(
        (a, b) =>
          a.position.distanceToSquared(person.position) - b.position.distanceToSquared(person.position),
      )[0];
  }

  report(
    person: NpcFighter,
    dt: number,
    ground: (x: number, z: number) => number,
    visitors: readonly Vec3Like[],
  ): void {
    const order = this.orders.get(person);
    if (!order || order.role !== 'report' || !order.goal) return;
    const { incident, goal } = order;
    if (Math.hypot(person.position.x - goal.x, person.position.z - goal.z) <= 1.4) {
      if (!incident.relayed) {
        incident.relayed = true;
        this.shout(person, true);
        for (const p of incident.village.gather(incident.village.altar!, TUNING.villageAlarm.altarRadius))
          if (p.alive && this.role(p) !== 'report') this.assign(p, incident, 'help');
      }
      this.assign(person, incident, 'help');
      return;
    }
    this.move(person, goal, dt, ground, visitors, TUNING.villageAlarm.runSpeed);
  }

  move(
    person: NpcFighter,
    goal: Waypoint,
    dt: number,
    ground: (x: number, z: number) => number,
    visitors: readonly Vec3Like[],
    speed: number = TUNING.villageAlarm.helpSpeed,
  ): void {
    const order = this.orders.get(person);
    if (!order) return;
    order.repath -= dt;
    if (order.blocked > 1.5 && order.path?.length) {
      const detour = this.detour(person, order.path[0]!, ground);
      if (detour?.length) {
        order.path = [...detour, ...order.path.slice(1)];
        order.repath = 8;
        order.blocked = 0;
      }
    }
    if (!order.path || order.repath <= 0 || order.blocked > 1.5) {
      const grid = order.incident.village.area().grid;
      let path = findPath(grid, person.position, goal, 6000);
      const distance = Math.hypot(goal.x - person.position.x, goal.z - person.position.z);
      // Long village crossings can exhaust A*. Make bounded progress, then plan again.
      if (!path && distance > 40)
        path = findPath(
          grid,
          person.position,
          {
            x: person.position.x + ((goal.x - person.position.x) * 40) / distance,
            z: person.position.z + ((goal.z - person.position.z) * 40) / distance,
          },
          2500,
        );
      order.path = path ?? [];
      order.repath = 2;
      order.blocked = 0;
    }
    while (
      order.path.length &&
      Math.hypot(person.position.x - order.path[0]!.x, person.position.z - order.path[0]!.z) < 0.7
    )
      order.path.shift();
    const waypoint = order.path[0];
    if (!waypoint) return;
    const x = person.position.x,
      z = person.position.z;
    person.approachHeading = walkNpc(person, waypoint, ground, visitors, dt, speed);
    if (Math.hypot(person.position.x - x, person.position.z - z) < dt * 0.2) order.blocked += dt;
    else order.blocked = 0;
  }

  /** The village grid omits small props and can cut across a garden entrance. */
  private detour(
    person: NpcFighter,
    goal: Waypoint,
    ground: (x: number, z: number) => number,
  ): Waypoint[] | null {
    const cell = 0.5,
      radius = 20,
      origin = person.position;
    // Keep the actual starting point at a cell centre: otherwise the first edge can
    // begin on the far side of a thin fence even though the NPC is still behind it.
    const ox = origin.x - radius - cell / 2,
      oz = origin.z - radius - cell / 2;
    const n = Math.ceil((radius * 2) / cell);
    const cells = new Map<number, { y: number; open: boolean }>();
    const min = new Vector3(),
      max = new Vector3(),
      boxes: Box[] = [];
    const sample = (ix: number, iz: number) => {
      const key = iz * n + ix;
      let result = cells.get(key);
      if (!result) {
        const x = ox + (ix + 0.5) * cell,
          z = oz + (iz + 0.5) * cell;
        const y = footHeight(person.physics, x, ground(x, z), z);
        min.set(x - 0.35, y + 0.06, z - 0.35);
        max.set(x + 0.35, y + 1.6, z + 0.35);
        result = {
          y,
          open: person.physics.query(min, max, boxes).every((b) => b.data.tag === 'walk-surface'),
        };
        cells.set(key, result);
      }
      return result;
    };
    const distance = Math.hypot(goal.x - origin.x, goal.z - origin.z);
    const target =
      distance <= 18
        ? goal
        : {
            x: origin.x + ((goal.x - origin.x) * 18) / distance,
            z: origin.z + ((goal.z - origin.z) * 18) / distance,
          };
    const path = findPath(
      {
        cell,
        ox,
        oz,
        walkable: (ix, iz) => ix >= 0 && iz >= 0 && ix < n && iz < n && sample(ix, iz).open,
        passable: (ax, az, bx, bz) => Math.abs(sample(ax, az).y - sample(bx, bz).y) <= 0.55,
      },
      origin,
      target,
      6000,
    );
    // Continue toward the original waypoint after clearing the immediate obstruction.
    if (path?.length && distance > 18) path.push(goal);
    return path;
  }

  private end(village: AlarmVillage): void {
    this.incidents.delete(village);
    for (const [person, order] of this.orders)
      if (order.incident.village === village) {
        person.target = undefined;
        person.swing = -1;
        this.orders.delete(person);
      }
  }
}
