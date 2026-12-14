import { Scene } from 'three';
import { expect, it, onTestFinished, vi } from 'vitest';
import { color } from '@/content/palette';
import { AudioSystem } from '@/systems/audio/audio-system';
import { EffectsSystem } from '@/systems/effects/effects';
import { headless } from './support/headless';

const at = { x: 100, y: 8, z: -60 };
const altar = { city: 'c0_0', name: '青湾', at };

function setup() {
  const { ctx } = headless();
  Object.assign(ctx, { renderer: { scene: new Scene() } });
  const audio = new AudioSystem(ctx);
  const effects = new EffectsSystem(ctx);
  const tones = vi.spyOn(audio.synth, 'tone').mockImplementation(() => {});
  const bursts = vi.spyOn(effects, 'burst');
  onTestFinished(() => {
    audio.dispose();
    effects.dispose();
  });
  return { events: ctx.events, tones, bursts };
}

it.each(['villager', 'ink'] as const)('anchors the %s victory cue at the altar', owner => {
  const { events, tones, bursts } = setup();
  events.emit('city:completed', { ...altar, owner, outcome: 'victory' });
  expect(bursts.mock.calls.reduce((n, [, b]) => n + b.count, 0)).toBe(20);
  for (const [point, burst] of bursts.mock.calls) {
    const dx = point.x - at.x;
    const dz = point.z - at.z;
    expect(Math.hypot(dx, dz)).toBeLessThan(2);
    const radial = dx * burst.drift!.x + dz * burst.drift!.z;
    expect(Math.sign(radial)).toBe(owner === 'ink' ? -1 : 1);
  }
  const notes = tones.mock.calls.map(([note]) => note);
  expect(notes).toHaveLength(4);
  for (const [i, note] of notes.entries()) {
    expect(note.pos).toEqual(at);
    if (i === 0) continue;
    expect(note.delay).toBeGreaterThan(notes[i - 1]!.delay!);
    expect(note.freq).toBeGreaterThan(notes[i - 1]!.freq!);
  }
});

it('keeps the loss quiet and does not celebrate for an observer', () => {
  const { events, tones, bursts } = setup();
  events.emit('city:completed', { ...altar, owner: 'villager', outcome: 'observed' });
  expect(tones).not.toHaveBeenCalled();
  expect(bursts).not.toHaveBeenCalled();
  events.emit('city:completed', { ...altar, owner: 'ink', outcome: 'loss' });
  expect(bursts).toHaveBeenCalledOnce();
  expect(bursts.mock.calls[0]![1].count).toBe(6);
  expect(tones).toHaveBeenCalledOnce();
  const note = tones.mock.calls[0]![0];
  expect(note.pos).toEqual(at);
  expect(note.freqEnd).toBeLessThan(note.freq!);
});

it('keeps well blossoms independent of village control', () => {
  const { events, tones, bursts } = setup();
  events.emit('well:bloom', { at, color: color('pink') });
  expect(bursts).toHaveBeenCalledWith(at, expect.objectContaining({ color: color('pink') }));
  expect(tones).not.toHaveBeenCalled();
});
