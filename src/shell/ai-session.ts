import './ai-player.css';

export interface AiRun {
  id: string;
  nickname: string;
  room: string;
  invitation?: string;
}

export class AiRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly retryAfterMs = 0,
    public readonly limit: 'provider' | 'local' | 'quota' | null = null,
  ) {
    super(message);
  }
}

/** Keep simultaneous AI clients from retrying a busy provider in lockstep. */
export function rateLimitDelay(error: unknown, attempt: number): number | undefined {
  if (!(error instanceof AiRequestError) || error.limit === 'quota') return;
  // An older game server wrapped an upstream 429 as a 502.
  if (error.status !== 429 && !(error.status === 502 && /^模型返回 429\b/.test(error.message))) return;
  const base = error.limit === 'local' ? 1000 : 5000;
  const backoff = Math.min(120_000, base * 2 ** Math.min(7, attempt));
  return Math.max(backoff, error.retryAfterMs) + Math.floor(Math.random() * Math.min(5000, backoff * 0.3));
}

export async function aiRequest<T>(
  path: 'profiles' | 'decide' | 'invite',
  signal: AbortSignal,
  body?:
    | { id: string; token: string; room?: string; observation: unknown; invitation?: string }
    | { token: string; name: string; room: string; profiles: string[] },
  onAction?: (action: T) => void,
): Promise<T> {
  const response = await fetch('/api/ai-players/v1/' + path, {
    signal,
    cache: 'no-store',
    credentials: 'omit',
    ...(body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(onAction && { Accept: 'application/x-ndjson' }) },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) {
    const message = (await response.text()).trim() || `AI 玩家服务请求失败（${response.status}）`;
    const trace = response.headers.get('X-Trace-ID');
    const kind = response.headers.get('X-AI-Limit');
    const retry = response.headers.get('Retry-After')?.trim() ?? '';
    const ms = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
    throw new AiRequestError(
      response.status,
      trace ? message + ' · 调用 ' + trace : message,
      Number.isSafeInteger(ms) && ms > 0 ? ms : 0,
      kind === 'local' || kind === 'quota' || kind === 'provider' ? kind : null,
    );
  }
  if (onAction && response.headers.get('Content-Type')?.includes('application/x-ndjson')) {
    return readDecision(response, signal, onAction);
  }
  signal.throwIfAborted();
  return response.json();
}

/** Only the server's verified action frame may start input. The final frame is metadata, never a second action. */
async function readDecision<T>(
  response: Response,
  signal: AbortSignal,
  onAction: (data: T) => void,
): Promise<T> {
  const invalid = () => new AiRequestError(502, 'AI 决策流不完整或格式异常');
  if (!response.body) throw invalid();
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let id: string | undefined;
  let epoch: number | undefined;
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) throw invalid();
      buffer += value;
      if (buffer.length > 256 * 1024) throw invalid();
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!line) continue;
        let frame;
        try {
          frame = JSON.parse(line);
        } catch {
          throw invalid();
        }
        signal.throwIfAborted();
        if (frame?.type === 'error')
          throw new AiRequestError(frame.status || 502, frame.message || '决策流中断');
        const data = frame?.data;
        if (!data || typeof data.id !== 'string' || !data.id || !Number.isInteger(data.contextEpoch))
          throw invalid();
        if (frame.type === 'action' && !id && typeof data.action === 'string' && data.action) {
          id = data.id;
          epoch = data.contextEpoch;
          onAction(data);
        } else if (frame.type === 'done' && id === data.id && epoch === data.contextEpoch) {
          return data;
        } else throw invalid();
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
