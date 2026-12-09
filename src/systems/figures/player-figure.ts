import * as THREE from 'three';
import type { Look } from '@/content/characters';
import { PaperPlanes } from './paper-plane';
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
  private readonly planes: PaperPlanes;
  private readonly outfits: CourierFigures;
  constructor(parent: THREE.Object3D, material: THREE.Material, hideHead = false) {
    this.planes = new PaperPlanes(parent, material);
    this.originals = new NativeModelActors(parent, hideHead);
    this.outfits = new CourierFigures(parent, material, hideHead);
  }
  begin(): void { this.planes.begin(); this.originals.begin(); this.outfits.begin(); }
  draw(look: Look, pose: PlayerPose, head?: THREE.Vector3): Rig | undefined {
    this.planes.draw(pose);
    if (this.originals.draw(look, pose, head)) return;
    const rig = this.outfits.draw(look, pose);
    if (rig && head) rig.head.getWorldPosition(head);
    return rig ?? undefined;
  }
  end(): void { this.planes.end(); this.originals.end(); this.outfits.end(); }
  dispose(): void { this.planes.dispose(); this.originals.dispose(); this.outfits.dispose(); }
}
