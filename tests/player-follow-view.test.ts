import { PerspectiveCamera, Scene, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import { PlayerFollowView } from '@/systems/player/spectator';
import type { PlayerSystem } from '@/systems/player/player';
import type { ToolBelt } from '@/systems/tools/tool';
import { headless } from './support/headless';

it('centres the follow camera while swimming and returns to the correct shoulder on shore', () => {
  const { ctx } = headless();
  const camera = new PerspectiveCamera(65, 16 / 9, 0.1, 100);
  camera.position.copy(ctx.player.eye);
  const renderFrame = vi.fn((_position: Vector3, view: PerspectiveCamera) => view.position.x);
  Object.assign(ctx, { renderer: { scene: new Scene(), camera, renderFrame } });
  Object.assign(ctx.player, {
    currentLook: { character: 'rpg/Ranger' }, waterMode: 'swimming', body: { vel: new Vector3() },
  });
  const belt = { inHand: () => ({ item: null }) } as ToolBelt;
  const view = new PlayerFollowView(ctx, ctx.player as PlayerSystem, belt);
  try {
    for (let i = 0; i < 60; i++) view.update(1 / 60);
    view.render();
    expect(renderFrame.mock.results.at(-1)!.value).toBeCloseTo(0, 3);
    Object.assign(ctx.player, { waterMode: 'dry' });
    for (let i = 0; i < 60; i++) view.update(1 / 60);
    view.render();
    expect(renderFrame.mock.results.at(-1)!.value).toBeLessThan(-0.45);
  } finally { view.dispose(); }
});

it('changes shoulders with the model while keeping the same point centred', () => {
  const { ctx, place, physics } = headless();
  place(0, 0, 0);
  physics.addBox('target', { x: -1, y: 0, z: -6 }, { x: 1, y: 4, z: -5 });
  const camera = new PerspectiveCamera(65, 16 / 9, 0.1, 100);
  camera.position.copy(ctx.player.eye);
  const sides: number[] = [];
  const renderFrame = (_position: Vector3, view: PerspectiveCamera) => {
    view.updateMatrixWorld();
    sides.push(Math.sign(view.position.x));
    const focus = new Vector3(0, camera.position.y, -5).project(view);
    expect(focus.x).toBeCloseTo(0, 6);
    expect(focus.y).toBeCloseTo(0, 6);
  };
  Object.assign(ctx, { renderer: { scene: new Scene(), camera, renderFrame } });
  const view = new PlayerFollowView(ctx, ctx.player as PlayerSystem, {} as ToolBelt);
  try {
    for (const character of ['boatman', 'rpg/Ranger', 'rpg/Ranger', 'knight']) {
      Object.assign(ctx.player, { currentLook: { character } });
      view.render();
    }
    expect(sides).toEqual([1, -1, -1, 1]);
  } finally { view.dispose(); }
});

it('centres the nearer enemy at the exact hit point without applying damage while aiming', () => {
  const { ctx, combat, physics, place } = headless();
  place(0, 0, 0);
  const damage = vi.fn(() => false);
  combat.addTargets({ raycast: (_eye, _dir, max) => max >= 3 ? { dist: 3, damage } : null,
    inSphere: () => [], inArc: () => [] });
  physics.addBox('wall', { x: -2, y: 0, z: -9 }, { x: 2, y: 4, z: -8 });
  const camera = new PerspectiveCamera(65, 16 / 9, 0.1, 100);
  camera.position.copy(ctx.player.eye);
  const renderFrame = vi.fn((_position: Vector3, view: PerspectiveCamera) => {
    view.updateMatrixWorld();
    return view;
  });
  Object.assign(ctx, { renderer: { scene: new Scene(), camera, renderFrame } });
  const view = new PlayerFollowView(ctx, ctx.player as PlayerSystem, {} as ToolBelt);
  try {
    for (const wallFirst of [false, true]) {
      if (wallFirst) physics.addBox('cover', {x:-1,y:0,z:-2}, {x:1,y:3,z:-1});
      ctx.state.clock++;
      damage.mockClear();
      view.render();
      expect(damage).not.toHaveBeenCalled();
      const shot = combat.shoot(ctx.player.eye, ctx.player.forward, 15, 10);
      expect(shot.hitTarget).toBe(!wallFirst);
      const screen = shot.point.project(renderFrame.mock.results.at(-1)!.value);
      expect(screen.x).toBeCloseTo(0, 6);
      expect(screen.y).toBeCloseTo(0, 6);
    }
  } finally { view.dispose(); }
});

it('keeps the aim on the target while the shoulder camera pulls in at a wall', () => {
  const { ctx, place, physics } = headless();
  place(0, 0, 0);
  const eye = new PerspectiveCamera(65, 16 / 9, 0.1, 100);
  eye.position.copy(ctx.player.eye);
  physics.addBox('target', { x: -1, y: 0, z: -5 }, { x: 1, y: 3, z: -4 });
  const renderFrame = vi.fn((_position: Vector3, camera: PerspectiveCamera) => {
    camera.updateMatrixWorld();
    const target = new Vector3(0, eye.position.y, -4).project(camera);
    expect(target.x).toBeCloseTo(0);
    expect(target.y).toBeCloseTo(0);
    return camera.position.z;
  });
  Object.assign(ctx, { renderer: { scene: new Scene(), camera: eye, renderFrame } });
  const view = new PlayerFollowView(ctx, ctx.player as PlayerSystem, {} as ToolBelt);
  try {
    view.render();
    expect(renderFrame.mock.results[0]!.value).toBeGreaterThan(3);
    physics.addBox('wall', { x: -2, y: 0, z: 0.8 }, { x: 2, y: 4, z: 1 });
    view.render();
    expect(renderFrame.mock.results[1]!.value).toBeLessThan(0.8);
    expect(eye.position.toArray()).toEqual(ctx.player.eye.toArray());
  } finally {
    view.dispose();
  }
});
