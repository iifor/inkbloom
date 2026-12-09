import { Bone, Object3D, Vector3 } from 'three';

interface Tip { node: Bone; last: Vector3 }

/** Follow an actual extremity of this rig. The fastest tip relative to the body
 * during the swing stays selected until recovery, even if the hands cross. */
export class NativeAttackTrail {
  private readonly tips: Tip[] = [];
  private readonly current = new Vector3();
  private readonly rootPosition = new Vector3();
  private readonly previousRoot = new Vector3();
  private tip?: Tip;
  private actor?: number;
  private time = -Infinity;
  private phase = -1;

  constructor(private readonly root: Object3D) {
    root.traverse(node => {
      if (node instanceof Bone && !/ik|control|target/i.test(node.name) &&
          /weapon|handslot|fist|wrist|claw|index3|hand|arm[._]?[lr]$|head|mouth|tail\d*$|foot|paw/i.test(node.name))
        this.tips.push({node, last: new Vector3()});
    });
  }

  sample(actor: number, phase: number, time: number, size: number, emit: (a: Vector3, b: Vector3) => void): void {
    const reset = this.actor !== actor || phase < this.phase || time - this.time > 0.14;
    if (!reset && time - this.time < 1 / 36) return;
    this.root.updateWorldMatrix(true, true);
    this.rootPosition.setFromMatrixPosition(this.root.matrixWorld);
    if (reset) this.tip = undefined;
    if (!reset && !this.tip) {
      let best = (0.005 * size) ** 2;
      for (const tip of this.tips) {
        this.current.setFromMatrixPosition(tip.node.matrixWorld).sub(this.rootPosition).add(this.previousRoot);
        const score = this.current.distanceToSquared(tip.last);
        if (score > best) { this.tip = tip; best = score; }
      }
    }
    if (this.tip) {
      this.current.setFromMatrixPosition(this.tip.node.matrixWorld);
      const distance = this.current.distanceToSquared(this.tip.last);
      if (distance > (0.008*size)**2 && distance < (1.4*size)**2) emit(this.tip.last, this.current);
      this.tip.last.copy(this.current);
    } else {
      for (const tip of this.tips) tip.last.setFromMatrixPosition(tip.node.matrixWorld);
    }
    this.actor = actor;
    this.time = time;
    this.phase = phase;
    this.previousRoot.copy(this.rootPosition);
  }
}
