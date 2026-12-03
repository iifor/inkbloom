import type { Synth } from '@/engine/audio/synth';
import type { GameContext } from '@/game/types';

/** Short diegetic signals underneath the recorded village alarm calls. */
export class AlarmCues {
  private next = -Infinity;
  private nextRepeat = -Infinity;

  constructor(private readonly ctx: GameContext, private readonly synth: Synth) {}

  play(event: { at: { x: number; y: number; z: number }; voice: number; radius: number;
    stage: 'attack' | 'repeat' | 'altar' }, now: number): void {
    const { at, stage, radius, voice } = event;
    const p = this.ctx.player.position;
    if (!this.ctx.combat.alive || this.ctx.arena?.inside || document.hidden ||
      this.synth.speechVolume === 0 || Math.hypot(at.x - p.x, at.y - p.y, at.z - p.z) > radius ||
      now < this.next || (stage === 'repeat' && now < this.nextRepeat)) return;
    // A crowd shares a budget: additional villagers must not stack identical signals.
    this.next = now + 2;
    this.nextRepeat = now + 9;
    const s = this.synth;
    const pitch = 1 + ((Math.abs(voice) % 5) - 2) * 0.035;
    if (stage !== 'altar') {
      const whistles = stage === 'attack' ? [0, 0.24] : [0];
      for (const delay of whistles) {
        s.tone({ pos: at, delay, freq: 1850 * pitch, freqEnd: 2300 * pitch,
          dur: 0.18, attack: 0.035, gain: stage === 'repeat' ? 0.045 : 0.07 });
        s.noise({ pos: at, delay, type: 'bandpass', freq: 2100 * pitch, q: 6,
          dur: 0.16, attack: 0.025, gain: 0.018 });
      }
    }
    if (stage === 'repeat') return;
    // Low wooden knocks at the altar; a small equipment rattle during the first warning.
    const knocks = stage === 'altar' ? [0, 0.19, 0.46] : [0.52, 0.65];
    for (const [i, delay] of knocks.entries()) {
      s.noise({ pos: at, delay, dur: 0.045, gain: stage === 'altar' ? 0.12 : 0.055,
        type: 'bandpass', freq: (1100 - i * 130) * pitch, freqEnd: 420 });
      s.tone({ pos: at, delay, dur: 0.08, gain: stage === 'altar' ? 0.075 : 0.035,
        freq: 240 * pitch, freqEnd: 110, type: 'triangle' });
    }
  }
}
