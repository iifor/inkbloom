import { Object3D, Vector3 } from 'three';
import type { ModelKey } from '@/content/role-combat';
import type { GameContext } from '@/game/types';

// Pose, shoulder camera and reticle converge at the same point on the attack ray.
const samples = new WeakMap<GameContext, {
  time: number; range: number; physics: GameContext['scenes']['active']['physics']; infected: boolean;
  eye: Vector3; forward: Vector3; point: Vector3;
}>();

const sockets = new WeakMap<GameContext, { model: ModelKey; node: Object3D; time: number }>();
export function recordReleaseSocket(ctx: GameContext, model: ModelKey, node: Object3D): void {
  const previous = sockets.get(ctx);
  if (previous?.node === node && previous.model === model) previous.time = ctx.state.clock;
  else sockets.set(ctx, { model, node, time: ctx.state.clock });
}

export function roleReleasePoint(ctx: GameContext, model: ModelKey): Vector3 | undefined {
  const socket = sockets.get(ctx);
  if (socket?.model !== model || Math.abs(ctx.state.clock - socket.time) > 0.15) return;
  return socket.node.getWorldPosition(new Vector3());
}

export function playerAimPoint(ctx: GameContext, shotRange?: number): Vector3 {
  const { eye, forward } = ctx.player;
  const physics = ctx.scenes.active.physics, infected = !!ctx.combat.infected;
  let sample = samples.get(ctx);
  if (!sample) {
    sample = { time: NaN, range: 45, physics, infected, eye: new Vector3(), forward: new Vector3(), point: new Vector3() };
    samples.set(ctx, sample);
  }
  // The follow camera renders the sight line chosen by the active pose in this tick.
  const range = shotRange ?? (sample.time === ctx.state.clock && sample.infected === infected ? sample.range : 45);
  if (sample.time !== ctx.state.clock || sample.range !== range || sample.physics !== physics || sample.infected !== infected ||
      !sample.eye.equals(eye) || !sample.forward.equals(forward)) {
    sample.time = ctx.state.clock;
    sample.range = range;
    sample.physics = physics;
    sample.infected = infected;
    sample.eye.copy(eye);
    sample.forward.copy(forward);
    sample.point.copy(eye).addScaledVector(forward, ctx.combat.aimDistance(eye, forward, range));
  }
  return sample.point;
}
