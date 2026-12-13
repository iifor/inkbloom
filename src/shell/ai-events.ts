import type { GameContext } from '@/game/types';
import type { ActionFeedbackLog } from './ai-feedback';

/** Only local, player-observable facts. Late multiplayer corrections cannot certify an earlier command. */
export interface WorldFact {
  id: string;
  text: string;
  scene: string;
  at: number;
}
export class WorldJournal {
  private pending: WorldFact[] = [];
  record(text: string, scene: string) {
    this.pending.push({
      id: crypto.randomUUID(),
      text: [...text].slice(0, 100).join(''),
      scene: scene.slice(0, 60),
      at: Date.now(),
    });
    if (this.pending.length > 24) this.pending.shift();
  }
  batch() {
    return this.pending.slice(0, 6);
  }
  acknowledge(sent: WorldFact[]) {
    this.pending = this.pending.filter((f) => !sent.includes(f));
  }
  clear() {
    this.pending = [];
  }
}

export function listenForOutcomes(ctx: GameContext, log: ActionFeedbackLog, journal: WorldJournal) {
  const { events } = ctx;
  const fact = (text: string) => journal.record(text, ctx.scenes.active.name);
  const off = [
    events.on('interaction:activated', ({ key }) => log.record('触发互动 ' + key)),
    events.on('traveller:reply', ({ words }) => log.record('旅行者说：' + words)),
    events.on('patch:rejected', ({ patch, reason }) => fact(patch.kind + ' 被拒绝：' + reason)),
    events.on('patch:applied', ({ patch, remote }) => {
      if (remote) return;
      switch (patch.kind) {
        case 'collect':
        case 'refine':
        case 'harvest':
        case 'collectStock':
        case 'baptize':
        case 'discover':
        case 'recover':
        case 'restoreAltar':
        case 'cleanse':
        case 'chooseFaction':
        case 'paintInkPool':
        case 'rescueInvader':
        case 'mark':
        case 'unmark':
          fact('本地状态变更 ' + patch.kind);
      }
    }),
    events.on('shot:hit', ({ killed }) => fact(killed ? '命中并击倒' : '命中')),
    events.on('ink:impact', ({ remote, result }) => {
      if (!remote) fact('近身接触 ' + result);
    }),
    events.on('growth:points', ({ gained }) => fact('获得成长点 ' + gained)),
    events.on('scene:entered', ({ name }) => fact('进入 ' + name)),
  ];
  return () => off.forEach((unsubscribe) => unsubscribe());
}
