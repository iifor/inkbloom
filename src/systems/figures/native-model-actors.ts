import { releasePhase, DRAW_PHASE, strokeMotion } from '@/content/attack-motion';
import { heroCombatKey, humanPlayerModel } from '@/content/player-model-roster';
import { roleMove } from '@/content/role-combat';
import * as THREE from 'three';
import type { Look } from '@/content/characters';
import type { PlayerPose } from './player-pose';
import { DuoAttackPose, duoAttackClips, duoAttackPhase } from './duo-attack-pose';
import { HeroGear } from './hero-gear';
import { ResidentFigure } from './kaykit-villager';
import { loadResident, residentModelForCharacter, residentMotions, type ResidentModel } from './resident-models';

function clipsForPose(p: PlayerPose): string[] {
  if (p.dying >= 0) return ['Death', 'Defeat', 'Idle'];
  if (p.hurt > 0) return ['RecieveHit', 'Hit_React', 'Idle'];
  if (p.action) {
    const ranged = p.held && !['katana', 'staff'].includes(p.held);
    const melee = ['Staff_Attack', 'Sword_Attack', 'Dagger_Attack', 'Sword_Slash', '1H_Melee_Attack_Chop', 'Punch'];
    return ranged ? ['Bow_Shoot', '1H_Ranged_Shoot', 'Shoot_1_Hand', ...melee, 'Idle'] : [...melee, 'Idle'];
  }
  if (p.rest?.sitting) return ['Sit_Down', 'Idle'];
  if (p.rest?.lying || p.rowing) return ['Idle'];
  if (p.glide || p.flight?.blend) return [p.stride > 0.05 ? 'Flying' : 'Hover'];
  if (p.air) return ['Jump_Loop', 'Jump_Full_Short', 'Jump', 'Idle'];
  if (p.stride > 1.15) return ['Run', 'Running_A', 'Walk', 'Walking_A', 'Idle'];
  if (p.stride > 0.05) return ['Walk', 'Walking_A', 'Idle'];
  return ['Idle'];
}

type Source = Awaited<ReturnType<typeof loadResident>>;
export class NativeModelActors {
  private readonly gear = new WeakMap<ResidentFigure, HeroGear>();
  private readonly attacks = new WeakMap<ResidentFigure, DuoAttackPose>();
  private readonly back = new THREE.Vector3();
  private pools = new Map<ResidentModel, { source?: Source; actors: ResidentFigure[]; used: number }>();
  constructor(private parent: THREE.Object3D, private armsOnly = false, private readonly portrait = false) {}
  /** Reuse the studio's dressed actor and its existing lighting and materials. */
  bindPortrait(key: ResidentModel, source: Source, actor: ResidentFigure): void {
    this.pools.set(key, { source, actors: [actor], used: 0 });
  }
  resetGear(actor: ResidentFigure): void {
    this.gear.get(actor)?.reset();
    this.attacks.get(actor)?.reset();
  }
  begin(): void { for (const pool of this.pools.values()) pool.used = 0; }
  draw(look: Look, p: PlayerPose, head?: THREE.Vector3, anchor?: THREE.Vector3): boolean {
    const character = look.character;
    const key = residentModelForCharacter(character);
    if (!key) return false;
    let pool = this.pools.get(key);
    if (!pool) {
      pool = { actors: [], used: 0 };
      this.pools.set(key, pool);
      const target = pool;
      if (typeof window !== 'undefined') void loadResident(key).then(source => { target.source = source; })
        .catch(() => { if (this.pools.get(key) === target) this.pools.delete(key); });
    }
    if (!pool.source) return !this.armsOnly;
    const role = humanPlayerModel(character);
    const profession = role && heroCombatKey(look);
    let actor = pool.actors[pool.used++];
    if (!actor) {
      const source = role && !this.armsOnly
        ? { scene: pool.source.scene, animations: duoAttackClips(pool.source.animations) } : pool.source;
      actor = new ResidentFigure(source, 0, residentMotions(key));
      if (this.armsOnly) actor.keepArms();
      this.parent.add(actor.root);
      pool.actors.push(actor);
    }
    this.resetGear(actor);
    actor.root.visible = true;
    actor.applyPlayerLook(look);
    if (this.armsOnly && this.parent instanceof THREE.Camera) {
      actor.frameHands();
    } else {
      actor.root.position.set(p.x, p.y, p.z);
      actor.root.rotation.set(0, p.yaw + Math.PI, 0, 'YXZ');
    }
    const attack = profession && roleMove(profession, p.action?.variant);
    const steps = !this.armsOnly && !p.air && !p.swim && !p.glide && !p.flight?.blend && !p.rest ? p.groundSteps : undefined;
    const canAim = !this.armsOnly && p.dying < 0 && p.hurt <= 0;
    const steer = (ranged: boolean, phase: number, drawing = false, clip?: THREE.AnimationClip) => {
      if (!canAim) return;
      const aim = actor.attackAim;
      const variant = p.prep?.variant ?? p.action?.variant;
      const beat = profession && strokeMotion(profession, variant).beat;
      const target = p.aimTarget ?? aim.alongView(p.x, p.y, p.z, p.yaw, p.pitch);
      aim.apply(target, ranged, phase, drawing,
        clip, beat, steps?.moving ? steps.turn : undefined);
      let socket = aim.releaseSocket, offHand = aim.drawHand;
      if (profession && clip && !p.held) {
        let pose = this.attacks.get(actor);
        if (!pose) {
          pose = new DuoAttackPose(actor.model);
          this.attacks.set(actor, pose);
        }
        pose.apply(actor.root, profession, variant, drawing ? DRAW_PHASE * phase : phase, target);
        if (profession === 'archer' && pose.left) {
          socket = pose.left.hand;
          offHand = pose.right?.hand;
        }
      }
      if (socket) p.releaseSocket?.(socket, offHand);
    };
    const swimRig = actor.swimming(!!p.swim);
    if (p.swim && p.dying < 0) {
      const moving = p.stride > 0.05;
      actor.poseAt([moving ? 'Swim' : 'TreadWater'], p.t);
      if (!this.armsOnly) swimRig?.align(actor.root, p.y, p.t, moving, p.onStroke);
    } else if (role && p.rest && !p.rowing && p.dying < 0) {
      const weight = p.rest.sitting + p.rest.lying;
      actor.root.rotation.set(-p.rest.groundPitch * weight, p.yaw + Math.PI, -p.rest.groundRoll * weight, 'YXZ');
      actor.poseAt(['Sit_Down'], p.t, p);
    } else if (profession && !p.held && p.prep && p.dying < 0 && p.hurt <= 0) {
      const move = roleMove(profession, p.prep.variant);
      if (move) {
        const clip = actor.poseAttack(move.clip,
          duoAttackPhase(profession, DRAW_PHASE * p.prep.fraction, p.prep.variant), steps, p.t);
        steer(move.kind === 'ranged', p.prep.fraction, true, clip);
      }
    } else if (profession && !p.held && p.dying < 0 && p.hurt <= 0 && p.action?.kind === 'attack' && attack) {
      const phase = releasePhase(profession, p.action.variant, p.action.t);
      const clip = actor.poseAttack(attack.clip, duoAttackPhase(profession, phase, p.action.variant), steps, p.t);
      steer(attack.kind === 'ranged', phase, false, clip);
    } else if (role && p.action && p.dying < 0 && p.hurt <= 0) {
      const clips = pool.source.animations;
      const name = clipsForPose(p).find(option => clips.some(clip => clip.name === option));
      if (name) {
        actor.poseAttack(name, p.action.t, steps, p.t);
        steer(/shoot|ranged|bow/i.test(name), p.action.t);
      }
    }
    else {
      const free = !this.armsOnly && !p.air && !p.glide && !p.flight?.blend && !p.rest &&
        !p.rowing && !p.action && !p.prep && !p.swim && p.hurt <= 0 && p.dying < 0;
      actor.poseAt(clipsForPose(p), p.t, free ? p : undefined, p.verticalSpeed, p.groundSpeed);
    }
    if (anchor && p.flight && !this.armsOnly) {
      const f = p.flight;
      const weight = THREE.MathUtils.smoothstep(f.blend, 0, 1);
      const lean = (0.09 + (f.drive ?? 0) * 0.55 - f.pitch) * weight;
      actor.root.rotation.set(lean, p.yaw + Math.PI, -f.bank * weight, 'YXZ');
      // Rotate about the pelvis, keeping the collision centre underneath the pilot.
      actor.root.position.y += 0.9;
      actor.root.translateY(-0.9);
      const neck = actor.root.getObjectByName('Neck');
      if (neck) {
        neck.getWorldPosition(anchor);
        this.parent.worldToLocal(anchor);
        anchor.add(this.back.set(0, -0.135, -0.105).applyQuaternion(actor.root.quaternion));
      }
    }
    if (role && !this.armsOnly) {
      let gear = this.gear.get(actor);
      if (!gear) {
        gear = new HeroGear(actor.model, this.portrait);
        this.gear.set(actor, gear);
      }
      gear.update(look, p);
    }
    if (head && (p.rest || p.swim)) actor.headPosition(head);
    return true;
  }
  end(): void {
    for (const pool of this.pools.values())
      for (let i = pool.used; i < pool.actors.length; i++) pool.actors[i]!.root.visible = false;
  }
  dispose(): void {
    for (const pool of this.pools.values()) for (const actor of pool.actors) {
      this.gear.get(actor)?.dispose();
      actor.dispose();
    }
    this.pools.clear();
  }
}
