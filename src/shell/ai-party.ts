import type { AiRun } from './ai-session';
import type { NetApi } from '@/game/types';

export const MAX_AI_PARTY = 4;

export function aiEntryUrl(current: string, mode: 'invite' | 'watch'): URL {
  const url = new URL(current);
  for (const key of ['ai', 'server', 'aiPlayer', 'aiServer', 'preview', 'profile', 'embedded', 'partyLeader', 'inviteAi']) url.searchParams.delete(key);
  url.hash = '';
  url.pathname = mode === 'watch' ? '/ai' : '/';
  if (mode === 'invite') url.searchParams.set('inviteAi', '1');
  return url;
}

/** A party shares one server world; profiles retain their own identities and memories. */
export function selectAiParty(profiles: readonly AiRun[], ids: readonly string[]): AiRun[] {
  if (!ids.length || ids.length > MAX_AI_PARTY) throw Error(`请选择 1–${MAX_AI_PARTY} 个 AI 玩家`);
  if (new Set(ids).size !== ids.length) throw Error('同一个 AI 不能重复加入');
  const selected = ids.map(id => profiles.find(profile => profile.id === id));
  if (selected.some(profile => !profile)) throw Error('有 AI 已停用，请刷新名单');
  const party = selected as AiRun[];
  if (party.some(profile => profile.room !== party[0]!.room)) throw Error('请选择同一个房间的 AI 玩家');
  return party;
}

export function aiPartyUrl(origin: string, profile: AiRun, leader?: AiRun): string {
  const url = new URL('/ai', origin);
  url.searchParams.set('profile', profile.id);
  url.searchParams.set('room', profile.room);
  url.searchParams.set('embedded', '1');
  if (profile.invitation) url.hash = new URLSearchParams({ invitation: profile.invitation }).toString();
  if (leader && leader.id !== profile.id) url.searchParams.set('partyLeader', leader.nickname);
  return url.href;
}

/** Use ordinary, server-validated friend travel to meet; never edit a player's position locally. */
export async function gatherAiParty(net: NetApi, name: string): Promise<boolean> {
  const until = performance.now() + 30000;
  let nextVisit = 0;
  while (performance.now() < until && !net.down) {
    const friend = net.friends.find(friend => friend.name === name);
    if (friend) {
      if (net.visiblePeers?.().some(peer => peer.id === friend.id)) return true;
      if (friend.canVisit && performance.now() >= nextVisit) {
        net.visitFriend(friend.id);
        nextVisit = performance.now() + 8500;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return false;
}

/** Hold a browser-wide lease until this document leaves, avoiding duplicate controllers. */
export async function claimAiPage(id: string): Promise<void> {
  if (!navigator.locks) throw Error('当前浏览器不支持 AI 会话隔离，请使用新版 Chrome 或 Edge');
  await new Promise<void>((resolve, reject) => {
    void navigator.locks.request(`miralan:ai:${id}`, { ifAvailable: true }, async lock => {
      if (!lock) { reject(Error('该 AI 已在其他页面运行，请先停止原来的会话')); return; }
      resolve();
      await new Promise<void>(release => window.addEventListener('pagehide', () => release(), { once: true }));
    }).catch(reject);
  });
}
