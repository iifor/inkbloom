import { attackClipPhase, releasePhase, DRAW_PHASE } from '@/content/attack-motion';
import { humanPlayerModel } from '@/content/player-model-roster';
import { roleMove } from '@/content/role-combat';
import * as THREE from 'three';
import type { Look } from '@/content/characters';
import type { PlayerPose } from './player-pose';
import { ResidentFigure } from './kaykit-villager';
import { loadResident, residentModelForCharacter, residentMotions, type ResidentModel } from './resident-models';

function clipsForPose(p: PlayerPose): string[] {
  if (p.dying >= 0) return ['Death', 'Defeat', 'Idle'];
  if (p.hurt > 0) return ['RecieveHit', 'Hit_React', 'Idle'];
  if (p.action) {
    const ranged = p.held && !['katana', 'staff', 'brush'].includes(p.held);
    const melee = ['Staff_Attack', 'Sword_Attack', 'Dagger_Attack', 'Sword_Slash', '1H_Melee_Attack_Chop', 'Punch'];
    return ranged ? ['Bow_Shoot', '1H_Ranged_Shoot', 'Shoot_1_Hand', ...melee, 'Idle'] : [...melee, 'Idle'];
  }
  if (p.paint) return ['Interact', 'PickUp', 'Pickup', 'Idle'];
  if (p.rest?.sitting) return ['Sit_Down', 'Idle'];
  if (p.rest?.lying || p.rowing) return ['Idle'];
  if (p.swim) return [p.stride > 0.05 ? 'Swim' : 'TreadWater'];
  if (p.glide || p.flight?.blend) return [p.stride > 0.05 ? 'Flying' : 'Hover'];
  if (p.air) return ['Jump_Loop', 'Jump_Full_Short', 'Jump', 'Idle'];
  if (p.stride > 1.15) return ['Run', 'Running_A', 'Walk', 'Walking_A', 'Idle'];
  if (p.stride > 0.05) return ['Walk', 'Walking_A', 'Idle'];
  return ['Idle'];
}

type Source = Awaited<ReturnType<typeof loadResident>>;
export class NativeModelActors {
  private pools = new Map<ResidentModel, { source?: Source; actors: ResidentFigure[]; used: number }>();
  constructor(private parent: THREE.Object3D, private armsOnly = false) {}
  begin(): void { for (const pool of this.pools.values()) pool.used = 0; }
  draw(look: Look, p: PlayerPose, head?: THREE.Vector3): boolean {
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
    head?.set(p.x, p.y + 1.52, p.z);
    if (!pool.source) return true;
    let actor = pool.actors[pool.used++];
    if (!actor) {
      actor = new ResidentFigure(pool.source, 0, residentMotions(key));
      if (this.armsOnly) actor.keepArms();
      this.parent.add(actor.root);
      pool.actors.push(actor);
    }
    actor.root.visible = true;
    actor.applyPlayerLook(look);
    if (this.armsOnly && this.parent instanceof THREE.Camera) {
      actor.frameHands();
    } else {
      actor.root.position.set(p.x, p.y, p.z);
      actor.root.rotation.y = p.yaw + Math.PI;
    }
    const role = humanPlayerModel(character);
    const attack = role && roleMove(role.key, p.action?.variant);
    const steps = !this.armsOnly && !p.air && !p.swim && !p.glide && !p.flight?.blend && !p.rest ? p.groundSteps : undefined;
    const canAim = !this.armsOnly && p.dying < 0 && p.hurt <= 0;
    const steer = (ranged: boolean, phase: number, drawing = false) => {
      if (!canAim) return;
      const aim = actor.attackAim;
      aim.apply(p.aimTarget ?? aim.alongView(p.x, p.y, p.z, p.yaw, p.pitch), ranged, phase, drawing);
      if (ranged && aim.releaseSocket) p.releaseSocket?.(aim.releaseSocket);
    };
    if (role && !p.held && p.prep && p.dying < 0 && p.hurt <= 0) {
      const move = roleMove(role.key, p.prep.variant);
      if (move) {
        actor.poseAttack(role.key === 'rpg/Ranger' ? 'Bow_Draw' : move.clip,
          role.key === 'rpg/Ranger' ? p.prep.fraction : attackClipPhase(role.key, DRAW_PHASE * p.prep.fraction, p.prep.variant), steps);
        steer(move.kind === 'ranged', p.prep.fraction, true);
      }
    } else if (role && !p.held && p.dying < 0 && p.hurt <= 0 && p.action?.kind === 'attack' && attack) {
      const phase = releasePhase(role.key, p.action.variant, p.action.t);
      actor.poseAttack(attack.clip, attackClipPhase(role.key, phase, p.action.variant), steps);
      steer(attack.kind === 'ranged', phase);
    } else if (role && p.action && p.dying < 0 && p.hurt <= 0) {
      const clips = pool.source.animations;
      const name = clipsForPose(p).find(option => clips.some(clip => clip.name === option));
      if (name) {
        actor.poseAttack(name, p.action.t, steps);
        steer(/shoot|ranged|bow/i.test(name), p.action.t);
      }
    }
    else actor.poseAt(clipsForPose(p), p.t);
    if (p.swim && !this.armsOnly && p.dying < 0) actor.alignSwimmingHips(p.y);
    return true;
  }
  end(): void {
    for (const pool of this.pools.values())
      for (let i = pool.used; i < pool.actors.length; i++) pool.actors[i]!.root.visible = false;
  }
  dispose(): void {
    for (const pool of this.pools.values()) for (const actor of pool.actors) actor.dispose();
    this.pools.clear();
  }
}
