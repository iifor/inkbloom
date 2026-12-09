import { Vector3 } from 'three';
import type { NpcBattles, NpcEnemy, NpcFighter } from './npc-combat';

export function npcTargetPoint(target: NpcEnemy, point: Vector3): Vector3 {
  point.copy(target.position);
  point.y += (target.height ?? 1.4) * 0.55;
  return point;
}

export interface NpcProjectile {
  readonly owner: NpcFighter;
  readonly kind: 'arrow' | 'magic';
  readonly position: Vector3;
  readonly direction: Vector3;
  readonly damage: number;
  readonly speed: number;
  remaining: number;
}

/** Real travelling shots. Wall/terrain interception is tested before applying any damage. */
export class NpcProjectiles {
  readonly shots = new Set<NpcProjectile>();
  private readonly offset = new Vector3();
  private readonly next = new Vector3();
  constructor(private readonly battles: NpcBattles) {}

  fire(owner: NpcFighter, target: NpcEnemy): void {
    const job = owner.job;
    if (!job.projectile || this.shots.size >= 128) return;
    const position = owner.position.clone().add(new Vector3(0, 1.2, 0));
    const aim = npcTargetPoint(target, new Vector3());
    this.shots.add({
      owner,
      kind: job.projectile,
      position,
      direction: aim.sub(position).normalize(),
      damage: owner.attackDamage,
      speed: job.projectileSpeed!,
      remaining: job.reach,
    });
    this.battles.strikeCue(owner, target, 'release');
    this.battles.ctx?.events.emit('npc:skill', { at: position.clone(), kind: job.projectile });
  }

  update(dt: number): void {
    for (const shot of this.shots) {
      const { owner, position, direction } = shot;
      if (!owner.alive || !this.battles.people.has(owner)) {
        this.shots.delete(shot);
        continue;
      }
      const travel = Math.min(shot.remaining, shot.speed * dt);
      let distance = travel;
      let hit: NpcEnemy | undefined;
      const wall = owner.physics.raycast(position, direction, travel);
      if (wall) distance = Math.min(distance, position.distanceTo(wall.point));
      // The shared terrain is not necessarily represented by a raycast box.
      let terrain = false;
      const samples = Math.max(1, Math.ceil(distance / 0.3));
      for (let i = 1; i <= samples; i++) {
        const t = (distance * i) / samples;
        this.next.copy(position).addScaledVector(direction, t);
        if (this.next.y <= (owner.physics.ground?.(this.next.x, this.next.z) ?? -Infinity)) {
          distance = t;
          terrain = true;
          break;
        }
      }
      for (const enemy of this.battles.enemies) {
        if (!enemy.alive() || enemy.physics !== owner.physics) continue;
        npcTargetPoint(enemy, this.offset).sub(position);
        const along = this.offset.dot(direction);
        const radius = Math.max(0.3, enemy.radius);
        const side = this.offset.lengthSq() - along * along;
        if (side > radius * radius) continue;
        const entry = Math.max(0, along - Math.sqrt(radius * radius - side));
        if (along + radius < 0 || entry >= distance) continue;
        distance = entry;
        hit = enemy;
      }
      position.addScaledVector(direction, distance);
      shot.remaining -= distance;
      if (hit)
        this.battles.strike(
          owner,
          hit,
          shot.damage,
          position,
          shot.kind === 'magic' ? owner.job.splash : undefined,
        );
      if (hit || wall || terrain || shot.remaining < 0.001) {
        if (!hit && (wall || terrain)) this.battles.ctx?.events.emit('npc:skill', { at: position.clone(), kind: 'impact' });
        this.shots.delete(shot);
      }
    }
  }
  remove(owner: NpcFighter): void {
    for (const shot of this.shots) if (shot.owner === owner) this.shots.delete(shot);
  }
}
