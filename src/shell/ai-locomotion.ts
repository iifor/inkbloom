import { Vector3 } from 'three';
import type { GameContext } from '@/game/types';

export interface VisibleWaypoint {
  id: number;
  meters: number;
  rightDeg: number;
}

/** Measure time to usable input, excluding the streamed explanation. */
export class DecisionPacing {
  private samples: number[] = [];
  record(ms: number) {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.samples.push(ms);
    if (this.samples.length > 8) this.samples.shift();
  }
  get lead() {
    const values = [...this.samples].sort((a, b) => a - b);
    const recent = values[Math.floor(values.length * 0.75)] ?? 1800;
    return Math.max(350, Math.min(5200, recent + 120));
  }
  sampleAfter(ms: number) {
    return Math.min(ms, Math.max(160, ms - this.lead));
  }
}

/** Tracks only currently visible objects. Never substitutes a matching name or stale world coordinate. */
export function localStride(
  ctx: GameContext,
  targetId: number | undefined,
  sense: () => readonly VisibleWaypoint[],
  stopAt = 2.1,
  clock = () => performance.now(),
) {
  const { player, scenes, input } = ctx;
  const origin = player.position.clone();
  let checked = clock();
  let nextSense = 0;
  const ray = new Vector3();
  const waist = new Vector3();
  const above = new Vector3();
  const down = new Vector3(0, -1, 0);
  let bypassUntil = 0;
  let recover = 0;
  function clear(yaw: number, distance: number) {
    ray.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    waist.copy(player.position).y += 0.65;
    const physics = scenes.active.physics;
    if (physics.raycast(waist, ray, distance)) return false;
    above.copy(waist).addScaledVector(ray, distance).y += 0.45;
    const floor = physics.raycast(above, down, 2.2);
    return !!floor && floor.normal.y >= 0.6 && floor.point.y <= player.position.y + 0.55;
  }
  return (): string | undefined => {
    const now = clock();
    if (now - checked >= 850) {
      if (origin.distanceTo(player.position) < 0.25) return '移动受阻，重新观察';
      checked = now;
      origin.copy(player.position);
    }
    if (player.flying || player.gliding || player.waterMode === 'swimming' || !player.grounded) {
      return targetId ? '离开地面，重新确认目标' : undefined;
    }
    const reach = Math.min(2.5, Math.max(1.4, player.speed * 0.24));
    if (!clear(player.yaw, reach)) {
      // Only take a short side step around a wall with solid ground underneath.
      // At a drop, on a steep slope or in a corner, hand back control.
      ray.set(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
      if (now < bypassUntil || !scenes.active.physics.raycast(waist, ray, reach)) return '前方无安全落脚点';
      for (const angle of [35, -35]) {
        if (!clear(player.yaw - (angle * Math.PI) / 180, reach + 0.45)) continue;
        input.turnDegrees(angle, 0);
        bypassUntil = now + 400;
        recover = -angle;
        return;
      }
      return '前方受阻，停止并重新观察';
    }
    if (targetId && now >= nextSense) {
      nextSense = now + 160;
      const target = sense().find((item) => item.id === targetId);
      if (!target) return '目标离开视野，重新观察';
      if (target.meters <= stopAt) return '已靠近目标，重新观察';
      if (now >= bypassUntil) {
        const turn = Math.max(-16, Math.min(16, target.rightDeg));
        if (Math.abs(turn) > 1 && clear(player.yaw - (turn * Math.PI) / 180, reach))
          input.turnDegrees(turn, 0);
      }
    } else if (!targetId && recover && now >= bypassUntil) {
      if (clear(player.yaw - (recover * Math.PI) / 180, reach)) input.turnDegrees(recover, 0);
      recover = 0;
    }
  };
}
