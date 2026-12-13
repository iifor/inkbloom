import type { Rig } from './player-rig';
import { Mesh, Vector3, type Object3D } from 'three';
import { TUNING } from '@/content/tuning';
import type { GameContext } from '@/game/types';
import { WATER_LEVEL } from '@/world/wilderness/water-level';

const HIP_DEPTH = 0.22;

/** Set the hips just below the surface while the swimmer's head clears it. */
export function swimPoseY(feetY: number, swimming: boolean): number {
  return swimming ? feetY + TUNING.player.swimBodyDepth - HIP_DEPTH : feetY;
}

export function strokeEmitter(ctx: GameContext) {
  return (x: number, z: number) => ctx.events.emit('player:stroke', {
    hands: [{ x, y: WATER_LEVEL, z }],
    power: Math.min(1, ctx.player.speed / TUNING.player.swimSpeed),
  });
}

/** Bound once per swimmer. The head pivot sits at the neck on both player rigs. */
export class SwimRig {
  private readonly gear: Mesh[] = [];
  private readonly hands: Object3D[] = [];
  private readonly at = new Vector3();
  private head?: Object3D;
  private raised = 0;
  private lastTime?: number;
  private drive = 0;
  private readonly hidden: Mesh[] = [];

  constructor(model: Object3D) {
    model.traverse(part => {
      if (part instanceof Mesh && /^(?:1H_|2H_|Badge_Shield)|_(Staff|Bow|Dagger|Sword)$/i.test(part.name))
        this.gear.push(part);
      if (/^head$/i.test(part.name) && !(part instanceof Mesh)) this.head = part;
      if (/^(hand|fist)[._]?[lr]$/i.test(part.name)) this.hands.push(part);
    });
  }

  stow(swimming: boolean): void {
    if (swimming) {
      for (const mesh of this.gear) if (mesh.visible) {
        this.hidden.push(mesh);
        mesh.visible = false;
      }
    } else {
      for (const mesh of this.hidden) mesh.visible = true;
      this.hidden.length = this.raised = 0;
      this.lastTime = undefined;
    }
  }

  align(root: Object3D, hipY: number, time: number, moving: boolean, stroke?: ReturnType<typeof strokeEmitter>): void {
    if (!this.head) return;
    const surface = hipY + HIP_DEPTH;
    const dt = this.lastTime === undefined ? Infinity : Math.max(0, time - this.lastTime);
    this.lastTime = time;
    this.drive += (Number(moving) - this.drive) * -Math.expm1(-14 * dt);
    const idle = 0.055 + 0.027 * Math.sin(time * 3.5);
    const crawl = 0.015 + 0.016 * Math.sin(time * 10);
    root.position.y += surface + idle + (crawl - idle) * this.drive - this.head.getWorldPosition(this.at).y;
    if (!moving || !stroke) { this.raised = 0; return; }
    for (let i = 0; i < this.hands.length; i++) {
      const bit = 1 << i;
      const p = this.hands[i]!.getWorldPosition(this.at);
      if (p.y > surface + 0.035) this.raised |= bit;
      else if ((this.raised & bit) && p.y <= surface) {
        this.raised &= ~bit;
        stroke(p.x, p.z);
      }
    }
  }
}

// Entry, catch, pull, push, bent-elbow recovery, and entry again. Shoulder angles
// unwrap through a full revolution so recovery cannot reverse the underwater stroke.
const STROKE = [
  [0, 2.9, 0.1, 0.16, 1.4],
  [0.18, 2.5, 0.45, 0.22, 1.4],
  [0.42, 1.25, 1.0, 0.25, 1.4],
  [0.6, 0.25, 0.25, 0.18, 1.35],
  [0.78, -1.1, 1.25, 0.48, 0.8],
  [1, 2.9 - Math.PI * 2, 0.1, 0.16, 1.4],
] as const;

/** Alternating crawl: the hands stay beyond the wrists and cup the water, rather than
 * swinging two straight arms back and forth along the same path. */
export function swimArms(r: Rig, phase: number): void {
  for (const side of ['L', 'R'] as const) {
    const sign = side === 'R' ? 1 : -1;
    const cycle = (((phase / (Math.PI * 2) + (side === 'R' ? 0.5 : 0)) % 1) + 1) % 1;
    let i = 0;
    while (i < STROKE.length - 2 && cycle > STROKE[i + 1]![0]) i++;
    const a = STROKE[i]!,
      b = STROKE[i + 1]!;
    const t = (cycle - a[0]) / (b[0] - a[0]);
    const w = t * t * (3 - 2 * t);
    const value = (k: 1 | 2 | 3 | 4) => a[k] + (b[k] - a[k]) * w;
    r[`arm${side}`].rotation.set(value(1), 0, sign * value(3));
    r[`fore${side}`].rotation.set(value(2), sign * value(4), 0);
  }
}
