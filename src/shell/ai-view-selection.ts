export type AiClientPhase = 'joining' | 'ready' | 'error';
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
    (client) => client.phase === 'ready' || (watchOnly && client.phase === 'joining'),
  );
  if (eligible.some((client) => client.id === requested)) return requested;
  return watchOnly ? ((eligible.find((client) => client.phase === 'ready') ?? eligible[0])?.id ?? '') : '';
}

export function nextAiView(active: string, clients: readonly AiViewClient[], watchOnly: boolean): string {
  const ids = clients
    .filter((client) => client.phase === 'ready' || (watchOnly && client.phase === 'joining'))
    .map((client) => client.id);
  if (!watchOnly) ids.unshift('');
  return ids[(ids.indexOf(active) + 1) % ids.length] ?? '';
}
