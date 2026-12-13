import { Bone, Color, InstancedMesh, Matrix4, Mesh, Object3D, Quaternion, Vector3 } from 'three';
import type { PlayerResponse } from './player-response';

class Transform {
  readonly position = new Vector3();
  readonly quaternion = new Quaternion();

  copy(other: Transform): void {
    this.position.copy(other.position);
    this.quaternion.copy(other.quaternion);
  }
}

// The local follow view owns just one pair. Sample each hinge relative to
// its pilot so that the filtered body turn, root pitch and wing bank agree.
// Three's decompose keeps the reflection of the left wing in scale.x.
class WingFrame {
  private readonly raw = new Matrix4();
  private readonly previous = new Transform();
  private readonly current = new Transform();
  private readonly oldScale = new Vector3();
  private readonly scale = new Vector3();
  private readonly oldTint = new Color();
  private readonly tint = new Color();
  private readonly renderTint = new Color();
  private readonly renderScale = new Vector3();
  private readonly pose = new Transform();
  private readonly matrix = new Matrix4();

  constructor(private readonly index: number) {}

  capture(mesh: InstancedMesh, pilot: Object3D | undefined, reset: boolean): void {
    this.previous.copy(this.current);
    this.oldScale.copy(this.scale);
    this.oldTint.copy(this.tint);
    mesh.getMatrixAt(this.index, this.raw);
    mesh.getColorAt(this.index, this.tint);
    const { position, quaternion } = this.current;
    this.raw.decompose(position, quaternion, this.scale);
    position.add(mesh.position);
    if (pilot) {
      const inverse = this.pose.quaternion.copy(pilot.quaternion).invert();
      position.sub(pilot.position).applyQuaternion(inverse);
      quaternion.premultiply(inverse);
    }
    if (reset) {
      this.previous.copy(this.current);
      this.oldScale.copy(this.scale);
      this.oldTint.copy(this.tint);
    }
  }

  apply(mesh: InstancedMesh, pilot: Object3D | undefined, alpha: number): void {
    const { position, quaternion } = this.pose;
    position.lerpVectors(this.previous.position, this.current.position, alpha);
    quaternion.slerpQuaternions(this.previous.quaternion, this.current.quaternion, alpha);
    if (pilot) {
      position.applyQuaternion(pilot.quaternion).add(pilot.position);
      quaternion.premultiply(pilot.quaternion);
    }
    position.sub(mesh.position);
    this.renderScale.lerpVectors(this.oldScale, this.scale, alpha);
    mesh.setMatrixAt(this.index, this.matrix.compose(position, quaternion, this.renderScale));
    mesh.setColorAt(this.index, this.renderTint.lerpColors(this.oldTint, this.tint, alpha));
  }

  restore(mesh: InstancedMesh): void {
    mesh.setMatrixAt(this.index, this.raw);
    mesh.setColorAt(this.index, this.tint);
  }
}

class JointFrame {
  readonly previous = new Transform();
  readonly current = new Transform();
  readonly raw = new Transform();
  readonly correction = new Transform();
  tick = -1;
  readonly eyelid: boolean;
  previousScale = 1;
  currentScale = 1;
  constructor(readonly node: Object3D) {
    this.eyelid = node.name === 'Eyes' || node.name === 'Lids';
  }
}

/** Sample after simulation, apply only during rendering. Never feed interpolated
 * joints back into the mixer, collision system or attack sockets. */
export class PoseFrames {
  private readonly rotation = new Quaternion();
  private readonly joints = new WeakMap<Object3D, JointFrame>();
  private readonly active: JointFrame[] = [];
  private tick = 0;
  private action = '';
  private remaining = 0;
  private duration = 0;
  private readonly lastFeet = new Vector3();
  private wings?: InstancedMesh;
  private pilot?: Object3D;
  private readonly hinges = [new WingFrame(0), new WingFrame(1)];
  private expression?: number[];
  private readonly original: number[] = [];
  private mood = 0;
  private strength = 0;

  capture(root: Object3D, alternate: Object3D | undefined, feet: Vector3, action: string, dt: number, response?: PlayerResponse, flightSpeed = 0): void {
    this.tick++;
    this.active.length = 0;
    const previousWings = this.wings, previousPilot = this.pilot;
    this.wings = undefined;
    this.pilot = undefined;
    this.expression = undefined;
    // Cruise can cover six metres per step. Keep interpolation during normal
    // flight but still snap on teleports, long pauses and respawns.
    const reach = Math.max(2, flightSpeed * dt + 0.25);
    const reset = this.lastFeet.distanceToSquared(feet) > reach * reach || dt > 0.1;
    this.lastFeet.copy(feet);
    const changed = action !== this.action;
    if (changed) {
      this.action = action;
      // Moving attacks swap between split and full skeletons. Decay only the
      // discontinuity so the attack itself still advances on the combat clock.
      this.duration = this.remaining = action ? 0.075 : 0.14;
    }
    this.remaining = Math.max(0, this.remaining - dt);
    const t = this.remaining ? this.remaining / this.duration : 0;
    const weight = t * t * (3 - 2 * t);
    const sample = (node: Object3D) => {
      if (response && node instanceof Mesh && node.morphTargetInfluences && node.geometry.hasAttribute('_inkweather')) {
        const { pain, joy } = response;
        const index = node.morphTargetDictionary?.[pain > 0 ? 'Sad' : 'Joy'];
        if (index !== undefined && (pain || joy)) {
          this.expression = node.morphTargetInfluences;
          this.mood = index;
          this.strength = pain || joy;
          for (let i = 0; i < this.expression.length; i++) this.original[i] = this.expression[i]!;
        }
      }
      if (node.name === 'ink-feather-wings' && node instanceof InstancedMesh && node.count === 2) {
        this.wings = node;
        this.pilot = node.parent?.children.find(child => child.visible && child.userData.characterFigure);
        const fresh = reset || previousWings !== node || previousPilot !== this.pilot;
        for (const hinge of this.hinges) hinge.capture(node, this.pilot, fresh);
      }
      if (!(node instanceof Bone || node.userData.characterFigure || node.parent?.userData.characterFigure)) return;
      let joint = this.joints.get(node);
      if (!joint) {
        joint = new JointFrame(node);
        this.joints.set(node, joint);
      }
      const { previous, current, raw, correction } = joint;
      previous.copy(current);
      raw.copy(node);
      current.copy(raw);
      if (node instanceof Bone) response?.offset(node, current.position, current.quaternion);
      if (reset || joint.tick !== this.tick - 1) {
        previous.copy(current);
        correction.position.setScalar(0);
        correction.quaternion.identity();
      } else if (node.userData.characterFigure) {
        // Bound instant reversals without filtering ordinary camera turns.
        current.quaternion.copy(previous.quaternion).rotateTowards(raw.quaternion, dt * 18);
      } else if (weight) {
        if (changed) {
          correction.position.subVectors(previous.position, current.position);
          correction.quaternion.copy(current.quaternion).invert().multiply(previous.quaternion);
        }
        current.position.addScaledVector(correction.position, weight);
        current.quaternion.multiply(this.rotation.identity().slerp(correction.quaternion, weight));
      }
      if (joint.eyelid) {
        joint.previousScale = !reset && joint.tick === this.tick - 1 ? joint.currentScale : node.scale.y;
        joint.currentScale = node.scale.y;
      }
      joint.tick = this.tick;
      this.active.push(joint);
    };
    // The follow group itself stays hidden outside render().
    for (const child of root.children) child.traverseVisible(sample);
    alternate?.traverseVisible(sample);
  }

  apply(alpha: number): void {
    for (const joint of this.active) {
      const { node, previous, current } = joint;
      if (joint.eyelid) node.scale.y = joint.previousScale + (joint.currentScale - joint.previousScale) * alpha;
      node.position.lerpVectors(previous.position, current.position, alpha);
      node.quaternion.slerpQuaternions(previous.quaternion, current.quaternion, alpha);
    }
    if (this.expression) {
      for (let i = 0; i < this.expression.length; i++)
        this.expression[i] = this.original[i]! * (1 - this.strength) + (i === this.mood ? this.strength : 0);
    }
    if (this.wings) {
      for (const hinge of this.hinges) hinge.apply(this.wings, this.pilot, alpha);
      this.wings.instanceMatrix.needsUpdate = true;
      this.wings.instanceColor!.needsUpdate = true;
    }
  }

  restore(): void {
    for (const { node, raw, eyelid, currentScale } of this.active) {
      if (eyelid) node.scale.y = currentScale;
      node.position.copy(raw.position);
      node.quaternion.copy(raw.quaternion);
    }
    if (this.expression)
      for (let i = 0; i < this.expression.length; i++) this.expression[i] = this.original[i]!;
    if (this.wings) {
      for (const hinge of this.hinges) hinge.restore(this.wings);
      this.wings.instanceMatrix.needsUpdate = true;
      this.wings.instanceColor!.needsUpdate = true;
    }
  }
}
