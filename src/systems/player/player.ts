import { humanPlayerModel, inkPlayerModel } from '@/content/player-model-roster';
import { windups } from '@/systems/tools/role-trigger';
import { NativeModelActors } from '@/systems/figures/native-model-actors';
// First-person body and camera. Movement abilities (glide, grapple, mount) will be added as
// separate modules that adjust velocity here, not as branches inside this file.
import { localInk } from '@/systems/figures/ink-transition';
import { ENEMIES } from '@/content/enemies';
import { inInkTurf } from '@/world/faction-combat';
import { inkForm } from '@/world/infection';
import clips from '@/content/ink-clips';
import { STARTING_INK_MODEL } from '@/content/wild-models';
import * as THREE from 'three';
import { BIOMES } from '@/content/biomes';
import { defaultLook, type Look } from '@/content/characters';
import { color } from '@/content/palette';
import { TUNING } from '@/content/tuning';
import { type Body, makeBody } from '@/engine/physics/world';
import { avoidPerson } from '@/engine/physics/character-contact';
import { shared } from '@/engine/render/ink-material';
import { npcBattles } from '@/systems/combat/npc-combat';
import type { GameContext, PlayerApi, System } from '@/game/types';
import { worldRef } from '@/game/types';
import type { RestMotion } from '@/world/net/protocol';

import { WATER_LEVEL } from '@/world/wilderness/generator';
import { pathsOf } from '@/world/wilderness/paths';
import { spawnStoneDistance } from '@/world/wilderness/spawn-circle';
import { villageLawnKind } from '@/world/city/lawn';
import { Footfalls } from './footfall';
import { springSurfaceAt } from './surface-contact';
import { JumpWindow } from './jump-window';
import { RestBody } from './rest-body';
import { backpedaling, walkHeading } from '../figures/walk-heading';
import { combatStepSpeed, GroundSteps } from '../figures/attack-footwork';
import { FlightBody } from './flight-body';
import { SwimArms } from './swim-arms';
import { WalkArms } from './walk-arms';
import type { InHand } from '@/systems/tools/tool';

const P = TUNING.player;
/** Seconds a shove carries the body before the player steers again. */
const KNOCK_SECONDS = 0.18;
/** How fast a punched view eases back (per second, exponential): gone in about 0.2 s. */
const PUNCH_RETURN = 14;
/** Ease discrete stair corrections without delaying horizontal movement or jump velocity. */
const STEP_RETURN = 18;
const LAND_RECOVERY = 0.28;
const LIFT_START_SPEED = 12;
const LIFT_RAMP_SECONDS = 3;
const GRASS = color('grass');
const REST_VIEW = {
  sitting: { height: 0.8, ahead: -0.35, pitch: 0.02, minPitch: -0.65, maxPitch: 0.9, yawLimit: 1.2 },
  lying: { height: 0.5, ahead: -0.72, pitch: 0.42, minPitch: -0.28, maxPitch: 1.48, yawLimit: 0.95 },
} as const;
const REST_SECONDS = { sitting: 0.8, lying: 1.05, standing: 0.52 } as const;

export class PlayerSystem implements System, PlayerApi {
  readonly id = 'player';
  readonly body: Body;
  pilotBoat?: PlayerApi['pilotBoat'];
  rowing?: PlayerApi['rowing'];
  readonly eye = new THREE.Vector3();
  readonly forward = new THREE.Vector3(0, 0, -1);
  yaw = 0;
  walkYaw = 0;
  readonly groundSteps = new GroundSteps();
  pitch = 0;
  private inFlight = false;
  private liftSpeed = 0;
  private launchHeight: number | null = null;
  private flightDrop = false;
  private landRecovery = 0;
  private waitForGliderRelease = false;
  /** Gliding on the paper plane this frame (for the HUD). */
  gliding = false;
  waterMode: PlayerApi['waterMode'] = 'dry';
  resting: PlayerApi['resting'] = null;
  private readonly restPose = { sitting: 0, lying: 0, groundPitch: 0, groundRoll: 0, bench: false };
  private readonly restFrame = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly restEyeOffset = new THREE.Vector3();
  private readonly flightEyeOffset = new THREE.Vector3();
  private readonly prevCamPos = new THREE.Vector3();
  private readonly currCamPos = new THREE.Vector3();
  private hasPrevCam = false;
  private restYaw = 0;
  private restAisle?: THREE.Vector3;
  private restTilt = 0;
  private restRoll = 0;
  private restTransition = { time: 1, sitting: 0, lying: 0, tilt: 0, roll: 0, phase: 0 };
  private beforeRestPitch = 0;
  private restBody: RestBody | null = null;
  private flightBody: FlightBody | null = null;
  private look = defaultLook('yanzhou');
  private nativeArms: NativeModelActors;
  private strikeVariant?: import('@/content/role-combat').MoveVariant;
  private strikeUntil = 0;
  private strikeDuration = 0.6;
  private releaseSkill: () => void;
  private releaseStrike: () => void;
  private hurtUntil = 0;
  private releaseHurt: () => void;

  private swimBlend = 0;
  private readonly arms: SwimArms;
  private readonly walkArms: WalkArms;
  private dashT = 0;
  private readonly dashVel = new THREE.Vector3();
  /** A shove: for a moment the body keeps the pushed velocity instead of steering. */
  private knockT = 0;
  private slowT = 0;
  private slowFactor = 1;
  /** View tipped up by a blow, easing back; added on top of pitch, never into it. */
  private punchAmt = 0;
  private airJumps = 0;
  private readonly jump = new JumpWindow(P.coyoteTime, P.jumpBuffer);
  /** Head bob: step phase and how much of it shows (eases in and out with walking). */
  private bobPhase = 0;
  private bobAmt = 0;
  private cheerUntil = -Infinity;
  private readonly releaseCheer: () => void;
  /** How far the camera has dipped from a landing, springing back. */
  private dip = 0;
  private stepOffset = 0;
  private readonly footfalls = new Footfalls();
  private readonly wish = new THREE.Vector3();

  constructor(private readonly ctx: GameContext, private readonly spectated = false, private readonly thirdPerson = false) {
    this.nativeArms = new NativeModelActors(ctx.renderer.camera, true);
    const strike = (seconds: number) => {
      this.strikeDuration = seconds;
      this.strikeUntil = ctx.state.clock + seconds;
    };
    this.releaseStrike = ctx.events.on('player:attack', ({ seconds, variant }) => { this.strikeVariant = variant; strike(seconds); });
    this.releaseHurt = ctx.events.on('player:hurt', () => { this.hurtUntil = ctx.state.clock + 0.42; });
    this.releaseSkill = ctx.events.on('weapon:skill', () => strike(0.6));
    this.releaseCheer = ctx.events.on('player:cheer', () => { this.cheerUntil = ctx.state.clock + 1.2; });
    this.body = makeBody(new THREE.Vector3(0, 10, 0), P.halfWidth, P.height, P.stepHeight);
    this.arms = new SwimArms(ctx.renderer.camera);
    this.walkArms = new WalkArms(ctx.renderer.camera);
  }

  get position(): THREE.Vector3 {
    return this.body.pos;
  }

  get flying(): boolean {
    return this.inFlight;
  }

  set flying(value: boolean) {
    if (value && this.ctx.arena?.inside) return;
    if (this.inFlight === value) return;
    this.launchHeight = value && this.body.onGround ? this.body.pos.y + 1.35 : null;
    if (!value && this.knockT <= 0) {
      // Never carry cruise speed into the walking controller.
      this.body.vel.clampLength(0, this.ctx.combat.infected ? P.inkWalkSpeed : P.walkSpeed);
    }
    this.inFlight = value;
    this.liftSpeed = 0;
    this.flightDrop = !value;
    this.waitForGliderRelease = !value && this.ctx.input.held('jump');
    this.landRecovery = 0;
    this.body.onGround = false;
    this.body.stepHeight = value ? 0 : P.stepHeight;
    this.body.noSnap = value;
    this.body.vel.y = 0;
    this.airJumps = 0;
    this.jump.consume();
  }

  get falling(): boolean {
    return (
      !this.flying &&
      !this.gliding &&
      this.waterMode !== 'swimming' &&
      (this.landRecovery > 0 || (!this.grounded && (this.flightDrop || this.body.vel.y < -P.fallSafeSpeed)))
    );
  }

  get grounded(): boolean {
    return this.body.onGround;
  }

  get gettingUp(): boolean {
    return !this.resting && this.restTransition.time < 1;
  }

  get restHead(): THREE.Vector3 | undefined {
    return this.restBody?.head;
  }

  get restMotion(): RestMotion | undefined {
    if (
      !this.ctx.combat.alive ||
      this.flying ||
      this.gliding ||
      this.waterMode === 'swimming' ||
      this.restPose.sitting + this.restPose.lying <= 0.0001
    )
      return undefined;
    return { ...this.restPose, yaw: this.restYaw };
  }

  get speed(): number {
    return Math.hypot(this.body.vel.x, this.body.vel.z);
  }

  private shakeAmt = 0;

  shake(amount: number): void {
    this.shakeAmt = Math.max(this.shakeAmt, amount);
  }

  punch(radians: number): void {
    this.punchAmt = Math.min(0.08, this.punchAmt + radians);
  }

  knock(dir: THREE.Vector3, speed: number): void {
    this.body.vel.x += dir.x * speed;
    this.body.vel.z += dir.z * speed;
    this.knockT = KNOCK_SECONDS;
  }

  slow(factor: number, seconds: number): void {
    this.slowFactor = factor;
    this.slowT = Math.max(this.slowT, seconds);
  }

  get dashing(): boolean {
    return this.dashT > 0;
  }

  dash(dir: THREE.Vector3, distance: number, seconds: number): void {
    this.dashVel
      .set(dir.x, 0, dir.z)
      .normalize()
      .multiplyScalar(distance / seconds);
    this.dashT = seconds;
  }

  teleport(pos: THREE.Vector3, yaw = this.yaw, onGround = false): void {
    this.hasPrevCam = false;
    this.restAisle = undefined;
    this.restPose.bench = false;
    this.rowing = undefined;
    this.pilotBoat = undefined;
    this.body.pos.copy(pos);
    this.liftSpeed = 0;
    this.launchHeight = null;
    this.body.vel.set(0, 0, 0);
    this.body.onGround = onGround;
    this.body.landVel = 0;
    this.waterMode = 'dry';
    this.resting = null;
    this.restPose.sitting = this.restPose.lying = 0;
    this.restTilt = this.restRoll = 0;
    this.restTransition.time = 1;
    this.restBody?.hide();
    this.swimBlend = 0;
    this.stepOffset = 0;
    this.footfalls.reset();
    this.dip = 0;
    this.body.groundStep = 0;
    this.dashT = 0;
    this.flightDrop = false;
    this.landRecovery = 0;
    this.waitForGliderRelease = false;
    this.airJumps = 0;
    this.jump.consume();
    this.gliding = false;
    this.body.height = P.height;
    this.arms.update(0, 0, this.body.vel, yaw);
    this.walkArms.resetFallPose();
    this.yaw = yaw;
    this.walkYaw = yaw;
    this.pitch = 0;
    this.syncCamera();
  }

  private restOnFurniture(posture: 'lying' | 'sitting'): boolean {
    if (this.resting) return false;
    const { x, y, z } = this.position;
    const physics = this.ctx.scenes.active.physics;
    const seated = posture === 'sitting';
    const rx = seated ? 0.1 : 0.85, rz = seated ? 0.95 : 0.2;
    const furniture = physics.query({ x: x - rx, y: y - 0.05, z: z - rz },
      { x: x + rx, y: y + 0.65, z: z + rz });
    for (const item of furniture) {
      const yaw = seated ? item.data.benchYaw : item.data.bedYaw;
      if (yaw === undefined || Math.abs(item.max.y - y) > 0.65) continue;
      if (this.ctx.combat.infected && item.max.x - item.min.x < 2 * this.body.halfW) continue;
      let cx = (item.min.x + item.max.x) / 2;
      const cz = (item.min.z + item.max.z) / 2;
      if (seated) {
        if ((cz - z) * Math.cos(yaw) < this.body.halfW + (item.max.z - cz)) continue;
        cx = THREE.MathUtils.clamp(x, item.min.x + this.body.halfW, item.max.x - this.body.halfW);
      } else if (Math.abs(z - cz) > 0.85 || Math.abs(x - cx) < this.body.halfW + 0.49) continue;
      const direction = new THREE.Vector3(cx - x, 0, cz - z);
      const distance = direction.length();
      if (physics.raycast({ x, y: item.max.y + 0.25, z }, direction.normalize(), distance)) continue;
      this.restAisle = this.position.clone();
      this.position.set(cx, item.max.y, cz);
      this.body.vel.set(0, 0, 0);
      this.yaw = yaw;
      this.restPose.bench = seated;
      this.setRest(posture);
      this.restPose.groundPitch = this.restPose.groundRoll = 0;
      return true;
    }
    return false;
  }

  private canRest(posture: 'sitting' | 'lying'): boolean {
    const { wilderness, scenes, cities } = this.ctx;
    const scene = scenes.active;
    const { x, y, z } = this.position;
    const h = wilderness.heightAt(x, z);
    if (h <= WATER_LEVEL + 0.2 || Math.abs(y - h) > 0.12) return false;
    const townId = scene.ref.kind === 'city' ? scene.ref.id : wilderness.townAt(x, z)?.cityId;
    const town = townId ? cities.byId(townId) : undefined;
    if (town) {
      if (villageLawnKind(town, x, z) !== 1) return false;
    } else {
      if (scene.ref.kind === 'city' || BIOMES[wilderness.biomeAt(x, z)]?.ground !== GRASS) return false;
      if (spawnStoneDistance(x, z) <= 0) return false;
      const paths = pathsOf(wilderness);
      if (paths.edgeDistance(x, z) < 0.2 || paths.bridgeAt(x, z)) return false;
    }
    const room = Math.max(this.body.halfW, posture === 'sitting' ? 0.6 : 0.9);
    for (const dx of [-1, 0, 1])
      for (const dz of [-1, 0, 1]) {
        const ground = wilderness.heightAt(x + dx * room, z + dz * room);
        if (ground <= WATER_LEVEL + 0.05 || Math.abs(ground - h) > 0.27) return false;
      }
    return (
      scene.physics.query(
        { x: x - room, y: y + 0.02, z: z - room },
        { x: x + room, y: y + P.height, z: z + room },
      ).length === 0
    );
  }

  private setRest(next: PlayerApi['resting']): void {
    if (next === this.resting) return;
    const viewPitch = this.pitch + this.restTilt;
    if (next) {
      if (!this.resting) {
        this.beforeRestPitch = this.pitch;
        this.restYaw = this.yaw;
        this.alignRestToGround();
      }
      this.pitch = this.ctx.combat.infected ? -0.18 : REST_VIEW[next].pitch;
    } else {
      if (this.restAisle) {
        this.position.copy(this.restAisle);
        this.restAisle = undefined;
        this.restPose.bench = false;
      }
      this.pitch = this.beforeRestPitch;
    }
    this.restTilt = viewPitch - this.pitch;
    this.restTransition = {
      time: 0,
      sitting: this.restPose.sitting,
      lying: this.restPose.lying,
      tilt: this.restTilt,
      roll: this.restRoll,
      phase: Math.random() * Math.PI * 2,
    };
    this.resting = next;
  }

  private alignRestToGround(): void {
    const { x, z } = this.position;
    const { heightAt } = this.ctx.wilderness;
    const c = Math.cos(this.restYaw);
    const s = Math.sin(this.restYaw);
    const sample = (ahead: number, side: number): number =>
      heightAt(x - s * ahead + c * side, z - c * ahead - s * side);
    this.restPose.groundPitch = Math.atan2(sample(0.95, 0) - sample(-0.95, 0), 1.9);
    this.restPose.groundRoll = Math.atan2(sample(0, 0.42) - sample(0, -0.42), 0.84);
  }

  private updateRestView(dt: number): void {
    const t = this.restTransition;
    if (t.time >= 1) return;
    t.time = Math.min(1, t.time + dt / REST_SECONDS[this.resting ?? 'standing']);
    const ease = THREE.MathUtils.smoothstep(t.time, 0, 1);
    this.restPose.sitting = THREE.MathUtils.lerp(t.sitting, this.resting === 'sitting' ? 1 : 0, ease);
    this.restPose.lying = THREE.MathUtils.lerp(t.lying, this.resting === 'lying' ? 1 : 0, ease);
    this.restTilt = t.tilt * (1 - ease);
    // One gentle, randomly phased sway per motion. It starts and ends at rest.
    const sway = t.time === 1 ? 0 : Math.sin(Math.PI * t.time) * Math.sin(t.phase + 9 * t.time);
    this.restRoll = t.roll * (1 - ease) + sway * 0.009;
  }

  private drawRestBody(dt: number): void {
    const weight = this.ctx.combat.alive && !this.pilotBoat ? this.restPose.sitting + this.restPose.lying : 0;
    shared.uRestArea.value.set(this.position.x, this.position.y, this.position.z, weight);
    if (weight) shared.uRestDirection.value.set(Math.sin(this.restYaw), Math.cos(this.restYaw));
    if ((!this.resting && !this.gettingUp && !this.pilotBoat) || !this.ctx.combat.alive || this.ctx.combat.infected) {
      this.restBody?.hide();
      return;
    }
    const { scene } = this.ctx.renderer;
    if (!scene) return;
    this.restBody ??= new RestBody(scene, this.thirdPerson);
    this.restBody.draw(dt, this.look, this.position, this.restYaw, this.restPose, this.pilotBoat ? this.rowing : undefined);
  }

  update(dt: number): void {
    const { input } = this.ctx;
    const look = input.takeLook();
    this.yaw += look.yaw;
    if (this.resting) {
      const view = REST_VIEW[this.resting];
      const yawLimit = THREE.MathUtils.lerp(
        REST_VIEW.sitting.yawLimit,
        REST_VIEW.lying.yawLimit,
        this.restPose.lying,
      );
      this.yaw = this.restYaw + THREE.MathUtils.clamp(this.yaw - this.restYaw, -yawLimit, yawLimit);
      this.pitch = THREE.MathUtils.clamp(this.pitch + look.pitch, view.minPitch, view.maxPitch);
    } else this.pitch = THREE.MathUtils.clamp(this.pitch + look.pitch, -1.5, 1.5);
    if (this.pilotBoat && this.ctx.combat.alive && !this.ctx.combat.infected && !this.ctx.arena?.inside) {
      const seat = this.pilotBoat(dt);
      const delta = this.yaw - seat.yaw;
      this.yaw = seat.yaw + THREE.MathUtils.clamp(Math.atan2(Math.sin(delta), Math.cos(delta)), -Math.PI / 2, Math.PI / 2);
      this.restYaw = seat.yaw;
      this.restPose.groundPitch = 0;
      this.restPose.groundRoll = seat.roll;
      this.restPose.sitting = seat.standing ? 0 : 1;
      if (seat.standing) this.restBody?.hide();
      else this.drawRestBody(dt);
      this.body.vel.set(0, 0, 0);
      this.body.onGround = false;
      this.waterMode = 'dry';
      this.bobAmt = 0;
      this.syncCamera();
      return;
    }
    if (this.pilotBoat) {
      this.pilotBoat = undefined;
      this.restPose.sitting = 0;
      this.restBody?.hide();
    }
    if (!this.ctx.combat.alive) this.flying = false;
    else if (input.pressed('debugFly')) {
      if (this.ctx.arena?.inside)
        this.ctx.events.emit('toast', { text: '竞技场内无法飞行', seconds: 2 });
      else this.flying = !this.flying;
    }
    if (!input.held('jump')) this.waitForGliderRelease = false;
    this.landRecovery = Math.max(0, this.landRecovery - dt);
    this.knockT -= dt;
    this.slowT -= dt;
    this.punchAmt *= Math.exp(-dt * PUNCH_RETURN);

    const fx = -Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    let mx = 0;
    let mz = 0;
    if (input.held('forward')) mz += 1;
    if (input.held('back')) mz -= 1;
    if (input.held('right')) mx += 1;
    if (input.held('left')) mx -= 1;
    // forward (fx, fz); right is (-fz, fx)
    this.wish.set(fx * mz - fz * mx, 0, fz * mz + fx * mx);
    if (this.wish.lengthSq() > 1) this.wish.normalize();

    const p = this.position;
    const wet = !this.flying && this.ctx.combat.alive && p.y < WATER_LEVEL - 0.03;
    const depth = wet ? WATER_LEVEL - this.ctx.wilderness.heightAt(p.x, p.z) : 0;
    const wasSwimming = this.waterMode === 'swimming';
    const swim = p.y < WATER_LEVEL - 0.35 && this.canSwimAt(p.x, p.z, depth, wasSwimming);
    if (swim) this.startSwimming();
    else this.waterMode = wet && depth > 0 ? 'wading' : 'dry';
    const requested = this.ctx.state.observing || this.ctx.combat.infected ? null : input.pressed('lieDown') ? 'lying' : input.pressed('sit') ? 'sitting' : null;
    if (this.resting || requested) {
      const canStay =
        !this.ctx.arena?.inside &&
        this.ctx.combat.alive &&
        this.grounded &&
        !this.flying &&
        !this.dashing &&
        this.knockT <= 0 &&
        this.waterMode === 'dry' &&
        !input.held('jump') &&
        !input.held('forward') &&
        !input.held('back') &&
        !input.held('left') &&
        !input.held('right');
      if (!canStay) this.setRest(null);
      if (requested) {
        const settled = canStay && this.speed < 0.25;
          const onFurniture = settled && ((this.restAisle && this.resting === requested) || this.restOnFurniture(requested));
          if (onFurniture || (settled && this.canRest(requested))) this.setRest(requested);
          else this.ctx.events.emit('toast', { text: '停下后可在草地休息、在长凳前坐下，或在床边躺下' });
      }
    }
    this.updateRestView(dt);
    this.swimBlend = THREE.MathUtils.damp(this.swimBlend, swim ? 1 : 0, 8, dt);
    this.body.height = P.height - this.swimBlend * 0.65;
    const form = this.ctx.combat.infected ? this.ctx.state.infectedAt : null;
    const width = form ? Math.max(P.halfWidth, localInk.get(this.ctx)?.halfWidth ?? ENEMIES[inkForm(form.kills)].halfWidth) : P.halfWidth;
    if (width !== this.body.halfW) this.ctx.scenes.active.physics.resizeFootprint(this.body, width);
    this.body.groundStep = 0;
    const startX = p.x, startZ = p.z;
    const role = form ? inkPlayerModel(localInk.get(this.ctx)?.model ?? STARTING_INK_MODEL) : humanPlayerModel(this.look.character);
    const striking = !!role && (this.strikeUntil > this.ctx.state.clock || windups.has(this.ctx));
    const turnToWalk = !striking && this.grounded && !this.flying && !swim && !this.resting && !this.gettingUp &&
      !this.dashing && this.knockT <= 0 && this.ctx.combat.alive &&
      (this.ctx.state.observing || !!form || this.spectated) &&
      !input.held('use') && !input.held('secondary') && !input.pressed('skill');
    if (this.flying) {
      this.gliding = false;
      this.fly(dt);
    } else if (this.ctx.combat.alive) this.walk(dt, turnToWalk,
      striking && this.grounded && !swim ? combatStepSpeed(role.key, input.held('sprint')) : Infinity);
    this.groundSteps.advance(p.x - startX, p.z - startZ, dt, this.yaw, role?.key);
    // A fall can enter deep water during moveBody, after the initial depth check.
    if (this.waterMode === 'swimming') {
      if (!this.thirdPerson) this.walkYaw = this.yaw;
    } else if (!turnToWalk && this.grounded && dt > 0 && !this.resting && !this.dashing && this.knockT <= 0 && this.wish.lengthSq()) {
      const dx = p.x - startX, dz = p.z - startZ;
      if (Math.hypot(dx, dz) < 2) {
        const faceView = !form && role && !this.ctx.state.observing &&
          ((!mx && mz !== 0) || backpedaling(this.yaw, dx / dt, dz / dt));
        this.walkYaw = faceView ? this.yaw : walkHeading(this.walkYaw, dx / dt, dz / dt, dt);
      }
    } else if (!this.grounded || this.resting) this.walkYaw = this.yaw;
    if (this.flying || this.waterMode === 'swimming') this.stepOffset = 0;
    else {
      this.stepOffset =
        THREE.MathUtils.clamp(this.stepOffset - this.body.groundStep, -P.stepHeight, P.stepHeight) *
        Math.exp(-dt * STEP_RETURN);
    }
    if ((this.grounded || this.waterMode === 'wading') && this.waterMode !== 'swimming' &&
        !this.flying && !this.resting && !this.dashing && this.knockT <= 0 && this.ctx.combat.alive) {
      const cycle = P.walkCycleMetres[this.look.character === 'zhutang' ? 'zhutang' : 'yanzhou'];
      const side = this.footfalls.advance(Math.hypot(p.x - startX, p.z - startZ), dt, cycle, this.waterMode === 'wading');
      if (side !== null) this.ctx.events.emit('player:step', { side });
    }
    this.stepFeel(dt);
    const kicked = this.arms.update(dt, this.ctx.combat.infected || humanPlayerModel(this.look.character) ? 0 : this.swimBlend, this.body.vel, this.yaw, this.pitch);
    if (this.flying && !this.flightBody) {
      this.flightBody = new FlightBody();
    }
    this.flightBody?.update(dt, this.position, this.yaw, this.flying, this.ctx.combat.alive);
    this.drawRestBody(dt);
    this.syncCamera();
    if (kicked && this.waterMode === 'swimming') {
      const hands = this.arms.hands();
      for (const h of hands) h.y = WATER_LEVEL;
      this.ctx.events.emit('player:stroke', { hands, power: Math.min(1, this.speed / P.swimSpeed) });
    }
  }

  private startSwimming(): void {
    if (this.waterMode === 'swimming') return;
    this.waterMode = 'swimming';
    if (this.thirdPerson && this.knockT <= 0 && this.speed > 0.12) {
      this.walkYaw = Math.atan2(-this.body.vel.x, -this.body.vel.z);
    }
  }

  private canSwimAt(x: number, z: number, depth: number, alreadySwimming = false): boolean {
    if (depth < P.swimDepth - (alreadySwimming ? 0.25 : 0)) return false;
    const ground = this.ctx.wilderness.heightAt;
    const room = alreadySwimming ? 2 : 3;
    return (
      Math.max(ground(x - room, z), ground(x + room, z), ground(x, z - room), ground(x, z + room)) <
      WATER_LEVEL - 0.35
    );
  }

  private walk(dt: number, turnToWalk: boolean, attackPace: number): void {
    const { input } = this.ctx;
    const b = this.body;
    const swim = this.waterMode === 'swimming';
    const wade = this.waterMode === 'wading';
    const drag = wade ? THREE.MathUtils.clamp(1 - (WATER_LEVEL - b.pos.y) * 0.42, 0.52, 0.86) : 1;
    const ink = this.ctx.combat.infected ? this.ctx.state.infectedAt : null;
    const sprint = input.held('sprint');
    const inkOnTurf = !!ink && inInkTurf(this.ctx.state, this.ctx.wilderness, worldRef(this.ctx.scenes.active.ref), b.pos);
    const landSpeed = ink ? P.inkWalkSpeed : P.walkSpeed;
    const basePace = swim ? P.swimSpeed : landSpeed * drag;
    const inkSprint = inkOnTurf ? P.inkTurfSprintSpeed : P.inkSprintSpeed;
    const sprintFactor = ink ? inkSprint / P.inkWalkSpeed : swim ? 1.25 : P.sprintSpeed / P.walkSpeed;
    const pace = Math.min(attackPace, basePace * (sprint ? sprintFactor : 1));
    const speed = pace * (this.slowT > 0 ? this.slowFactor : 1);
    // while shoved the body slides with the push; the player can't steer against it
    // Ease through the first and last fraction of a step. Keep full braking
    // when coming out of a sprint, and leave swimming and knockback alone.
    const walking = !ink && !sprint && !swim && this.speed <= P.walkSpeed + 0.001;
    const groundAccel = walking ? (this.wish.lengthSq() ? P.walkAcceleration : P.walkBraking) : P.accelGround;
    const accel = this.knockT > 0 ? 0 : b.onGround ? groundAccel : P.accelAir;
    if (swim && this.thirdPerson && this.knockT <= 0) {
      // Steer the body independently of the camera. Coast through a turn, then
      // resume thrust as the swimmer faces the requested direction.
      const next = walkHeading(this.walkYaw, this.wish.x, this.wish.z, dt);
      const turn = 4 * Math.PI * dt;
      this.walkYaw += THREE.MathUtils.clamp(next - this.walkYaw, -turn, turn);
      const fx = -Math.sin(this.walkYaw), fz = -Math.cos(this.walkYaw);
      const thrust = speed * Math.max(0, this.wish.x * fx + this.wish.z * fz);
      const current = Math.min(speed, this.speed);
      const along = current + THREE.MathUtils.clamp(thrust - current, -accel * dt, accel * dt);
      b.vel.x = along * fx;
      b.vel.z = along * fz;
    } else {
      const tx = this.wish.x * speed;
      const tz = this.wish.z * speed;
      b.vel.x += THREE.MathUtils.clamp(tx - b.vel.x, -accel * dt, accel * dt);
      b.vel.z += THREE.MathUtils.clamp(tz - b.vel.z, -accel * dt, accel * dt);
    }
    if (turnToWalk) {
      // Turn before stepping. A sharp reversal plants the feet until the hips catch up.
      const vx = this.wish.x, vz = this.wish.z;
      this.walkYaw = walkHeading(this.walkYaw, vx, vz, dt);
      const fx = -Math.sin(this.walkYaw), fz = -Math.cos(this.walkYaw);
      const alignment = vx * fx + vz * fz;
      const along = this.wish.lengthSq() && alignment < 0.94 ? 0 : Math.max(0, b.vel.x * fx + b.vel.z * fz);
      b.vel.x = along * fx;
      b.vel.z = along * fz;
    }
    if (swim) {
      this.dashT = 0;
      this.gliding = false;
      this.flightDrop = false;
      this.landRecovery = 0;
      this.airJumps = 0;
      const buoyancy = THREE.MathUtils.clamp((WATER_LEVEL - P.swimBodyDepth - b.pos.y) * 5, -2.5, 3.5);
      b.vel.y = THREE.MathUtils.damp(Math.max(b.vel.y, -3), buoyancy, 9, dt);
      this.moveBody(dt);
      return;
    }
    if (ink) this.airJumps = 0;
    else if (b.onGround) this.airJumps = P.airJumps;
    const canJump = !ink || !!clips[localInk.get(this.ctx)?.model ?? STARTING_INK_MODEL].Jump;
    const pressed = input.pressed('jump') && canJump;
    if (this.jump.update(dt, b.onGround, pressed) && canJump) {
      b.vel.y = P.jumpSpeed * (ink ? P.inkJumpMultiplier : 1);
      this.ctx.events.emit('player:jump', { air: false });
    } else if (pressed && this.jump.airborne && this.airJumps > 0) {
      this.jump.consume();
      this.airJumps--;
      b.vel.y = P.jumpSpeed * 0.9;
      this.ctx.events.emit('player:jump', { air: true });
    }
    if (this.dashT > 0) {
      this.dashT -= dt;
      b.vel.x = this.dashVel.x;
      b.vel.z = this.dashVel.z;
    }
    b.vel.y = Math.max(-P.terminalFallSpeed, b.vel.y - P.gravity * dt);
    // paper plane: hold jump while falling to glide forward
    this.gliding =
      !this.ctx.arena?.inside &&
      !wade &&
      !b.onGround &&
      b.vel.y < 0 &&
      !this.waitForGliderRelease &&
      input.held('jump') &&
      !this.ctx.combat.infected && this.ctx.state.inventory.glider;
    if (this.gliding) {
      b.vel.y = Math.max(b.vel.y, -P.glideFall);
      const fx = -Math.sin(this.yaw) * P.glideSpeed;
      const fz = -Math.cos(this.yaw) * P.glideSpeed;
      b.vel.x += THREE.MathUtils.clamp(fx - b.vel.x, -P.accelAir * 2 * dt, P.accelAir * 2 * dt);
      b.vel.z += THREE.MathUtils.clamp(fz - b.vel.z, -P.accelAir * 2 * dt, P.accelAir * 2 * dt);
    }
    const down = -b.vel.y;
    const wasAboveWater = b.pos.y >= WATER_LEVEL - 0.03;
    this.moveBody(dt);
    this.finishFall(down, wasAboveWater);
    if (b.pos.y < -80) {
      const s = this.ctx.scenes.active.spawn();
      this.teleport(s.pos, s.yaw);
      this.ctx.events.emit('toast', { text: '掉出了世界，已送回出生点' });
    }
  }

  private finishFall(down: number, wasAboveWater: boolean): void {
    const b = this.body;
    const { x, y, z } = b.pos;
    const submerged = y < WATER_LEVEL - 0.03 && (b.onGround || wasAboveWater);
    const depth = submerged ? WATER_LEVEL - this.ctx.wilderness.heightAt(x, z) : 0;
    // A fast fall can cross the surface and hit the bed in the same physics frame.
    if (submerged && wasAboveWater && down > 4 && this.canSwimAt(x, z, depth)) {
      b.pos.y = WATER_LEVEL - TUNING.player.swimBodyDepth;
      b.vel.y = -2;
      b.onGround = false;
      this.startSwimming();
      this.flightDrop = false;
      this.landRecovery = 0;
      this.ctx.events.emit('player:land', { impact: Math.min(1, down / 20), water: true });
      return;
    }
    if (!b.onGround) return;
    const speed = -b.landVel;
    if (this.flightDrop || speed > P.fallSafeSpeed) this.landRecovery = LAND_RECOVERY;
    this.flightDrop = false;
    this.gliding = false;
    if (speed <= 4) return;
    this.footfalls.land();
    if (depth > 0) this.waterMode = 'wading';
    const impact = Math.min(1, speed / 20);
    this.dip = Math.max(this.dip, impact * P.landDip);
    // Pools are above sea level. Only the landing feedback uses their local
    // surface, so a shallow spring never starts the swimming controller.
    const surfaceY = depth === 0 ? springSurfaceAt(this.ctx, x, y, z) : undefined;
    this.ctx.events.emit('player:land', surfaceY === undefined
      ? { impact, water: depth > 0 }
      : { impact, water: true, surfaceY });
    if (speed > P.fallSafeSpeed) {
      // Impact energy grows with speed squared, above the safe landing threshold.
      const fraction = (speed ** 2 - P.fallSafeSpeed ** 2) / (P.fallSevereSpeed ** 2 - P.fallSafeSpeed ** 2);
      this.ctx.combat.damagePlayer(Math.ceil(TUNING.combat.playerHp * fraction), undefined, { fall: true });
    }
  }

  private fly(dt: number): void {
    if (dt <= 0) return;
    const { input } = this.ctx;
    const b = this.body;
    const surface = Math.max(this.ctx.wilderness.heightAt(b.pos.x, b.pos.z), WATER_LEVEL);
    const cruise = this.ctx.wilderness.planet ? THREE.MathUtils.smoothstep(b.pos.y - surface, 150, 1500) : 0;
    const multiplier = (input.held('sprint') ? 3 : 1) * (this.slowT > 0 ? this.slowFactor : 1);
    const speed = THREE.MathUtils.lerp(P.flySpeed, P.flyCruiseSpeed, cruise) * multiplier;
    const pushed = this.knockT > 0;
    if (!pushed) {
      // Smooth direction changes, including an about-face. Braking is faster than turning.
      const moving = this.wish.lengthSq() > 0;
      const turning = this.speed > 0.1 && b.vel.dot(this.wish) < this.speed * 0.99999;
      const response = !moving ? 22 : turning ? 12 : Infinity;
      b.vel.x = THREE.MathUtils.damp(b.vel.x, this.wish.x * speed, response, dt);
      b.vel.z = THREE.MathUtils.damp(b.vel.z, this.wish.z * speed, response, dt);
      if (!this.wish.lengthSq() && Math.hypot(b.vel.x, b.vel.z) < 0.01) b.vel.x = b.vel.z = 0;
    }
    const up = Number(input.held('jump')) - Number(input.held('crouch'));
    const verticalSpeed = up ? this.advanceLift(up, dt) * multiplier : speed;
    if (!up) this.liftSpeed = 0;
    // Flight steers without gravity. Use the same swept body as walking and gliding so fast
    // travel and vertical steering are both stopped by solid scenery.
    if (up) this.launchHeight = null;
    const landing = up < 0 && surface > WATER_LEVEL;
    const floor = landing ? surface - 0.05 : surface + 0.2;
    const ceiling = this.ctx.wilderness.planet ? surface + P.planetFlightHeight : Math.max(floor, P.flyCeiling);
    const clearance = Math.max(0, b.pos.y - surface);
    const vertical = landing ? -Math.min(verticalSpeed, 2 + 4 * clearance) : up * verticalSpeed;
    let targetY = THREE.MathUtils.clamp(b.pos.y + vertical * dt, floor, ceiling);
    if (this.launchHeight !== null) {
      targetY = THREE.MathUtils.clamp(THREE.MathUtils.damp(b.pos.y, this.launchHeight, 7, dt), floor, ceiling);
      if (Math.abs(targetY - this.launchHeight) < 0.015 || targetY === ceiling) this.launchHeight = null;
    }
    const descent = this.ctx.wilderness.planet && b.pos.y > ceiling && up >= 0 ? Math.min(verticalSpeed, 5) : verticalSpeed;
    b.vel.y = THREE.MathUtils.clamp((targetY - b.pos.y) / dt, -descent, verticalSpeed);
    this.moveBody(dt);
    if (up < 0 && b.onGround) {
      this.flying = false;
      this.flightDrop = false;
      b.onGround = true;
      return;
    }
    b.onGround = false;
  }

  /** Mean speed over this tick, including any time spent at cruise speed. */
  private advanceLift(direction: number, dt: number): number {
    const start = Math.sign(this.liftSpeed) === direction ? Math.abs(this.liftSpeed) : LIFT_START_SPEED;
    const acceleration = (P.flyCruiseSpeed - LIFT_START_SPEED) / LIFT_RAMP_SECONDS;
    const acceleratingTime = Math.min(dt, (P.flyCruiseSpeed - start) / acceleration);
    const end = Math.min(P.flyCruiseSpeed, start + acceleration * acceleratingTime);
    this.liftSpeed = direction * end;
    return end - 0.5 * (end - start) * (acceleratingTime / dt);
  }

  private moveBody(dt: number): void {
    const physics = this.ctx.scenes.active.physics;
    this.ctx.net?.avoidPlayers(this.body, dt);
    if (!this.ctx.state.observing && !this.ctx.arena?.inside) {
      for (const npc of npcBattles(this.ctx).people) {
        if (npc.alive && npc.physics === physics) {
          const { x, y, z } = npc.position;
          avoidPerson(this.body, x, y, z, P.height, dt);
        }
      }
    }
    // an instance is flat: none of the globe's scaling or seams
    const planet = this.ctx.scenes.active.ref.kind === 'arena' ? undefined : this.ctx.wilderness.planet;
    const { pos, vel } = this.body;
    const x = pos.x, z = pos.z;
    const scale = planet?.scaleAt(x, z) ?? 1;
    vel.x *= scale;
    vel.z *= scale;
    physics.moveBody(this.body, dt);
    vel.x /= scale;
    vel.z /= scale;
    if (planet && (pos.x !== x || pos.z !== z)) {
      const next = planet.advance(x, z, (pos.x - x) / scale, (pos.z - z) / scale);
      pos.x = next.x;
      pos.z = next.z;
      this.yaw += next.turn;
      this.walkYaw += next.turn;
      const c = Math.cos(next.turn), s = Math.sin(next.turn);
      for (const vector of [vel, this.dashVel]) {
        const east = vector.x;
        vector.x = c * east + s * vector.z;
        vector.z = c * vector.z - s * east;
      }
    }
  }

  /** Head bob from walking and the spring back from a landing dip (presentation only). */
  private stepFeel(dt: number): void {
    const walking = this.body.onGround && !this.flying && this.waterMode !== 'swimming';
    const pace = walking ? Math.min(1.6, this.speed / (this.ctx.combat.infected ? P.inkWalkSpeed : P.walkSpeed)) : 0;
    this.bobAmt = THREE.MathUtils.damp(this.bobAmt, pace, 10, dt);
    // about two steps a second at a walk, quicker at a run
    const cycle = P.walkCycleMetres[this.look.character === 'zhutang' ? 'zhutang' : 'yanzhou'];
    const frequency = this.ctx.combat.infected ? 5.5 : 2 * Math.PI * P.walkSpeed / cycle;
    this.bobPhase += dt * (frequency * Math.min(1, pace) + 3 * Math.max(0, pace - 1));
    this.dip *= Math.exp(-dt * 9);
  }

  private syncCamera(): void {
    const cam = this.ctx.renderer.camera;
    const head = this.arms.head;
    const { sitting, lying, groundPitch, groundRoll } = this.restPose;
    const resting = sitting + lying;
    const standing = 1 - resting;
    const ahead = REST_VIEW.sitting.ahead * sitting + REST_VIEW.lying.ahead * lying;
    const restHeight = REST_VIEW.sitting.height * sitting + REST_VIEW.lying.height * lying;
    this.restFrame.set(groundPitch * resting, this.restYaw, groundRoll * resting);
    this.restEyeOffset.set(0, restHeight, -ahead).applyEuler(this.restFrame);
    // The aim origin follows the stair-smoothed view, so each shot still matches
    // the crosshair. The collision body stays on the real tread throughout.
    this.eye.copy(this.body.pos).add(this.restEyeOffset);
    this.eye.y += P.eyeHeight * standing + this.stepOffset - this.swimBlend * 0.74;
    const ink = localInk.get(this.ctx);
    if (ink?.view && this.ctx.combat.infected) {
      // Swimming already places the eye just above the surface. Fade out the
      // standing model's eye offset so a shorter model cannot submerge the camera.
      const blend = ink.camera * standing * (1 - this.swimBlend);
      this.eye.y += (ink.view.height - P.eyeHeight) * blend;
      const direction = this.restEyeOffset.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
      const ahead = this.ctx.scenes.active.physics.cameraTravel(this.eye, direction, ink.view.forward * blend, cam.near);
      this.eye.addScaledVector(direction, ahead);
    }
    if (!this.ctx.combat.infected) this.restBody?.adjustEye(this.eye, this.restYaw, this.restPose);
    if (lying > 0)
      this.eye.y = Math.max(
        this.eye.y,
        this.ctx.wilderness.heightAt(this.eye.x, this.eye.z) + cam.near + 0.08,
      );
    // the stroke rocks the head: up to breathe, on with the kick (presentation only, like shake)
    const surge = this.speed > 0.3 ? (head.surge * this.swimBlend) / this.speed : 0;
    // walking: the head rises and falls with each step and sways a little; a landing dips it.
    // Only the camera moves. The aim origin stays put.
    const bob = this.bobAmt * P.bob;
    const sway = Math.cos(this.bobPhase) * bob * 0.5;
    // Smooth C∞ cosine wave at 2× step frequency (replaces |sin| which had a sharp V-cusp at footfall).
    const liftBob = -0.5 * Math.cos(this.bobPhase * 2) * bob;
    if (this.hasPrevCam) this.prevCamPos.copy(this.currCamPos);
    this.currCamPos.set(
      this.eye.x + this.body.vel.x * surge + Math.cos(this.yaw) * sway,
      this.eye.y +
        head.lift * this.swimBlend + 0.14 * this.cheerLift() +
        liftBob -
        this.dip,
      this.eye.z + this.body.vel.z * surge - Math.sin(this.yaw) * sway,
    );
    if (this.flightBody) {
      this.flightBody.cameraOffset(this.flightEyeOffset, this.yaw, this.pitch);
      this.currCamPos.add(this.flightEyeOffset);
    }
    if (!this.hasPrevCam) {
      this.prevCamPos.copy(this.currCamPos);
      this.hasPrevCam = true;
    }
    cam.position.copy(this.currCamPos);
    // a little shake decays quickly; it never touches the aim the player sees in yaw/pitch
    this.shakeAmt = Math.max(0, this.shakeAmt - 1 / 30);
    const s = this.shakeAmt * this.shakeAmt * 0.04;
    const minPitch =
      -1.5 * standing + REST_VIEW.sitting.minPitch * sitting + REST_VIEW.lying.minPitch * lying;
    const maxPitch = 1.5 * standing + REST_VIEW.sitting.maxPitch * sitting + REST_VIEW.lying.maxPitch * lying;
    cam.rotation.set(
      THREE.MathUtils.clamp(this.pitch + this.restTilt, minPitch, maxPitch) +
        this.punchAmt +
        head.nod * this.swimBlend +
        (Math.random() - 0.5) * s,
      this.yaw + (Math.random() - 0.5) * s,
      head.roll * this.swimBlend + this.restRoll,
      'YXZ',
    );
    this.forward.set(0, 0, -1).applyQuaternion(cam.quaternion);
    cam.updateMatrixWorld();
  }

  /** Render-time camera interpolation between fixed simulation steps to eliminate cadence jitter. */
  interpolate(alpha: number): void {
    if (!this.hasPrevCam) return;
    const cam = this.ctx.renderer.camera;
    cam.position.lerpVectors(this.prevCamPos, this.currCamPos, alpha);
    cam.updateMatrixWorld();
  }

  /** Use the chosen character for the first-person body and hands. */
  get currentLook(): Look { return this.look; }

  private cheerLift(): number {
    const remaining = this.cheerUntil - this.ctx.state.clock;
    if (remaining <= 0 || remaining > 1.2 || !this.grounded || this.resting ||
        this.pilotBoat || this.flying || !this.ctx.combat.alive || this.ctx.combat.infected) return 0;
    return Math.sin(remaining * Math.PI / 0.6) ** 2;
  }

  setLook(look: Look): void {
    if (!humanPlayerModel(look.character)) look = { ...look, character: 'yanzhou' };
    this.look = look;
    this.arms.setLook(look);
    this.walkArms.setLook(look);
  }

  /** Runs after the tool belt so switching/swimming never draws two sets of hands. */
  updateHands(dt: number, held: InHand): void {
    this.nativeArms.begin();
    let armsReady = false;
    const native = humanPlayerModel(this.look.character);
    if (native && !this.ctx.state.observing && !this.ctx.combat.infected && !localInk.get(this.ctx)?.changing
        && this.ctx.combat.alive && !this.pilotBoat && !this.resting && !this.gettingUp) {
      const now = this.ctx.state.clock;
      armsReady = this.nativeArms.draw(this.look, { x: 0, y: 0, z: 0, yaw: 0,
        stride: Math.min(1.7, this.speed / P.walkSpeed), groundSpeed: this.speed, hurt: Math.max(0, this.hurtUntil - now), dying: -1, t: now,
        pitch: 0, walk: 0, air: !this.grounded, verticalSpeed: this.body.vel.y, glide: this.gliding || this.flying,
        swim: this.waterMode === 'swimming', held: held.item, aim: Number(held.aiming), prep: windups.get(this.ctx),
        action: this.strikeUntil > now ? { kind: 'attack', variant: this.strikeVariant, t: 1 - (this.strikeUntil - now) / this.strikeDuration } : null });
    }
    this.nativeArms.end();
    const brace = this.falling
      ? this.grounded
        ? 0.25 + 0.45 * (this.landRecovery / LAND_RECOVERY)
        : THREE.MathUtils.clamp(0.5 - this.body.vel.y / 55, 0.5, 1)
      : 0;
    this.walkArms.update(
      dt,
      this,
      held,
      !armsReady && !this.ctx.state.observing && this.ctx.combat.alive && !this.pilotBoat && !this.ctx.combat.infected && !localInk.get(this.ctx)?.changing && this.swimBlend <= 0.025 && !this.resting && !this.gettingUp,
      brace,
      this.cheerLift(),
    );
  }

  dispose(): void {
    shared.uRestArea.value.w = 0;
    this.releaseCheer();
    this.nativeArms.dispose();
    this.releaseStrike();
    this.releaseHurt();
    this.releaseSkill();
    this.restBody?.dispose();
    this.arms.dispose();
    this.walkArms.dispose();
  }
}
