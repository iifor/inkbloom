export type AiClientPhase = 'joining' | 'ready' | 'waiting' | 'error';

export function aiPartyStatus(phases: readonly AiClientPhase[]): string {
  const count = (phase: AiClientPhase) => phases.filter(value => value === phase).length;
  return [
    `${count('ready')} 位 AI 正在游玩`,
    count('waiting') && `${count('waiting')} 位等待重试`,
    count('joining') && `${count('joining')} 位加入中`,
    count('error') && `${count('error')} 位已停止`,
  ].filter(Boolean).join(' · ');
}

export function canViewAi(phase: AiClientPhase, watchOnly: boolean) {
  return phase === 'ready' || phase === 'waiting' || (watchOnly && phase === 'joining');
}
export interface AiViewClient {
  id: string;
  phase: AiClientPhase;
}

/** Watching has no human camera; fall back to a live AI, including its loading screen. */
export function resolveAiView(
  requested: string,
  clients: readonly AiViewClient[],
  watchOnly: boolean,
): string {
  const eligible = clients.filter(
    (client) => canViewAi(client.phase, watchOnly),
  );
  if (eligible.some((client) => client.id === requested)) return requested;
  return watchOnly ? ((eligible.find((client) => client.phase === 'ready') ?? eligible[0])?.id ?? '') : '';
}

export function nextAiView(active: string, clients: readonly AiViewClient[], watchOnly: boolean): string {
  const ids = clients
    .filter((client) => canViewAi(client.phase, watchOnly))
    .map((client) => client.id);
  if (!watchOnly) ids.unshift('');
  return ids[(ids.indexOf(active) + 1) % ids.length] ?? '';
}
