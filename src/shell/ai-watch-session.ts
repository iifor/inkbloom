import { defaultLook } from '@/content/characters';
import { connect, playerToken, roomServerUrl } from '@/systems/net/connection';
import type { KeyValue } from '@/world/store';
import { aiRequest, type AiRun } from './ai-session';
import { selectAiParty } from './ai-party';

/** A brief observer connection verifies access; it never loads or drives the human character. */
export async function authorizeAiWatch(
  party: AiRun[],
  kv: KeyValue,
  signal: AbortSignal,
): Promise<Record<string, string>> {
  selectAiParty(
    party,
    party.map((profile) => profile.id),
  );
  signal.throwIfAborted();
  const room = party[0]!.room;
  const url = roomServerUrl();
  const token = playerToken(kv, `${url}:ai-watch:${room}`);
  const name = 'AI 观战席';
  const connection = await connect(url, {
    token,
    name,
    look: defaultLook('boatman'),
    password: kv.getItem(`inkbloom:pw:${url}`) ?? '',
    ...(room && {
      room: { action: 'join' as const, code: room },
      roomPassword:
        sessionStorage.getItem(`inkbloom:ai-room-pw:${room}`) ??
        sessionStorage.getItem(`inkbloom:room-pw:${room}`) ??
        '',
    }),
  });
  const close = () => connection.close();
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    return await aiRequest('invite', signal, {
      token,
      name,
      room,
      profiles: party.map((profile) => profile.id),
    });
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}
