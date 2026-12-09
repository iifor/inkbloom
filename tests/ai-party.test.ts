import { describe, expect, it, vi, afterEach } from 'vitest';
import { aiPartyUrl, claimAiPage, gatherAiParty, selectAiParty } from '@/shell/ai-party';
import type { NetApi } from '@/game/types';

const profiles = [
  { id: 'a', nickname: '青', room: 'AABBCC' },
  { id: 'b', nickname: '墨', room: 'AABBCC' },
  { id: 'c', nickname: '远', room: '' },
];
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('AI party isolation', () => {
  it('selects independent identities in the same room and rejects mixed worlds or duplicates', () => {
    expect(selectAiParty(profiles, ['b', 'a'])).toEqual([profiles[1], profiles[0]]);
    for (const ids of [[], ['a', 'a'], ['a', 'c'], ['missing'], ['a', 'b', 'c', 'd', 'e']]) {
      expect(() => selectAiParty(profiles, ids)).toThrow();
    }
  });
  it('builds reloadable client URLs without inheriting human identity or credentials', () => {
    const urls = profiles.slice(0, 2).map(profile => new URL(aiPartyUrl('https://game.test', profile)));
    expect(urls.map(url => url.searchParams.get('profile'))).toEqual(['a', 'b']);
    expect(urls.every(url => url.pathname === '/ai' && url.searchParams.get('room') === 'AABBCC')).toBe(true);
    expect([...urls[0]!.searchParams.keys()]).toEqual(['profile', 'room', 'embedded']);
    expect(new URL(aiPartyUrl('https://game.test', profiles[2]!)).searchParams.get('room')).toBe('');
    expect(new URL(aiPartyUrl('https://game.test', profiles[1]!, profiles[0])).searchParams.get('partyLeader')).toBe('青');
  });
  it('holds one lease per profile, rejecting duplicate controllers without blocking other AI', async () => {
    const held = new Set<string>();
    const releases: (() => void)[] = [];
    vi.stubGlobal('window', { addEventListener: (_: string, release: () => void) => releases.push(release) });
    vi.stubGlobal('navigator', { locks: { request: async (name: string, _: unknown, run: (lock: object | null) => Promise<void>) => {
      if (held.has(name)) return run(null);
      held.add(name);
      try { await run({}); } finally { held.delete(name); }
    } } });
    await claimAiPage('a');
    await claimAiPage('b');
    await expect(claimAiPage('a')).rejects.toThrow('其他页面');
    expect(held.size).toBe(2);
    releases[0]!();
    await Promise.resolve(); await Promise.resolve();
    await claimAiPage('a');
    releases.forEach(release => release());
  });
  it('gathers through normal friend travel and stops retrying after arrival', async () => {
    vi.useFakeTimers();
    let arrived = false;
    const visitFriend = vi.fn(() => true);
    const net = { down: null, friends: [{ id: 2, name: '青', canVisit: true }], visitFriend,
      visiblePeers: () => arrived ? [{ id: 2 }] : [] } as unknown as NetApi;
    const result = gatherAiParty(net, '青');
    expect(visitFriend).toHaveBeenCalledWith(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(visitFriend).toHaveBeenCalledTimes(1);
    arrived = true;
    await vi.advanceTimersByTimeAsync(250);
    await expect(result).resolves.toBe(true);
  });
  it('bounds gathering when a teammate never arrives', async () => {
    vi.useFakeTimers();
    const net = { down: null, friends: [] } as unknown as NetApi;
    const result = gatherAiParty(net, '离线伙伴');
    await vi.advanceTimersByTimeAsync(30500);
    await expect(result).resolves.toBe(false);
  });
});
