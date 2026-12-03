import * as THREE from 'three';
import { TUNING } from '@/content/tuning';
import { makeInkMaterial, NO_SHADOW_LAYER } from '@/engine/render/ink-material';
import type { GameContext, System } from '@/game/types';
import { localInk } from '@/systems/figures/ink-transition';
import { FlightMotion } from '@/systems/figures/flight-motion';
import { swimPoseY } from '@/systems/figures/player-swim';
import { ACTION_SECONDS, PlayerFigures } from '@/systems/figures/player-figure';
import type { Gesture, HeldItem } from '@/world/net/protocol';
import type { ToolBelt } from '@/systems/tools/tool';
import type { PlayerSystem } from './player';

export class PlayerSpectator implements System {
  readonly id = 'player-spectator';
  private readonly camera: THREE.PerspectiveCamera;
  private readonly focus = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private readonly root = new THREE.Group();
  private readonly material = makeInkMaterial({ cloth: true });
  private readonly figures = new PlayerFigures(this.root, this.material);
  private readonly flight = new FlightMotion();
  private readonly release: (() => void)[];
  private yaw: number | null = null;
  private orbit = 0.33;
  private elevation = 0.33;
  private zoom = 5.5;
  private distance = 5.5;
  private walk = 0;
  private lastFeet?: THREE.Vector3;
  private gaitYaw?: number;
  private dying = -1;
  private gesture: { kind: Gesture; item: HeldItem; elapsed: number; duration: number } | null = null;

  constructor(
    private readonly ctx: GameContext,
    private readonly player: PlayerSystem,
    private readonly belt: ToolBelt,
    canvas: HTMLCanvasElement,
    signal: AbortSignal,
  ) {
    const eye = ctx.renderer.camera;
    this.camera = new THREE.PerspectiveCamera(62, eye.aspect, eye.near, eye.far);
    this.camera.layers.enable(NO_SHADOW_LAYER);
    this.root.name = 'spectated-player';
    this.root.visible = false;
    ctx.renderer.scene.add(this.root);
    this.release = [
      ctx.events.on('weapon:fired', () => this.animate('attack')),
      ctx.events.on('weapon:skill', () => this.animate('skill')),
    ];
    let pointer: { id: number; x: number; y: number } | null = null;
    canvas.addEventListener(
      'pointerdown',
      (event) => {
        if (event.button !== 0 || pointer) return;
        pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
        canvas.setPointerCapture(event.pointerId);
      },
      { signal },
    );
    canvas.addEventListener(
      'pointermove',
      (event) => {
        if (pointer?.id !== event.pointerId) return;
        this.orbit -= (event.clientX - pointer.x) * 0.007;
        this.elevation = THREE.MathUtils.clamp(
          this.elevation + (event.clientY - pointer.y) * 0.006,
          0.12,
          1.15,
        );
        pointer.x = event.clientX;
        pointer.y = event.clientY;
      },
      { signal },
    );
    canvas.addEventListener(
      'lostpointercapture',
      () => {
        pointer = null;
      },
      { signal },
    );
    canvas.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        this.zoom = THREE.MathUtils.clamp(this.zoom + Math.sign(event.deltaY) * 0.6, 2.7, 11);
      },
      { signal, passive: false },
    );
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
    const transition = localInk.get(ctx);
    const yaw = rest?.yaw ?? player.yaw;
    const heading = this.yaw ?? yaw;
    this.yaw =
      heading + Math.atan2(Math.sin(yaw - heading), Math.cos(yaw - heading)) * (1 - Math.exp(-8 * dt));
    const angle = this.yaw + this.orbit;
    const reach = Math.cos(this.elevation);
    this.direction.set(Math.sin(angle) * reach, Math.sin(this.elevation), Math.cos(angle) * reach);
    this.focus.copy(player.position);
    const height = combat.infected ? (transition?.height ?? 1.8) : player.body.height;
    this.focus.y += Math.max(0.48, height * 0.78 - (rest?.sitting ?? 0) * 0.42 - (rest?.lying ?? 0) * 0.88);
    const halfHeight = this.camera.near * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const clearance = Math.hypot(this.camera.near, halfHeight, halfHeight * this.camera.aspect) + 0.05;
    const travel = physics.cameraTravel(this.focus, this.direction, this.zoom, clearance);
    this.distance = Math.min(travel, THREE.MathUtils.damp(this.distance, travel, 9, dt));
    this.camera.position.copy(this.focus).addScaledVector(this.direction, Math.max(0.02, this.distance));
    this.camera.lookAt(this.focus);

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
      if (this.gesture && (this.gesture.elapsed += dt) >= this.gesture.duration) this.gesture = null;
      const action = this.gesture;
      if (swim || player.flying || player.gliding || hands.aiming || hands.painting || action)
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
        walk: this.walk,
        stride: swim ? 0 : stride,
        air: !player.grounded && !swim,
        glide: player.gliding,
        flight: this.flight,
        swim,
        hurt: 0,
        dying: this.dying,
        t: state.clock,
        held: action?.item ?? hands.item,
        aim: Number(hands.aiming),
        paint: Number(hands.painting),
        action: action && { kind: action.kind, t: action.elapsed / action.duration },
      });
    } else this.lastFeet = undefined;
    this.figures.end();
  }

  render(): void {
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
