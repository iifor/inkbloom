import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GameContext } from '@/game/types';
import { RiverSpray } from '@/systems/wilderness/river-spray';
import { createWilderness, WATER_LEVEL } from '@/world/wilderness/generator';
import { RIVER_ORIGIN } from '@/world/wilderness/river-corridors';
import { waterCurrentsOf } from '@/world/wilderness/water-current';
import { WakeField } from '@/engine/render/wake-field';
import { Vector3, type Mesh, type Scene, type ShaderMaterial, type WebGLRenderer } from 'three';

describe('swimmer displacement', () => {
  afterEach(() => vi.restoreAllMocks());

  it('ripples at rest, kicks behind the swimmer, and stops emitting on land', () => {
    const wilderness = createWilderness(7);
    vi.spyOn(wilderness, 'heightAt').mockReturnValue(WATER_LEVEL - 2);
    vi.spyOn(waterCurrentsOf(wilderness), 'at').mockReturnValue({ x: 0, z: 1.6 });
    const player = { position: { x: 2, z: 5 }, speed: 0, walkYaw: 0, waterMode: 'swimming' };
    const renderer = { waterSplash: vi.fn(), ripple: vi.fn(), swimmerWake: vi.fn() };
    const spray = new RiverSpray({ player, renderer, wilderness, combat: { alive: true } } as unknown as GameContext);
    for (let i = 0; i < 120; i++) spray.playerWake(1 / 60, 0, 0);
    expect(renderer.ripple).toHaveBeenCalledTimes(2);
    expect(renderer.waterSplash).not.toHaveBeenCalled();
    player.speed = 3;
    spray.playerWake(1 / 60, 0, -0.05);
    spray.playerWake(0.3, 0, -0.9);
    expect(renderer.swimmerWake).toHaveBeenLastCalledWith(2, 5, 0, -3, 0, 1.6);
    const kicks = renderer.waterSplash.mock.calls;
    expect(kicks).toHaveLength(2);
    expect(kicks[0]![1]).toBeGreaterThan(5);
    expect((kicks[0]![0] - 2) * (kicks[1]![0] - 2)).toBeLessThan(0);
    vi.clearAllMocks();
    player.waterMode = 'wading';
    spray.playerWake(1.2, 0, -0.2);
    expect(renderer.ripple).not.toHaveBeenCalled();
    player.speed = 0;
    spray.playerWake(1.2, 0, 0);
    expect(renderer.ripple).toHaveBeenCalledTimes(1);
    player.waterMode = 'dry';
    spray.playerWake(1.2, 0, -0.2);
    expect(renderer.ripple).toHaveBeenCalledTimes(1);
    expect(renderer.waterSplash).not.toHaveBeenCalled();
    expect(renderer.swimmerWake).not.toHaveBeenCalled();
  });

  it('keeps a continuous treading phase even in a current, then stops refreshing it when moving', () => {
    const field = new WakeField();
    field.swimmer(500001, -450000, 5, 0, 0, 0, 0);
    field.swimmer(500001, -450000, 5.2, 0, 0, 1.6, 0);
    expect(field.tread.toArray()).toEqual([500001, -450000, 5.2, 5]);
    field.swimmer(500001, -450000, 5.4, 0, 3, 0, 0);
    expect(field.tread.z).toBe(5.2);
    field.swimmer(500002, -450000, 6, 0, 0, 0, 0);
    expect(field.tread.w).toBe(6);
    field.dispose();
  });

  it('keeps the previous trail on turns, strengthens the upstream bow and expires after stopping', () => {
    const field = new WakeField();
    let uniforms: ShaderMaterial['uniforms'];
    const renderer = {
      setRenderTarget() {},
      render(scene: Scene) { uniforms = ((scene.children[0] as Mesh).material as ShaderMaterial).uniforms; },
    } as unknown as WebGLRenderer;
    const eye = new Vector3();
    field.swimmer(1, 0, 1, 0, 3, 0, 1.5);
    expect(field.render(renderer, eye, 1)).toBe(true);
    const { uHeading, uBow, uTrail } = uniforms!;
    const downstream = uBow!.value.w;
    expect(uHeading!.value.z).toBe(0);
    field.swimmer(1, 0.7, 1.3, 0, -3, 0, 1.5);
    expect(uHeading!.value.z).toBeGreaterThan(0.5);
    expect(uBow!.value.w).toBeGreaterThan(downstream);
    expect(uTrail!.value[0].y).toBe(0);
    expect(uTrail!.value[1].y).toBe(0.7);
    field.swimmer(1, 0.7, 4, 0, 0, 0, 0);
    expect(field.render(renderer, eye, 4)).toBe(false);
    field.dispose();
  });
});

describe('riverbank spray', () => {
  afterEach(() => vi.restoreAllMocks());

  function simulate(playerX: number) {
    const waterSplash = vi.fn<GameContext['renderer']['waterSplash']>();
    const heightAt = vi.fn((x: number, z: number) => {
      const riverBank = (Math.abs(x - RIVER_ORIGIN) - 14) * 0.33;
      const pondBank = (Math.hypot(x - RIVER_ORIGIN - 50, z) - 5.3) * 0.25;
      return WATER_LEVEL + Math.min(riverBank, pondBank);
    });
    const ctx = {
      wilderness: {
        ...createWilderness(7),
        riverAt: () => ({ x: RIVER_ORIGIN, half: 16 }),
        rawHeightAt: (_x: number, z: number) => -z * 0.06,
        terrainVersion: 5,
        heightAt,
        terrainHeightAt: heightAt,
        waterGuidesAt: () => ({ basin: 0, branch: null }),
      },
      player: { position: { x: playerX, z: 0 } },
      renderer: { waterSplash },
    } as unknown as GameContext;
    const clock = vi.spyOn(performance, 'now');
    const spray = new RiverSpray(ctx);
    for (let ms = 0; ms <= 1700; ms += 25) {
      clock.mockReturnValue(ms);
      spray.update();
    }
    const moveTo = (z: number) => {
      ctx.player.position.z = z;
      spray.update();
    };
    return { calls: waterSplash.mock.calls, heightAt, moveTo };
  }

  it('emits at the wet edge and aims the spray toward land', () => {
    const { calls, heightAt } = simulate(RIVER_ORIGIN + 13);
    const bankBursts = calls.filter((call) => call[5]);
    expect(bankBursts.length).toBeGreaterThan(1);
    for (const [x, z, strength, , , normal] of bankBursts) {
      expect(WATER_LEVEL - heightAt(x, z)).toBeGreaterThan(0);
      expect(WATER_LEVEL - heightAt(x, z)).toBeLessThan(0.17);
      expect(heightAt(x + normal!.x, z + normal!.z)).toBeGreaterThan(WATER_LEVEL);
      expect(strength).toBeGreaterThan(0.28);
    }
  });

  it('keeps disconnected still water free of automatic spray', () => {
    expect(simulate(RIVER_ORIGIN + 50).calls).toHaveLength(0);
  });

  it('surveys only newly entered grid cells and reuses the survey when backtracking', () => {
    const { heightAt, moveTo } = simulate(RIVER_ORIGIN + 13);
    const first = heightAt.mock.calls.length;
    heightAt.mockClear();
    moveTo(8);
    const next = heightAt.mock.calls.length;
    expect(next).toBeGreaterThan(0);
    expect(next).toBeLessThan(first / 4);
    heightAt.mockClear();
    moveTo(0);
    expect(heightAt).not.toHaveBeenCalled();
  });

  it('yields cold ground preparation and releases an unfinished survey', () => {
    const world = createWilderness(4242);
    const height = vi.spyOn(world, 'heightAt');
    const splash = vi.fn();
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => ++clock);
    const spray = new RiverSpray({
      wilderness: world,
      player: { position: { x: 6000, z: 6000 } },
      renderer: { waterSplash: splash },
    } as unknown as GameContext);
    spray.update();
    expect(height).not.toHaveBeenCalled();
    spray.dispose();
    expect(splash).not.toHaveBeenCalled();
  });
});
