import { PerspectiveCamera, Scene, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import { defaultLook } from '@/content/characters';
import { PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { ROLE_ATTACKS } from '@/content/role-combat';
import { PlayerFigures } from '@/systems/figures/player-figure';
import { PlayerSystem } from '@/systems/player/player';
import { PlayerFollowView } from '@/systems/player/spectator';
import type { ToolBelt } from '@/systems/tools/tool';
import { WATER_LEVEL } from '@/world/wilderness/water-level';
import { headless } from './support/headless';

it.each(PLAYER_MODEL_ROSTER.human)('$name keeps facing the reticle through backsteps, repeated strikes and recovery', hero => {
  const { ctx, physics, held, run } = headless();
  const heightAt = () => WATER_LEVEL + 3;
  physics.ground = heightAt;
  Object.assign(ctx, {
    wilderness: { heightAt, entrancesNear: () => [] },
    renderer: { camera: new PerspectiveCamera(), scene: new Scene() },
  });
  Object.assign(ctx.input, { takeLook: () => ({ yaw: 0, pitch: 0 }) });
  const player = new PlayerSystem(ctx, false, true);
  Object.assign(ctx, { player });
  const yaw = 1.27;
  player.setLook(defaultLook(hero.look));
  player.teleport(new Vector3(0, heightAt(), 0), yaw, true);
  const draw = vi.spyOn(PlayerFigures.prototype, 'draw').mockReturnValue(undefined);
  const view = new PlayerFollowView(ctx, player, {
    inHand: () => ({ item: null, aiming: false, painting: false }),
  } as ToolBelt);
  const tick = (dt: number) => {
    player.update(dt);
    view.update(dt);
    const pose = draw.mock.lastCall![1];
    expect(Math.cos(pose.yaw - player.yaw)).toBeCloseTo(1);
    if (pose.stride > 0.12 && held.has('back')) expect(pose.backpedal).toBe(true);
    if (pose.action) expect(pose.aimTarget!.clone().sub(player.eye).normalize().dot(player.forward)).toBeCloseTo(1);
  };
  try {
    held.add('back');
    run(0.5, tick);
    const seconds = ROLE_ATTACKS[hero.key].interval;
    for (let i = 0; i < 2; i++) {
      held.add('use');
      ctx.events.emit('player:attack', { role: true, seconds });
      run(1 / 60, tick);
      expect(draw.mock.lastCall![1].action?.kind).toBe('attack');
      held.delete('use');
      run(seconds + 0.25, tick);
      expect(draw.mock.lastCall![1].action).toBeNull();
    }
    expect(player.position.dot(player.forward)).toBeLessThan(-2);
    held.clear();
    run(0.4, tick);
    held.add('forward');
    run(0.5, tick);
    expect(draw.mock.lastCall![1].backpedal).toBe(false);
  } finally {
    draw.mockRestore();
    view.dispose();
    player.dispose();
  }
});
