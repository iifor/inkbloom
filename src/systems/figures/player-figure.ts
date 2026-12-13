import * as THREE from 'three';
import type { Look } from '@/content/characters';
import { InkWings } from './ink-wings';
import { NativeModelActors } from './native-model-actors';
import { CourierFigures } from './quaternius-courier';
import type { PlayerPose } from './player-pose';
import type { Rig } from './player-rig';

export { ACTION_SECONDS } from './player-hold';
export type { PlayerPose } from './player-pose';
export { posePlayer } from './player-pose';
export type { Prop } from './player-props';
export { characterRig } from './player-rig';

/** Draw the animated original where available, or the outfit mesh in its authored rest pose. */
export class PlayerFigures {
  private readonly originals: NativeModelActors;
  private readonly wings: InkWings;
  private readonly anchor = new THREE.Vector3();
  private readonly outfits: CourierFigures;
  constructor(parent: THREE.Object3D, material: THREE.Material, hideHead = false) {
    this.wings = new InkWings(parent);
    this.originals = new NativeModelActors(parent, hideHead);
    this.outfits = new CourierFigures(parent, material, hideHead);
  }
  begin(): void {
    this.wings.begin();
    this.originals.begin();
    this.outfits.begin();
  }
  draw(look: Look, pose: PlayerPose, head?: THREE.Vector3): Rig | undefined {
    // Approximate the head while the rig streams in, including rest transitions.
    if (head) {
      const sitting = pose.rest?.sitting ?? 0,
        lying = pose.rest?.lying ?? 0;
      const back = 0.8 * lying;
      head.set(
        pose.x + back * Math.sin(pose.yaw),
        pose.y + 1.52 - 0.65 * sitting - 1.15 * lying,
        pose.z + back * Math.cos(pose.yaw),
      );
    }
    const attach =
      pose.flight?.blend && pose.dying < 0 ? this.anchor.set(pose.x, pose.y + 1.38, pose.z) : undefined;
    const original = this.originals.draw(look, pose, head, attach);
    if (attach) this.wings.draw(pose, attach, look.character === 'zhutang');
    if (original) return;
    const rig = this.outfits.draw(look, pose);
    if (rig && head) rig.head.getWorldPosition(head);
    return rig ?? undefined;
  }
  end(): void {
    this.wings.end();
    this.originals.end();
    this.outfits.end();
  }
  dispose(): void {
    this.wings.dispose();
    this.originals.dispose();
    this.outfits.dispose();
  }
}
