import { MathUtils, Quaternion, Vector3, type Object3D } from 'three';
import { Limb } from './duo-legs';
import type { PlayerPose } from './player-pose';

type Rest = NonNullable<PlayerPose['rest']>;
const { smoothstep, lerp } = MathUtils;

// Sit_Down was authored with a chair and floor at different heights.
// First settle onto the support, then lean back between the planted hands.
export function seatPhase(rest: Rest): number {
  return Math.min(1, rest.sitting + 1.74 * rest.lying);
}

export class DuoRest {
  private readonly body: Object3D;
  private readonly hips: Object3D;
  private readonly head: Object3D;
  private readonly sides;
  private readonly saved;
  private readonly legLength: number;
  private readonly folds: { node: Object3D; seat: number; flat: number }[] = [];
  private active = false;
  private readonly goal = new Vector3();
  private readonly from = new Vector3();
  private readonly point = new Vector3();
  private readonly pole = new Vector3();
  private readonly axis = new Vector3(1, 0, 0);
  private readonly turn = new Quaternion();
  private readonly orientation = new Quaternion();

  constructor(private readonly root: Object3D) {
    const bone = (name: string) => root.getObjectByName(name)!;
    this.body = bone('Body');
    this.hips = bone('Hips');
    this.head = bone('Head');
    const knee = this.local(bone('LowerLeg_L'), this.point);
    this.legLength =
      knee.distanceTo(this.local(bone('UpperLeg_L'), this.from)) +
      knee.distanceTo(this.local(bone('LowerLeg_L_end'), this.from));
    this.sides = ['_L', '_R'].map((side, i) => {
      const wrist = bone('Fist' + side);
      return {
        sign: i ? -1 : 1,
        foot: bone('Foot' + side),
        wrist,
        arm: new Limb(bone('UpperArm' + side), bone('LowerArm' + side), wrist),
      };
    });
    const fold = (name: string, seat: number, flat: number) => {
      const node = root.getObjectByName(name);
      if (node) this.folds.push({ node, seat, flat });
    };
    for (const side of ['_L', '_R']) {
      fold('Apron' + side, -0.36, 0.94);
      fold('Vent' + side, -1.05, -0.31);
      fold('Train' + side, -1.63, -0.91);
      fold('Comb' + side, 0, -0.43);
    }
    fold('Vials', 0, 0.78);
    this.saved = [
      this.body,
      this.hips,
      this.head,
      ...this.folds.map((f) => f.node),
      ...this.sides.flatMap((s) => [s.foot, s.wrist]),
    ].map((node) => ({ node, pos: new Vector3(), q: new Quaternion() }));
  }

  restore(): void {
    if (!this.active) return;
    for (const { arm } of this.sides) arm.restore();
    for (const { node, pos, q } of this.saved) {
      node.position.copy(pos);
      node.quaternion.copy(q);
    }
    this.active = false;
  }

  private local(node: Object3D, v: Vector3): Vector3 {
    return this.root.worldToLocal(node.getWorldPosition(v));
  }

  private place(node: Object3D, goal: Vector3, weight: number): void {
    node.position.lerp(node.parent!.worldToLocal(this.root.localToWorld(goal)), weight);
  }

  kneeDirection(rest: Rest): Vector3 | undefined {
    if (rest.bench || seatPhase(rest) < 0.36) return;
    return this.pole.set(0, 1, 1).transformDirection(this.root.matrixWorld);
  }

  apply(rest: Rest): void {
    const seat = seatPhase(rest);
    const settle = smoothstep(seat, 0.36, 1);
    if (!settle) return;
    this.active = true;
    for (const { node, pos, q } of this.saved) {
      pos.copy(node.position);
      q.copy(node.quaternion);
    }
    const { body, hips, head, point, from, goal, root, turn, axis } = this;
    if (rest.bench) {
      // Physics reports the seat surface, not the floor below the boots.
      const shift = this.local(hips, point);
      shift.set(0, 0.105 - shift.y, -shift.z).multiplyScalar(settle);
      this.place(body, this.local(body, goal).add(shift), 1);
      for (const { foot } of this.sides) this.place(foot, this.local(foot, goal).add(shift), 1);
      return;
    }
    const flat = smoothstep(rest.lying, 0.53, 1);
    this.place(body, goal.set(0, lerp(0.161, 0.186, flat), -0.065), settle);
    this.local(head, point).sub(this.local(hips, from));
    const pitch = (lerp(-0.68, -1.48, flat) - Math.atan2(point.z, point.y)) * settle;
    hips.quaternion.premultiply(turn.setFromAxisAngle(axis, pitch));
    head.rotateX(settle * lerp(0.31, 0.1, flat));
    // Fold the side panels under the thighs and lay the long hair
    // alongside the head as the back reaches the support.
    for (const { node, seat, flat: reclined } of this.folds) {
      node.quaternion.premultiply(turn.setFromAxisAngle(axis, settle * lerp(seat, reclined, flat)));
    }
    root.getWorldQuaternion(this.orientation);
    for (const { foot, wrist, arm, sign } of this.sides) {
      const length = lerp(0.565, this.legLength - 0.136, flat);
      this.place(foot, goal.set(sign * 0.119, 0.041, length), settle);
      foot.quaternion.premultiply(turn.setFromAxisAngle(axis, -1.21 * settle));
      goal.set(sign * lerp(0.245, 0.319, flat), lerp(0.044, 0.059, flat), lerp(-0.41, -0.095, flat));
      this.local(wrist, from).lerp(goal, settle);
      this.pole.set(sign * 0.8, 0.24, -0.25).applyQuaternion(this.orientation);
      arm.align(root.localToWorld(from), this.pole, settle);
      // Let the fingers lie along the support as the wrist takes weight.
      wrist.getWorldQuaternion(turn);
      from.set(0, 1, 0).applyQuaternion(turn);
      goal
        .set(sign * 0.57, -0.09, lerp(-0.77, 0.8, flat))
        .normalize()
        .applyQuaternion(this.orientation);
      this.turn.setFromUnitVectors(from, goal);
      wrist.parent!.getWorldQuaternion(this.orientation);
      this.turn.multiply(this.orientation).premultiply(this.orientation.invert()).multiply(wrist.quaternion);
      wrist.quaternion.slerp(this.turn, settle);
      root.getWorldQuaternion(this.orientation);
    }
  }
}
