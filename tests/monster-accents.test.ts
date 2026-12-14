import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { enemyIndex } from '@/content/enemies';
import { color } from '@/content/palette';
import { MonsterGroup } from '@/systems/combat/monsters';
import { EffectsSystem } from '@/systems/effects/effects';
import { chroma, monsterAccents } from '@/world/monster-accents';
import { headless } from './support/headless';

describe('monster markings', () => {
  it('prefers vivid colours over dull ones, most common first', () => {
    const block = [
      ...Array(20).fill(color('cream')),
      ...Array(6).fill(color('red')),
      ...Array(9).fill(color('blue')),
      ...Array(2).fill(color('yellow')),
    ];
    expect(monsterAccents(block)).toEqual([color('blue'), color('red')]);
  });

  it('falls back to dull colours when that is all there is, and to red with nothing', () => {
    // among dull colours the more colourful still counts for more, but numbers win in the end
    expect(monsterAccents([color('stone'), color('stone'), color('cream')], 1)).toEqual([color('cream')]);
    expect(monsterAccents([...Array(5).fill(color('stone')), color('cream')], 1)).toEqual([color('stone')]);
    expect(monsterAccents([])).toEqual([color('red')]);
  });

  it('distinguishes vivid markings from muted tones', () => {
    expect(chroma(color('charcoal'))).toBeLessThan(0.25);
    expect(chroma(color('cream'))).toBeLessThan(0.25);
    expect(chroma(color('red'))).toBeGreaterThan(0.5);
  });

  it('keeps the same markings regardless of the order of habitat samples', () => {
    const samples = [color('sky'), color('red'), color('blue'), color('sky')];
    expect(monsterAccents(samples)).toEqual(monsterAccents([...samples].reverse()));
  });

  it('leaves ink droplets and a ripple on defeat without scattering the markings', () => {
    const { ctx, physics, log } = headless();
    const scene = new THREE.Scene();
    Object.assign(ctx, { renderer: { scene } });
    const material = new THREE.MeshBasicMaterial();
    const group = new MonsterGroup(ctx, physics, scene, material);
    const effects = new EffectsSystem(ctx);
    const burst = vi.spyOn(effects, 'burst');
    const ripple = vi.spyOn(effects, 'ripple');
    try {
      const pos = new THREE.Vector3(0, 0, -4);
      group.spawn(enemyIndex('blot'), pos, {
        tag: 'guard',
        accents: [color('red'), color('sky')],
      });
      const target = group.inSphere(pos, 1)[0]!;
      expect(target.damage(1, ctx.player.position)).toBe(false);
      expect(burst).toHaveBeenCalled();
      burst.mockClear();
      expect(target.damage(10000, ctx.player.position)).toBe(true);
      const event = log.find((e) => e.type === 'monster:died')!.payload;
      expect(event).toEqual({ at: expect.any(Object), id: expect.any(Number), amount: expect.any(Number) });
      expect(burst.mock.calls.length).toBeGreaterThan(0);
      for (const [, drop] of burst.mock.calls) {
        expect(drop.color).toBe(color('ink'));
        expect(drop.lift).toBeLessThan(0);
      }
      expect(ripple).toHaveBeenCalledOnce();
    } finally {
      effects.dispose();
      group.dispose();
      material.dispose();
    }
  });
});
