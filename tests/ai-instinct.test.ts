import { describe, expect, it } from 'vitest';
import { AiInstinct, type InstinctSnapshot } from '@/shell/ai-instinct';

const foe = { id: 4, hostile: true, position: [0, 0, -1.5], aimPosition: [0, 1.6, -1.5] };
const state = (extra: Partial<InstinctSnapshot> = {}): InstinctSnapshot => ({
  scene: 'wild',
  form: 'human',
  alive: true,
  observing: false,
  grounded: true,
  flying: false,
  water: 'dry',
  hp: 90,
  maxHp: 100,
  position: [0, 0, 0],
  eye: [0, 1.6, 0],
  yaw: 0,
  pitch: 0,
  objects: [foe],
  attack: { range: 2.3, interval: 1, hold: 180 },
  ...extra,
});
const hit = (extra = {}) => ({ amount: 10, absorbed: 0, from: { x: 0, y: 0, z: -1.5 }, ...extra });

it('does not initiate attacks simply because an opposing faction is visible', () => {
  const ai = new AiInstinct();
  expect(ai.step(state(), 1000, 0.1)).toBeUndefined();
});

it('reacts without a model result, but respects reaction time, aim, range and cooldown', () => {
  const ai = new AiInstinct();
  expect(ai.hurt(state(), hit(), 0)).toBe(true);
  expect(ai.step(state(), 100, 0.1)).toBeUndefined();
  expect(ai.step(state(), 200, 0.1)).toMatchObject({ mode: 'retaliate', use: true, forward: false });
  expect(ai.step(state(), 400, 0.1)?.use).toBe(false);
  expect(ai.step(state(), 1200, 0.1)?.use).toBe(true);
  expect(ai.step(state({ yaw: Math.PI / 3 }), 1300, 0.1)?.use).toBe(false);
  expect(
    ai.step(state({ objects: [{ ...foe, position: [0, 0, -4], aimPosition: [0, 1.6, -4] }] }), 2400, 0.1),
  ).toMatchObject({ use: false, forward: true });
});

it('turns toward an unseen blow with bounded speed and never attacks a friendly or ambiguous body', () => {
  for (const objects of [[], [{ ...foe, hostile: false }], [foe, { ...foe, id: 5 }]]) {
    const ai = new AiInstinct();
    ai.hurt(state(), hit(), 0);
    const a = ai.step(state({ yaw: Math.PI, objects }), 200, 0.1)!;
    expect(a.mode).toBe('face');
    expect(Math.abs(a.right)).toBeLessThanOrEqual(16);
    expect(a.use).toBe(false);
    expect(a.forward).toBe(false);
  }
});

it('only follows the confirmed attacker; a dead/hidden target is not replaced by its neighbour', () => {
  const ai = new AiInstinct();
  ai.hurt(state(), hit(), 0);
  ai.step(state(), 200, 0.1);
  expect(ai.step(state({ objects: [{ ...foe, id: 5 }] }), 300, 0.1)).toBeUndefined();
  expect(ai.pending).toBe(false);
});

it('escapes at low health with hysteresis even after turning away from the attacker', () => {
  const ai = new AiInstinct();
  ai.hurt(state(), hit(), 0);
  expect(ai.step(state({ hp: 25 }), 200, 0.1)).toMatchObject({ mode: 'escape', use: false });
  expect(ai.step(state({ hp: 32, yaw: Math.PI, objects: [] }), 300, 0.1)).toMatchObject({
    mode: 'escape',
    forward: true,
    use: false,
  });
  expect(ai.step(state(), 3500, 0.1)).toBeUndefined();
});

describe('invalid combat contexts never attack or keep old targets', () => {
  for (const change of [
    { flying: true },
    { grounded: false },
    { alive: false },
    { observing: true },
    { water: 'swimming' },
  ]) {
    it(JSON.stringify(change), () => {
      const ai = new AiInstinct();
      expect(ai.hurt(state(change), hit(), 0)).toBe(false);
      ai.hurt(state(), hit(), 0);
      ai.step(state(), 200, 0.1);
      expect(ai.step(state(change), 300, 0.1)).toBeUndefined();
      expect(ai.step(state(), 400, 0.1)).toBeUndefined();
    });
  }
});

it('ignores falls and non-damaging events, but recognizes an absorbed enemy blow', () => {
  const ai = new AiInstinct();
  expect(ai.hurt(state(), hit({ fall: true }), 0)).toBe(false);
  expect(ai.hurt(state(), hit({ from: null }), 0)).toBe(false);
  expect(ai.hurt(state(), hit({ amount: 0 }), 0)).toBe(false);
  expect(ai.hurt(state(), hit({ amount: 0, absorbed: 10 }), 0)).toBe(true);
});

it('releases to strategy after at most six seconds even under continuous fire', () => {
  const ai = new AiInstinct();
  ai.hurt(state(), hit(), 0);
  for (let t = 200; t < 6000; t += 200) {
    ai.hurt(state(), hit(), t);
    expect(ai.step(state(), t, 0.1)).toBeDefined();
  }
  expect(ai.step(state(), 6000, 0.1)).toBeUndefined();
  expect(ai.hurt(state(), hit(), 6100)).toBe(false);
  expect(ai.hurt(state(), hit(), 7100)).toBe(true);
});

it('stops on form/scene changes and caps chase distance', () => {
  for (const change of [{ scene: 'village' }, { form: 'ink' }, { position: [14, 0, 0] }]) {
    const ai = new AiInstinct();
    ai.hurt(state(), hit(), 0);
    expect(ai.step(state(change), 200, 0.1)).toBeUndefined();
  }
  const ai = new AiInstinct();
  ai.hurt(state(), hit(), 0);
  ai.step(state(), 200, 0.1);
  expect(
    ai.step(
      state({
        position: [0, 0, -4.5],
        eye: [0, 1.6, -4.5],
        objects: [{ ...foe, position: [0, 0, -10], aimPosition: [0, 1.6, -10] }],
      }),
      300,
      0.1,
    ),
  ).toMatchObject({ use: false, forward: false });
});
