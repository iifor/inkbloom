import { existsSync } from 'node:fs';
import catalogue from '@/content/npc-voices.json';
import { afterEach, expect, it, vi } from 'vitest';
import { Vector3 } from 'three';
import { headless } from './support/headless';
import { NpcFighter, npcBattles } from '@/systems/combat/npc-combat';
import { NpcVoices } from '@/systems/audio/npc-voices';
import type { Synth } from '@/engine/audio/synth';
afterEach(() => vi.unstubAllGlobals());
it('cancels speech on death and keeps revival quiet', () => {
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  const h = headless();
  const cancel = vi.fn();
  const dialogue = vi.fn<(...args: unknown[]) => (() => void) | null>(() => cancel);
  const synth = { speechVolume: 1, load: vi.fn(), dialogue } as unknown as Synth;
  const voices = new NpcVoices(h.ctx, synth);
  h.ctx.events.emit('player:cheer', { village: 'test' });
  expect(dialogue).toHaveBeenCalledTimes(1);
  h.combat.alive = false;
  h.ctx.events.emit('player:died', { lostInk: 0 });
  expect(cancel).toHaveBeenCalled();
  h.ctx.events.emit('player:cheer', { village: 'test' });
  expect(dialogue).toHaveBeenCalledTimes(1);
  voices.update(1);
  h.combat.alive = true;
  h.ctx.events.emit('player:cheer', { village: 'test' });
  expect(dialogue).toHaveBeenCalledTimes(1);
  voices.update(4.1);
  h.ctx.events.emit('player:cheer', { village: 'test' });
  expect(dialogue).toHaveBeenCalledTimes(2);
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

it('never loads or speaks an invasion line at any alarm stage', () => {
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal('document', { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  const h = headless();
  const load = vi.fn(), dialogue = vi.fn();
  const voices = new NpcVoices(h.ctx, { load, dialogue, speechVolume: 1 } as unknown as Synth);
  for (const stage of ['attack', 'repeat', 'altar'] as const)
    h.ctx.events.emit('npc:alarm', { at: h.ctx.player.position, voice: 0, radius: 90, stage });
  expect(load.mock.calls.some(([name]) => name.endsWith('-alarm'))).toBe(false);
  expect(dialogue).not.toHaveBeenCalled();
  voices.dispose();
});

it('ships every voice and line referenced by the runtime catalogue', () => {
  expect(catalogue.voices).toHaveLength(4);
  expect(catalogue.lines).toHaveLength(12);
  for (let i = 0; i < catalogue.voices.length; i++)
    for (const line of catalogue.lines) {
      expect(existsSync(new URL(`../public/sounds/voices/${i}-${line.id}.mp3`, import.meta.url))).toBe(true);
    }
});
