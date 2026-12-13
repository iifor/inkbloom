import { Euler, MathUtils, Quaternion, type Object3D, type Vector3 } from 'three';
import type { GameContext } from '@/game/types';
import { shared } from '@/engine/render/ink-material';

const { clamp, damp, smoothstep } = MathUtils;
function pulse(age: number, peak: number, end: number): number {
  return smoothstep(age, 0, peak) * (1 - smoothstep(age, peak, end));
}

/** Local, additive animation. All offsets are evaluated from the authored pose each tick. */
export class PlayerResponse {
  private readonly release: (() => void)[];
  private readonly angle = new Euler();
  private readonly rotation = new Quaternion();
  private reachAge = Infinity;
  private talkAge = Infinity;
  private landAge = Infinity;
  private jumpAge = Infinity;
  private hitAge = Infinity;
  private cheerAge = Infinity;
  private impact = 0;
  private force = 0;
  private side = 0;
  private hand = 1;
  private rightReach = 0;
  private leftReach = 0;
  private rightGrip = 0;
  private leftGrip = 0;
  private previousYaw?: number;
  private turn = 0;
  private trail = 0;
  private lean = 0;
  private bank = 0;
  private previousSpeed = 0;
  private wind = 0;
  private reach = 0;
  private nod = 0;
  private brace = 0;
  private crouch = 0;
  private recoil = 0;
  private lift = 0;
  private enabled = false;
  private wet = 0;
  joy = 0;
  pain = 0;

  constructor(private readonly ctx: GameContext) {
    this.release = [
      ctx.events.on('interaction:activated', ({ key }) => {
        if (key === 'talk') this.talkAge = 0;
        else {
          this.hand = key === 'secondary' ? -1 : 1;
          const lead = this.hand > 0 ? this.rightReach : this.leftReach;
          this.reachAge = lead > 0.5 ? 0.105 : 0;
        }
      }),
      ctx.events.on('player:cheer', () => { this.cheerAge = 0; }),
      ctx.events.on('player:jump', () => { this.jumpAge = 0; this.landAge = Infinity; }),
      ctx.events.on('player:land', ({ impact, water }) => {
        this.jumpAge = Infinity;
        this.impact = water ? 0 : clamp(impact, 0, 1);
        this.landAge = 0;
      }),
      ctx.events.on('player:hurt', ({ amount, absorbed, from, fall }) => {
        if (fall || !(amount > 0 || absorbed > 0)) return;
        this.force = clamp(0.22 + amount * 0.035 + absorbed * 0.006, 0, 1);
        this.hitAge = 0;
        this.reachAge = this.talkAge = this.cheerAge = Infinity;
        const { position, yaw } = ctx.player;
        const x = from ? from.x - position.x : 0, z = from ? from.z - position.z : 0;
        this.side = (x * Math.cos(yaw) - z * Math.sin(yaw)) / Math.max(0.01, Math.hypot(x, z));
      }),
    ];
  }

  update(dt: number, busy: boolean, heading?: number): void {
    const { player, combat, interactions } = this.ctx;
    const { yaw, speed, grounded, flying, gliding } = player;
    const swim = player.waterMode === 'swimming';
    this.enabled = combat.alive && !player.resting && !player.gettingUp && !player.pilotBoat;
    const free = this.enabled && grounded && !busy && !swim && !flying && !gliding;
    const step = clamp(dt, 0, 0.1);
    this.reachAge += step;
    this.talkAge += step;
    this.jumpAge += step;
    this.landAge += step;
    this.hitAge += step;
    this.cheerAge += step;
    const hold = interactions?.holdProgress ?? 0;
    if (hold || !free) this.reachAge = Infinity;
    if (hold) this.hand = interactions.holdKey === 'secondary' ? -1 : 1;
    // Each arm releases independently when switching between the primary and secondary interaction.
    const pressing = hold > 0 ? 0.56 + 0.35 * hold : pulse(this.reachAge, 0.105, 0.43);
    const closing = 0.46 * pulse(this.reachAge - 0.07, 0.095, 0.31) + hold * 0.22;
    this.rightReach = damp(this.rightReach, free && this.hand > 0 ? pressing : 0, 24, step);
    this.leftReach = damp(this.leftReach, free && this.hand < 0 ? pressing : 0, 24, step);
    this.rightGrip = damp(this.rightGrip, free && this.hand > 0 ? closing : 0, 30, step);
    this.leftGrip = damp(this.leftGrip, free && this.hand < 0 ? closing : 0, 30, step);
    this.reach = this.rightReach + this.leftReach;
    this.nod = free ? pulse(this.talkAge, 0.15, 0.44) - 0.14 * pulse(this.talkAge - 0.36, 0.09, 0.28) : 0;
    this.pain = this.enabled ? this.force * pulse(this.hitAge, 0.065, 0.46) : 0;
    this.joy = this.enabled ? Math.max(pulse(this.talkAge, 0.16, 0.85) * 0.78, pulse(this.cheerAge, 0.18, 1.15)) : 0;
    this.recoil = free ? this.pain : 0;
    this.brace = free ? this.impact * pulse(this.landAge, 0.085, 0.34) : 0;
    this.crouch = (this.brace * 0.47 + this.reach * 0.17 + this.recoil * 0.17) *
      (1 - 0.8 * smoothstep(speed, 0.25, 3));
    this.lift = pulse(this.jumpAge, 0.11, 0.33) - this.brace;

    // Apparent lateral wind lags a change of heading. The tips respond after the roots.
    const facing = heading ?? yaw;
    const delta = facing - (this.previousYaw ?? facing);
    this.previousYaw = facing;
    const angular = step ? Math.atan2(Math.sin(delta), Math.cos(delta)) / step : 0;
    this.turn = damp(this.turn, clamp(angular * 0.14, -1, 1), 12, step);
    this.trail = damp(this.trail, this.turn, 7, step);
    // Let the chest lead acceleration and settle over the feet on braking.
    // The neck counters the bank, keeping the eyes close to the horizon.
    const drive = free && !combat.infected && !this.recoil;
    const accel = step > 0 ? (speed - this.previousSpeed) / step : 0;
    this.previousSpeed = speed;
    this.lean = damp(this.lean, drive ? clamp(accel * 0.004, -0.086, 0.098) : 0, 15, step);
    this.bank = damp(this.bank, drive ? this.turn * smoothstep(speed, 0.16, 4.5) : 0, 17, step);
    const breeze = shared.uWind.value;
    const cross = (breeze.x * Math.cos(yaw) - breeze.y * Math.sin(yaw)) / (4 + breeze.length());
    this.wind = damp(this.wind, cross, 5, step);
    this.wet = damp(this.wet, swim ? 1 : shared.uCharacterRain.value, swim ? 5 : 0.25, step);
  }

  offset(node: Object3D, position: Vector3, quaternion: Quaternion): void {
    if (!this.enabled) return;
    let x = 0, y = 0, z = 0;
    const { reach, nod, brace, recoil, crouch, side, lift } = this;
    const name = node.name;
    switch (name) {
      case 'Body':
        // Keep the independent foot targets fixed as the two leg segments fold.
        position.y -= 1.64 * (1 - Math.cos(crouch));
        return;
      case 'UpperLeg_L': case 'UpperLeg_R': x = -crouch; break;
      case 'LowerLeg_L': case 'LowerLeg_R': x = 2 * crouch; break;
      case 'Torso':
        x = 0.44 * this.lean;
        z = -0.069 * this.bank;
        break;
      case 'Abdomen': case 'Chest':
        x = 0.21 * reach + 0.21 * brace - 0.17 * recoil + 0.04 * nod;
        z = -0.15 * side * recoil;
        if (name === 'Abdomen') {
          x += 0.56 * this.lean;
          z -= 0.082 * this.bank;
        }
        break;
      case 'Shoulder_R': case 'Shoulder_L': {
        const sign = name === 'Shoulder_R' ? 1 : -1;
        const lead = sign > 0 ? this.rightReach : this.leftReach;
        x = -1.27 * lead + 0.12 * (reach - lead) - 0.22 * brace;
        z = -sign * (0.11 * reach + 0.22 * brace + 0.16 * recoil);
        break;
      }
      case 'Neck':
        x = 0.16 * nod + 0.09 * brace - 0.12 * recoil - 0.68 * this.lean;
        z = 0.085 * this.bank;
        y = 0.08 * (this.rightReach - this.leftReach);
        break;
      case 'Head':
        x = 0.11 * nod - 0.1 * reach + 0.12 * recoil;
        z = 0.06 * nod - 0.09 * side * recoil;
        break;
      case 'EarL': case 'EarR':
        x = 0.32 * recoil - 0.19 * reach + 0.13 * lift;
        z = (name === 'EarL' ? -1 : 1) * (0.23 * nod + 0.26 * recoil);
        break;
      default: {
        if (name.includes('Finger')) {
          const grip = name.endsWith('_R') ? this.rightGrip : -this.leftGrip;
          if (Math.abs(grip) < 0.001) return;
          // The thumb opposes the fingers. Keep less curl in the fingertip.
          if (name.startsWith('Thumb')) y = -grip * 0.32;
          else z = grip * (name.includes('3_') ? 0.58 : 0.94);
          quaternion.multiply(this.rotation.setFromEuler(this.angle.set(0, y, z)));
          return;
        }
        const spring = node.userData.inkSpring;
        if (!spring && !name.startsWith('Tail')) return;
        const level = spring?.level ?? Number(name.slice(-1));
        const lag = level ? this.trail : this.turn;
        const drift = (lag + 0.52 * this.wind) * (1 - 0.52 * this.wet);
        switch (spring?.role) {
          case 'Lock': case 'Panel':
            x = 0.075 * lift - 0.016 * this.wet;
            z = 0.082 * drift;
            break;
          case 'Silk': case 'Streamer':
            y = -0.17 * drift;
            z = 0.16 * lift + 0.054 * drift;
            break;
          case 'Bangs': case 'Nape': case 'Crest':
            z = 0.085 * drift;
            x = 0.063 * lift;
            break;
          case 'Charm': case 'Pendant': case 'Bow':
            z = 0.18 * drift;
            x = 0.14 * lift + 0.085 * nod;
            break;
          case undefined:
            y = -0.088 * lag;
            x = 0.061 * lift + 0.038 * reach;
            break;
          default: return;
        }
      }
    }
    if (x || y || z) quaternion.premultiply(this.rotation.setFromEuler(this.angle.set(x, y, z)));
  }

  dispose(): void {
    for (const off of this.release) off();
  }
}
