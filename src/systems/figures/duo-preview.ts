import type { Camera, Object3D } from 'three';
import type { GLTF } from '@/engine/render/gltf-loader';
import { NativeModelActors } from './native-model-actors';
import { ResidentFigure, type VillagerMotion } from './kaykit-villager';
import { residentMotions, type ResidentModel } from './resident-models';
import { duoAttackClips } from './duo-attack-pose';
import type { Look } from '@/content/characters';
import { heroCombatKey } from '@/content/player-model-roster';
import { chargeSeconds, heroProfession, roleMove } from '@/content/role-combat';
import { TUNING } from '@/content/tuning';
import type { PlayerPose } from './player-pose';

const attacks = [
  ['hero-basic', '普攻', undefined],
  ['hero-follow', '追击', 'follow'],
  ['hero-heavy', '重击', 'heavy'],
] as const;
export type HeroPreview = (typeof attacks)[number][0];

export function heroPreviewEntries(look: Look): [HeroPreview, string][] {
  const key = heroCombatKey(look);
  if (!heroProfession(key)) return [];
  return attacks.map(([id, label, variant]) => [id, `${label} · ${roleMove(key, variant)!.name}`]);
}

export function isHeroAttack(motion: string): motion is HeroPreview {
  return attacks.some(([id]) => id === motion);
}

/** Preview on the same charge and release clocks as the player's gestures.
 * The short rest between cycles lets the hands settle before the next take. */
export function heroPreviewPose(look: Look, motion: string, elapsed: number, time: number, turn: number): PlayerPose {
  const sprint = motion === 'native-Sprint';
  const pose: PlayerPose = {
    x: 0, y: 0, z: 0, yaw: Math.PI + turn, pitch: 0, walk: 0,
    stride: sprint || motion === 'run' ? 1.7 : motion === 'walk' ? 1 : 0,
    groundSpeed: sprint ? TUNING.player.sprintSpeed : undefined,
    air: false, glide: false, hurt: 0, dying: -1, held: null, t: time,
  };
  const entry = attacks.find(([id]) => id === motion);
  if (!entry) return pose;
  const variant = entry[2];
  const move = roleMove(heroCombatKey(look), variant)!;
  const charge = variant === 'heavy' ? chargeSeconds(move.kind) : 0;
  const phase = elapsed % (charge + move.interval + 0.46);
  if (phase < charge) return { ...pose, prep: { variant, fraction: phase / charge } };
  const t = (phase - charge) / move.interval;
  return t < 1 ? { ...pose, action: { kind: 'attack', variant, t } } : pose;
}

/** Both preview cameras need the full rig for aim, fingers and weapon sockets.
 * Only the first-person geometry is cropped, after binding the actor. */
export class DuoPreviewActor {
  readonly actor: ResidentFigure;
  private readonly native: NativeModelActors;
  private time = 0;

  constructor(parent: Object3D, source: GLTF, key: ResidentModel, private readonly portrait: boolean) {
    this.native = new NativeModelActors(parent, false, portrait);
    this.actor = new ResidentFigure(
      { scene: source.scene, animations: duoAttackClips(source.animations) }, 0, residentMotions(key),
    );
    this.native.bindPortrait(key, source, this.actor);
    if (!portrait) this.actor.keepArms();
  }

  draw(look: Look, motion: string, dt: number, elapsed: number, angle: number, eye?: Camera) {
    this.time += dt;
    if (isHeroAttack(motion) || motion === 'idle' || motion === 'walk' || motion === 'run' || motion === 'native-Sprint') {
      this.native.begin();
      this.native.draw(look, heroPreviewPose(look, motion, elapsed, this.time, angle));
      this.native.end();
      if (eye) {
        // Keep both handles in view, including the trailing hand of the paired blades.
        // Move the whole posed rig so the props and fingers stay in the same frame.
        const root = this.actor.root;
        root.rotation.set(1.36, Math.PI, 0, 'XYZ');
        root.quaternion.premultiply(eye.quaternion);
        root.position.set(0, -0.65, -1.70).applyQuaternion(eye.quaternion).add(eye.position);
      }
      return;
    }
    this.native.resetGear(this.actor);
    this.actor.root.rotation.y = angle;
    this.actor.applyPlayerLook(look);
    if (this.portrait && /^native-(Sit_Down|Stand_Up|Jump_Start|Jump_End|Death)$/.test(motion)) {
      this.actor.swimming(false);
      this.actor.poseAt([motion.slice(7)], this.time);
    } else this.actor.previewMotion(motion as VillagerMotion, !this.portrait, dt);
    if (eye) this.actor.frameHands(eye);
  }

  dispose() {
    this.native.dispose();
  }
}
