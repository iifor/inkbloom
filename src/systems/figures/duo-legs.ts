import { Quaternion, Vector3, type Object3D } from 'three';

// Ankles are independent targets on the InkBloom rigs. Blending their linear
// tracks and the leg rotations separately shortens the chain mid-transition.
// Solve only the two leg rotations, preserving the planted boot and knee plane.
export class Limb {
  private readonly upperBase = new Quaternion();
  private readonly lowerBase = new Quaternion();
  private readonly hip = new Vector3();
  private readonly knee = new Vector3();
  private readonly ankle = new Vector3();
  private readonly target = new Vector3();
  private readonly axis = new Vector3();
  private readonly pole = new Vector3();
  private readonly from = new Vector3();
  private readonly to = new Vector3();
  private readonly parent = new Quaternion();
  private readonly delta = new Quaternion();
  private adjusted = false;

  constructor(
    private readonly upper: Object3D,
    private readonly lower: Object3D,
    private readonly end: Object3D,
    private readonly boot?: Object3D,
  ) {}

  // Restore the mixer's sample before it reuses any unchanged tracks.
  restore(): void {
    if (!this.adjusted) return;
    this.upper.quaternion.copy(this.upperBase);
    this.lower.quaternion.copy(this.lowerBase);
    this.adjusted = false;
  }

  private aim(bone: Object3D, origin: Vector3, end: Vector3, goal: Vector3): void {
    bone.parent!.getWorldQuaternion(this.parent).invert();
    this.from.subVectors(end, origin).normalize().applyQuaternion(this.parent);
    this.to.subVectors(goal, origin).normalize().applyQuaternion(this.parent);
    bone.quaternion.premultiply(this.delta.setFromUnitVectors(this.from, this.to)).normalize();
  }

  align(goal?: Vector3, bend?: Vector3, weight = 1): void {
    const { hip, knee, ankle, target, axis, pole } = this;
    this.end.getWorldPosition(ankle);
    if (goal) target.copy(goal);
    else this.boot!.getWorldPosition(target);
    if (!bend && ankle.distanceToSquared(target) < 1e-10) return;
    this.upper.getWorldPosition(hip);
    this.lower.getWorldPosition(knee);
    const a = hip.distanceTo(knee),
      b = knee.distanceTo(ankle);
    const d = axis.subVectors(target, hip).length();
    if (d < 1e-6) return;
    axis.divideScalar(d);
    pole.subVectors(knee, hip).projectOnPlane(axis);
    if (bend) pole.normalize().lerp(bend, weight).projectOnPlane(axis);
    if (pole.lengthSq() < 1e-10) return;
    const along = Math.min(a, (a * a - b * b + d * d) / (2 * d));
    pole
      .setLength(Math.sqrt(Math.max(0, a * a - along * along)))
      .addScaledVector(axis, along)
      .add(hip);
    this.upperBase.copy(this.upper.quaternion);
    this.lowerBase.copy(this.lower.quaternion);
    this.adjusted = true;
    this.aim(this.upper, hip, knee, pole);
    this.end.getWorldPosition(ankle);
    this.lower.getWorldPosition(knee);
    this.aim(this.lower, knee, ankle, target);
  }
}

export class DuoLegs {
  private readonly legs: Limb[] = [];

  constructor(model: Object3D) {
    for (const side of ['_L', '_R']) {
      const upper = model.getObjectByName('UpperLeg' + side);
      const lower = model.getObjectByName('LowerLeg' + side);
      const end = model.getObjectByName('LowerLeg' + side + '_end');
      const boot = model.getObjectByName('Foot' + side);
      if (upper && lower && end && boot) this.legs.push(new Limb(upper, lower, end, boot));
    }
  }

  restore(): void {
    for (const leg of this.legs) leg.restore();
  }

  align(bend?: Vector3): void {
    for (const leg of this.legs) leg.align(undefined, bend);
  }
}
