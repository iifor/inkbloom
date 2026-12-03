import { afterEach, expect, it, vi } from 'vitest';
import type { Synth } from '@/engine/audio/synth';
import { AlarmCues } from '@/systems/audio/alarm-cues';
import { headless } from './support/headless';

afterEach(() => vi.unstubAllGlobals());
function setup() {
  vi.stubGlobal('document', { hidden: false });
  const h = headless();
  h.place(0, 0, 0);
  const synth = { tone: vi.fn(), noise: vi.fn(), speechVolume: 1 };
  const cues = new AlarmCues(h.ctx, synth as unknown as Synth);
  const event = { at: { x: 2, y: 0, z: 0 }, voice: 1, radius: 90, stage: 'attack' as const };
  return { h, synth, cues, event };
}

it('uses a shared crowd cooldown and sparse repeat whistles', () => {
  const { synth, cues, event } = setup();
  cues.play(event, 0);
  expect(synth.tone).toHaveBeenCalledTimes(4);
  cues.play({ ...event, voice: 3 }, 0.5);
  cues.play({ ...event, stage: 'repeat' }, 3);
  expect(synth.tone).toHaveBeenCalledTimes(4);
  cues.play({ ...event, stage: 'repeat' }, 9);
  expect(synth.tone).toHaveBeenCalledTimes(5);
  expect(synth.tone.mock.lastCall?.[0].pos).toEqual(event.at);
});

it('uses wooden knocks without whistles at the altar', () => {
  const { synth, cues, event } = setup();
  cues.play({ ...event, stage: 'altar' }, 0);
  expect(synth.tone).toHaveBeenCalledTimes(3);
  expect(synth.tone.mock.calls.every(([o]) => o.freq < 300)).toBe(true);
});

it('ignores distant, dead, muted and background alarms without spending the budget', () => {
  const { h, synth, cues, event } = setup();
  cues.play({ ...event, at: { x: 0, y: 100, z: 0 } }, 0);
  h.combat.alive = false;
  cues.play(event, 0);
  h.combat.alive = true;
  synth.speechVolume = 0;
  cues.play(event, 0);
  synth.speechVolume = 1;
  vi.stubGlobal('document', { hidden: true });
  cues.play(event, 0);
  expect(synth.tone).not.toHaveBeenCalled();
  vi.stubGlobal('document', { hidden: false });
  cues.play(event, 0);
  expect(synth.tone).toHaveBeenCalledTimes(4);
});
