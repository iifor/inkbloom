import { afterEach, describe, expect, it, vi } from 'vitest';
import { aiEntryUrl } from '@/shell/ai-party';
import { aiPartyStatus, nextAiView, resolveAiView } from '@/shell/ai-view-selection';
import { authorizeAiWatch } from '@/shell/ai-watch-session';
import { aiRequest } from '@/shell/ai-session';
import { connect, playerToken } from '@/systems/net/connection';
import type { KeyValue } from '@/world/store';

vi.mock('@/shell/ai-session', () => ({ aiRequest: vi.fn() }));
vi.mock('@/systems/net/connection', () => ({
  connect: vi.fn(),
  playerToken: vi.fn(() => 'observer-token'),
  roomServerUrl: () => 'ws://game.test/multiplayer',
}));
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('separate play and watch flows', () => {
  it('counts only active players but keeps waiting cameras available until recovery', () => {
    expect(aiPartyStatus(['error', 'error', 'error'])).toBe('0 位 AI 正在游玩 · 3 位已停止');
    expect(aiPartyStatus(['ready', 'waiting', 'joining', 'error'])).toBe(
      '1 位 AI 正在游玩 · 1 位等待重试 · 1 位加入中 · 1 位已停止',
    );
    const clients = [{ id: 'a', phase: 'waiting' }, { id: 'b', phase: 'error' }] as const;
    expect(resolveAiView('a', clients, false)).toBe('a');
    expect(nextAiView('a', clients, true)).toBe('a');
  });
  it('keeps invitation in the human game and opens watching on its own route', () => {
    const current =
      'https://game.test/ai?profile=one&embedded=1&partyLeader=me&room=AABBCC&inviteAi=1#invitation=secret';
    const invite = aiEntryUrl(current, 'invite');
    const watch = aiEntryUrl(current, 'watch');
    expect(invite.pathname).toBe('/');
    expect(invite.searchParams.get('inviteAi')).toBe('1');
    expect(watch.pathname).toBe('/ai');
    expect(watch.searchParams.has('inviteAi')).toBe(false);
    for (const url of [invite, watch]) {
      expect(url.searchParams.get('room')).toBe('AABBCC');
      expect(url.searchParams.has('profile')).toBe(false);
      expect(url.searchParams.has('partyLeader')).toBe(false);
      expect(url.hash).toBe('');
    }
  });
  it('watches the first loading AI, skips failed clients and never cycles to a human in watch mode', () => {
    const clients = [
      { id: 'a', phase: 'joining' },
      { id: 'b', phase: 'ready' },
      { id: 'c', phase: 'error' },
    ] as const;
    expect(resolveAiView('', clients.slice(0, 1), true)).toBe('a');
    expect(resolveAiView('a', clients, true)).toBe('a');
    expect(resolveAiView('c', clients, true)).toBe('b');
    expect(nextAiView('a', clients, true)).toBe('b');
    expect(nextAiView('b', clients, true)).toBe('a');
    expect(resolveAiView('a', [], true)).toBe('');
    expect(nextAiView('', [], true)).toBe('');
  });
  it('preserves the human camera in invitation mode and returns to it when an AI leaves', () => {
    const clients = [
      { id: 'a', phase: 'joining' },
      { id: 'b', phase: 'ready' },
    ] as const;
    expect(resolveAiView('', clients, false)).toBe('');
    expect(resolveAiView('a', clients, false)).toBe('');
    expect(nextAiView('', clients, false)).toBe('b');
    expect(nextAiView('b', clients, false)).toBe('');
    expect(resolveAiView('removed', clients, false)).toBe('');
  });
});

describe('watch authorization', () => {
  const party = [
    { id: 'a', nickname: '青', room: 'AABBCC' },
    { id: 'b', nickname: '墨', room: 'AABBCC' },
  ];
  const kv = { getItem: () => null, setItem: vi.fn() } as unknown as KeyValue;
  it('uses a separate observer identity, carries room access and closes the observer before AI gameplay', async () => {
    const close = vi.fn();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => (key === 'inkbloom:room-pw:AABBCC' ? 'room-pass' : null),
    });
    vi.mocked(connect).mockResolvedValue({ close } as never);
    vi.mocked(aiRequest).mockResolvedValue({ a: 'grant-a', b: 'grant-b' });
    await expect(authorizeAiWatch(party, kv, new AbortController().signal)).resolves.toEqual({
      a: 'grant-a',
      b: 'grant-b',
    });
    expect(playerToken).toHaveBeenCalledWith(kv, 'ws://game.test/multiplayer:ai-watch:AABBCC');
    expect(connect).toHaveBeenCalledWith(
      'ws://game.test/multiplayer',
      expect.objectContaining({
        name: 'AI 观战席',
        room: { action: 'join', code: 'AABBCC' },
        roomPassword: 'room-pass',
      }),
    );
    expect(aiRequest).toHaveBeenCalledWith(
      'invite',
      expect.any(AbortSignal),
      expect.objectContaining({ token: 'observer-token', room: 'AABBCC', profiles: ['a', 'b'] }),
    );
    expect(close).toHaveBeenCalledOnce();
  });
  it('closes access on failure and does not send an invitation after cancellation while connecting', async () => {
    vi.stubGlobal('sessionStorage', { getItem: () => null });
    const close = vi.fn();
    vi.mocked(connect).mockResolvedValue({ close } as never);
    vi.mocked(aiRequest).mockRejectedValue(new Error('服务不可用'));
    await expect(authorizeAiWatch(party, kv, new AbortController().signal)).rejects.toThrow('服务不可用');
    expect(close).toHaveBeenCalledOnce();
    vi.mocked(aiRequest).mockClear();
    close.mockClear();
    const controller = new AbortController();
    vi.mocked(connect).mockImplementation(async () => {
      controller.abort();
      return { close } as never;
    });
    await expect(authorizeAiWatch(party, kv, controller.signal)).rejects.toThrow();
    expect(aiRequest).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });
});
