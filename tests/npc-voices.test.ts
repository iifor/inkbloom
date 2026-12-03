import { existsSync } from 'node:fs';
import catalogue from '@/content/npc-voices.json';
import { afterEach, expect, it, vi } from 'vitest';
import { Vector3 } from 'three';
import { headless } from './support/headless';
import { NpcFighter, npcBattles } from '@/systems/combat/npc-combat';
import { NpcVoices } from '@/systems/audio/npc-voices';
import type { Synth } from '@/engine/audio/synth';
afterEach(() => vi.unstubAllGlobals());
it('cancels speech and pending alarm audio on death and keeps revival quiet', async () => {
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  const h = headless();
  const cancel = vi.fn();
  const dialogue = vi.fn<(...args: unknown[]) => (() => void) | null>(() => cancel);
  let loaded!: () => void;
  const ready = new Promise<void>(resolve => { loaded = resolve; });
  const synth = { speechVolume: 1, load: () => ready, dialogue } as unknown as Synth;
  const voices = new NpcVoices(h.ctx, synth);
  h.ctx.events.emit('player:cheer', { village: 'test' });
  expect(dialogue).toHaveBeenCalledTimes(1);
  dialogue.mockReturnValue(null);
  h.ctx.events.emit('npc:alarm', { at: { x: 0, y: 0, z: 0 }, voice: 0, radius: 90, stage: 'attack' });
  h.combat.alive = false;
  h.ctx.events.emit('player:died', { lostInk: 0 });
  expect(cancel).toHaveBeenCalled();
  loaded();
  await ready;
  await Promise.resolve();
  await Promise.resolve();
  h.ctx.events.emit('player:cheer', { village: 'test' });
  expect(dialogue).toHaveBeenCalledTimes(2);
  voices.update(1);
  h.combat.alive = true;
  h.ctx.events.emit('player:cheer', { village: 'test' });
  expect(dialogue).toHaveBeenCalledTimes(2);
  voices.update(4.1);
  h.ctx.events.emit('player:cheer', { village: 'test' });
  expect(dialogue).toHaveBeenCalledTimes(3);
  voices.dispose();
});
it('greets once per visit, respects cooldown, combat and mute', () => {
  const speak = vi.fn(),
    cancel = vi.fn();
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    speechSynthesis: { speak, cancel, getVoices: () => [{ lang: 'zh-CN' }], speaking: false, pending: false },
  });
  vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      constructor(public text: string) {}
    },
  );
  const h = headless();
  h.place(0, 0, 0);
  const npc = new NpcFighter(npcBattles(h.ctx), h.physics, new Vector3(2, 0, 0));
  const synth = {
    speechVolume: 0.8,
    load: vi.fn(),
    dialogue: speak.mockReturnValue(cancel),
  } as unknown as Synth;
  const voices = new NpcVoices(h.ctx, synth);
  voices.update(0.3);
  expect(speak).toHaveBeenCalledTimes(1);
  voices.update(65);
  expect(speak).toHaveBeenCalledTimes(1);
  h.place(10, 0, 0);
  voices.update(0.3);
  h.place(0, 0, 0);
  npc.damage(100);
  voices.update(0.3);
  expect(speak).toHaveBeenCalledTimes(1);
  npc.hp = 60;
  npc.down = 0;
  voices.update(0.3);
  expect(speak).toHaveBeenCalledTimes(2);
  expect(speak.mock.calls[0]![0]).not.toBe(speak.mock.calls[1]![0]);
  expect(speak.mock.calls.every((call) => !call[0].endsWith('-alarm'))).toBe(true);
  Object.assign(synth, { speechVolume: 0 });
  voices.update(0.3);
  expect(cancel).toHaveBeenCalled();
  voices.dispose();
  npc.dispose();
});

it('prioritizes the Azure alarm over greetings and carries it across the larger hearing radius', () => {
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  const h = headless();
  h.place(0, 0, 0);
  const cancel = vi.fn(),
    dialogue = vi.fn(() => cancel);
  const synth = { speechVolume: 1, load: vi.fn(), dialogue } as unknown as Synth;
  const voices = new NpcVoices(h.ctx, synth);
  const npc = new NpcFighter(npcBattles(h.ctx), h.physics, new Vector3(2, 0, 0));
  voices.update(0.3);
  h.ctx.events.emit('npc:alarm', { at: { x: 60, y: 1.4, z: 0 }, voice: 2, radius: 90, stage: 'attack' });
  expect(dialogue).toHaveBeenLastCalledWith('npc-2-alarm', { x: 60, y: 1.4, z: 0 }, { range: 90, gain: 2.5 });
  expect(cancel).toHaveBeenCalledTimes(1);
  voices.update(0.3);
  expect(dialogue).toHaveBeenCalledTimes(2);
  h.ctx.events.emit('npc:alarm', { at: { x: 110, y: 1.4, z: 0 }, voice: 2, radius: 90, stage: 'attack' });
  expect(dialogue).toHaveBeenCalledTimes(2);
  h.ctx.events.emit('npc:alarm', { at: { x: 200, y: 1.4, z: 0 }, voice: 1, radius: 260, stage: 'altar' });
    expect(dialogue).toHaveBeenCalledTimes(2);
  Object.assign(synth, { speechVolume: 0 });
  h.ctx.events.emit('npc:alarm', { at: { x: 60, y: 1.4, z: 0 }, voice: 2, radius: 90, stage: 'attack' });
    expect(dialogue).toHaveBeenCalledTimes(2);
  voices.dispose();
  npc.dispose();
  Object.assign(synth, { speechVolume: 1 });
  h.ctx.events.emit('npc:alarm', { at: { x: 60, y: 1.4, z: 0 }, voice: 2, radius: 90, stage: 'attack' });
    expect(dialogue).toHaveBeenCalledTimes(2);
});

it('ships every voice and line referenced by the runtime catalogue', () => {
  expect(catalogue.voices).toHaveLength(4);
  expect(catalogue.lines).toHaveLength(13);
  for (let i = 0; i < catalogue.voices.length; i++)
    for (const line of catalogue.lines) {
      expect(existsSync(new URL(`../public/sounds/voices/${i}-${line.id}.mp3`, import.meta.url))).toBe(true);
    }
});
