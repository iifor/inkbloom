import catalogue from '@/content/npc-voices.json';
import type { GameContext } from '@/game/types';
import type { Synth } from '@/engine/audio/synth';
import { npcBattles, type NpcFighter } from '@/systems/combat/npc-combat';
import type { GameEvents } from '@/game/events';

const greetings = catalogue.lines.filter((line) => line.id !== 'alarm');

/** Short local greetings; no queue of stale dialogue when walking through a crowd. */
export class NpcVoices {
  private readonly visits = new WeakMap<
    NpcFighter,
    { inside: boolean; next: number; voice: number; last: number }
  >();
  private time = 0;
  private scan = 0;
  private next = 0;
  private alarmSerial = 0;
  private readonly alarmReady: Promise<unknown>;
  private readonly releaseAlarm: () => void;
  private readonly releaseCheer: () => void;
  private readonly releaseDeath: () => void;
  private silentUntil = 0;

  private stop: (() => void) | null = null;
  private readonly cancel = () => {
    this.alarmSerial++;
    this.stop?.();
    this.stop = null;
  };
  private readonly visibility = () => {
    if (document.hidden) this.cancel();
  };
  constructor(
    private readonly ctx: GameContext,
    private readonly synth: Synth,
  ) {
    const alarmLoads: Promise<unknown>[] = [];
    for (let voice = 0; voice < catalogue.voices.length; voice++)
      for (const { id: line } of catalogue.lines) {
        const name = 'npc-' + voice + '-' + line;
        const loaded = synth.load(name, [
          import.meta.env.BASE_URL + 'sounds/voices/' + voice + '-' + line + '.mp3',
        ]);
        if (line === 'alarm') alarmLoads.push(Promise.resolve(loaded));
      }
    this.alarmReady = Promise.all(alarmLoads);
    this.releaseDeath = ctx.events.on('player:died', () => {
      this.cancel();
      this.silentUntil = this.time + 4;
    });
    this.releaseAlarm = ctx.events.on('npc:alarm', (event) => this.alarm(event));
    synth.load('player-cheer', [import.meta.env.BASE_URL + 'sounds/voices/player-cheer.wav']);
    this.releaseCheer = ctx.events.on('player:cheer', () => {
      this.cancel();
      if (document.hidden || !synth.speechVolume || !ctx.combat.alive || this.time < this.silentUntil) return;
      this.next = this.time + 4;
      this.stop = synth.dialogue('player-cheer', ctx.player.eye);
    });
    window.addEventListener('blur', this.cancel);
    document.addEventListener('visibilitychange', this.visibility);
    synth.ctx?.addEventListener('statechange', this.cancel);
  }

  private alarm(event: GameEvents['npc:alarm']): void {
    if (event.stage === 'altar') return;
    if (
      document.hidden ||
      !this.ctx.combat.alive ||
      this.time < this.silentUntil ||
      this.synth.speechVolume === 0 ||
      this.ctx.arena?.inside ||
      Math.hypot(event.at.x - this.ctx.player.position.x, event.at.z - this.ctx.player.position.z) >
        event.radius
    )
      return;
    this.cancel();
    const serial = this.alarmSerial,
      started = this.time;
    this.next = this.time + 8;
    const play = () => {
      if (
        serial !== this.alarmSerial ||
        this.time - started > 3 ||
        document.hidden ||
        !this.ctx.combat.alive ||
        this.time < this.silentUntil ||
        this.synth.speechVolume === 0
      )
        return false;
      this.stop = this.synth.dialogue(
        `npc-${Math.abs(event.voice) % catalogue.voices.length}-alarm`,
        event.at,
        { range: event.radius, gain: 2.5 },
      );
      return !!this.stop;
    };
    if (!play()) void this.alarmReady.then(play);
  }
  update(dt: number): void {
    this.time += dt;
    if (!this.ctx.combat.alive) {
      this.cancel();
      this.silentUntil = this.time + 4;
      return;
    }
    if (this.time < this.silentUntil) return;
    if (this.synth.speechVolume === 0) this.cancel();
    this.scan -= dt;
    if (this.scan > 0) return;
    this.scan = 0.25;
    if (this.ctx.state.observing) return;
    const { player } = this.ctx;
    const battles = npcBattles(this.ctx);
    let chosen: NpcFighter | undefined,
      nearest = 9;
    for (const npc of battles.people) {
      let visit = this.visits.get(npc);
      if (!visit)
        this.visits.set(
          npc,
          (visit = {
            inside: false,
            next: 0,
            last: -1,
            voice: Math.abs(Math.round(npc.position.x * 7 + npc.position.z * 11)) % catalogue.voices.length,
          }),
        );
      const distance = npc.position.distanceToSquared(player.position);
      if (distance > 25) visit.inside = false;
      if (
        distance >= nearest ||
        visit.inside ||
        this.time < visit.next ||
        !npc.alive ||
        npc.busy ||
        npc.physics !== this.ctx.scenes.active.physics ||
        player.flying ||
        player.gliding ||
        !this.ctx.combat.alive ||
        !battles.visible(npc.physics, npc.position, player.position)
      )
        continue;
      chosen = npc;
      nearest = distance;
    }
    if (!chosen || this.time < this.next || document.hidden || this.synth.speechVolume === 0) return;
    const visit = this.visits.get(chosen)!;
    const options = greetings.filter((_, i) => i !== visit.last);
    const line = options[Math.floor(Math.random() * options.length)]!;
    const name = `npc-${visit.voice}-${line.id}`;
    const stop = this.synth.dialogue(name, chosen.eye);
    if (!stop) return;
    this.cancel();
    this.stop = stop;
    visit.last = greetings.indexOf(line);
    visit.inside = true;
    visit.next = this.time + 60;
    this.next = this.time + 8;
  }
  dispose(): void {
    this.releaseAlarm();
    this.releaseCheer();
    this.releaseDeath();
    this.cancel();
    window.removeEventListener('blur', this.cancel);
    document.removeEventListener('visibilitychange', this.visibility);
    this.synth.ctx?.removeEventListener('statechange', this.cancel);
  }
}
