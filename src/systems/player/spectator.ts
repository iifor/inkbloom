import * as THREE from 'three';
import { ENEMIES, enemyIndex } from '@/content/enemies';
import { TUNING } from '@/content/tuning';
import { makeInkMaterial, NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import type { GameContext, System } from '@/game/types';
import { localInk } from '@/systems/figures/ink-transition';
import { FlightMotion } from '@/systems/figures/flight-motion';
import { strokeEmitter, swimPoseY } from '@/systems/figures/player-swim';
import { ACTION_SECONDS, PlayerFigures } from '@/systems/figures/player-figure';
import { windups } from '@/systems/tools/role-trigger';
import type { Gesture, HeldItem } from '@/world/net/protocol';
import type { ToolBelt } from '@/systems/tools/tool';
import type { PlayerSystem } from './player';
import { followOffset, playerAimPoint, recordReleaseSocket } from './aim-point';
import { humanPlayerModel } from '@/content/player-model-roster';
import { roleMove } from '@/content/role-combat';

export class PlayerFollowView implements System {
  readonly id = 'player-follow-view';
  readonly camera: THREE.PerspectiveCamera;
  readonly head = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private readonly root = new THREE.Group();
  private readonly material = makeInkMaterial({ cloth: true });
  private readonly figures = new PlayerFigures(this.root, this.material);
  private readonly flight = new FlightMotion();
  private readonly release: (() => void)[];
  private distance = 4;
  private swimCamera = 0;
  private lastFrame = 0;
  private walk = 0;
  private lastFeet?: THREE.Vector3;
  private gaitYaw?: number;
  private readonly onStroke: ReturnType<typeof strokeEmitter>;
  private dying = -1;
  private gesture: { kind: Gesture; variant?: import('@/content/role-combat').MoveVariant; item: HeldItem | null; elapsed: number; duration: number } | null = null;

  constructor(
    private readonly ctx: GameContext,
    private readonly player: PlayerSystem,
    private readonly belt: ToolBelt,
  ) {
    const eye = ctx.renderer.camera;
    this.camera = new THREE.PerspectiveCamera(62, eye.aspect, eye.near, eye.far);
    this.camera.layers.enable(NO_SHADOW_LAYER);
    this.root.name = 'local-player-body';
    this.root.visible = false;
    ctx.renderer.scene.add(this.root);
    this.onStroke = strokeEmitter(ctx);
    this.release = [
      ctx.events.on('player:attack', ({role, seconds, variant}) => {
        if (role) this.gesture = { kind: 'attack', variant, item: null, elapsed: 0, duration: seconds };
      }),
      ctx.events.on('weapon:fired', () => this.animate('attack')),
      ctx.events.on('weapon:skill', () => this.animate('skill')),
    ];
  }

  private animate(kind: Gesture): void {
    const { item } = this.belt.inHand();
    const duration = item && ACTION_SECONDS[item]?.[kind];
    if (item && duration) this.gesture = { kind, item, duration, elapsed: 0 };
  }

  update(dt: number): void {
    const { ctx, player } = this;
    const { state, combat } = ctx;
    const physics = ctx.scenes.active.physics;
    const rest = player.restMotion;
    this.swimCamera = THREE.MathUtils.damp(this.swimCamera, player.waterMode === 'swimming' ? 1 : 0, 10, dt);
    const transition = localInk.get(ctx);
    const yaw = rest?.yaw ?? player.yaw;
    // The existing local bodies handle infection, standing aside and getting in and out of a rest pose.
    this.figures.begin();
    if (
      !state.observing &&
      !combat.infected &&
      !transition?.changing &&
      !player.resting &&
      !player.gettingUp &&
      !player.pilotBoat
    ) {
      const hands = this.belt.inHand();
      const dx = this.lastFeet ? player.position.x - this.lastFeet.x : 0;
      const dz = this.lastFeet ? player.position.z - this.lastFeet.z : 0;
      const distanceWalked = Math.hypot(dx, dz);
      const speed = dt > 0 && distanceWalked < 2 ? distanceWalked / dt : 0;
      this.lastFeet ??= new THREE.Vector3();
      this.lastFeet.copy(player.position);
      const stride = Math.min(1.7, speed / TUNING.player.walkSpeed);
      const swim = player.waterMode === 'swimming';
      this.walk += dt * (swim ? TUNING.player.swimStrokeRate : 6 * Math.min(1.5, stride));
      this.flight.update(dt, player.flying, yaw, player.speed, player.body.vel.y);
      this.dying = combat.alive ? -1 : Math.min(1, Math.max(0, this.dying) + dt / 1.2);
      if (swim || (this.gesture && (this.gesture.elapsed += dt) >= this.gesture.duration)) this.gesture = null;
      const action = this.gesture;
      const role = (action || hands.aiming) && humanPlayerModel(player.currentLook.character);
      const prep = windups.get(ctx);
      const move = role && !hands.item ? roleMove(role.key, prep?.variant ?? action?.variant) : undefined;
      if (swim) this.gaitYaw = player.walkYaw;
      else if (player.flying || player.gliding || hands.aiming || hands.painting || action)
        this.gaitYaw = yaw;
      else if (speed > 0.12)
        this.gaitYaw = Math.atan2(-dx, -dz);
      else this.gaitYaw = player.walkYaw;
      this.figures.draw(player.currentLook, {
        ...player.position,
        y: swimPoseY(player.position.y, swim),
        ground: physics.ground ?? undefined,
        yaw: this.gaitYaw,
        pitch: player.pitch,
        aimTarget: action || hands.aiming ? playerAimPoint(ctx, move?.kind === 'ranged' ? move.range : 45) : undefined,
        releaseSocket: role ? (node, drawHand) => recordReleaseSocket(ctx, role.key, node, drawHand) : undefined,
        walk: this.walk,
        groundSteps: player.groundSteps,
        stride,
        air: !player.grounded && !swim,
        glide: player.gliding,
        flight: this.flight,
        swim,
        onStroke: this.onStroke,
        hurt: 0,
        dying: this.dying,
        t: state.clock,
        held: action?.item ?? hands.item,
        aim: Number(hands.aiming), prep,
        paint: Number(hands.painting),
        action: action && { kind: action.kind, variant: action.variant, t: action.elapsed / action.duration },
      }, this.head);
      this.head.y += 0.4;
    } else {
      this.lastFeet = undefined;
      if (!combat.infected && (rest || player.pilotBoat) && player.restHead) {
        this.head.copy(player.restHead);
        this.head.y += 0.4;
      } else {
        this.head.copy(player.position);
        this.head.y += (combat.infected && transition
          ? ENEMIES[enemyIndex(transition.model)]!.height : TUNING.player.height) + 0.35;
      }
    }
    this.figures.end();
  }

  render(): void {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    const { renderer, scenes } = this.ctx;
    const eye = renderer.camera;
    const camera = this.camera;
    if (camera.aspect !== eye.aspect || camera.fov !== eye.fov || camera.near !== eye.near) {
      camera.aspect = eye.aspect;
      camera.fov = eye.fov;
      camera.near = eye.near;
      camera.updateProjectionMatrix();
    }
    // Follow the interpolated eye; game interactions continue to originate at the actor.
    const physics = scenes.active.physics;
    const model = this.ctx.combat.infected ? localInk.get(this.ctx)?.model : this.player.currentLook?.character;
    // The over-shoulder offset makes a straight crawl look diagonal. Ease the
    // view onto the swimmer's centre line, leaving some room for the wake.
    followOffset(this.direction, model);
    this.direction.x *= 1 - this.swimCamera;
    this.direction.z += 0.45 * this.swimCamera;
    this.direction.applyQuaternion(eye.quaternion);
    const reach = this.direction.length();
    this.direction.divideScalar(reach);
    const halfHeight = camera.near * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const clearance = Math.hypot(camera.near, halfHeight, halfHeight * camera.aspect) + 0.05;
    const travel = physics.cameraTravel(eye.position, this.direction, reach, clearance);
    this.distance = Math.min(travel, THREE.MathUtils.damp(this.distance, travel, 9, dt));
    camera.position.copy(eye.position).addScaledVector(this.direction, this.distance);
    camera.lookAt(playerAimPoint(this.ctx));
    this.root.visible = true;
    try {
      this.ctx.renderer.renderFrame(this.player.position, this.camera);
    } finally {
      this.root.visible = false;
    }
  }

  dispose(): void {
    for (const release of this.release) release();
    this.root.removeFromParent();
    this.figures.dispose();
    this.material.dispose();
  }
}
