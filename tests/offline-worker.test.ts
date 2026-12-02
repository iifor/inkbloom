import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const root = 'https://inkbloom.example/';

function worker(fetch: typeof globalThis.fetch) {
  const handlers = new Map<string, (event: Record<string, unknown>) => void>();
  const skipWaiting = vi.fn().mockResolvedValue(undefined);
  const cache = {
    keys: async () => [{ url: root }],
    match: async (url: string) => (url === root ? new Response('offline entry') : undefined),
  };
  runInNewContext(readFileSync(new URL('../scripts/offline-worker.js', import.meta.url), 'utf8'), {
    URL,
    Response,
    fetch,
    VERSION: 'test',
    FILES: [{ path: './', size: 1 }],
    self: {
      registration: { scope: root },
      skipWaiting,
      addEventListener: (event: string, handler: (event: Record<string, unknown>) => void) =>
        handlers.set(event, handler),
    },
    caches: { open: async () => cache },
  });
  return { handlers, skipWaiting };
}

describe('offline game entry', () => {
  it('uses the online game entry for the root and the old AI link, with offline fallback', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(async () => new Response('fresh entry'));
    const { handlers } = worker(fetch);
    for (const url of [root, root + '?ai=1']) {
      const respondWith = vi.fn<(response: Promise<Response>) => void>();
      handlers.get('fetch')!({ request: { method: 'GET', mode: 'navigate', url }, respondWith });
      expect(await (await respondWith.mock.calls[0]![0]).text()).toBe('fresh entry');
      expect(fetch).toHaveBeenLastCalledWith(expect.objectContaining({ url }), { cache: 'no-store' });
    }
    fetch.mockRejectedValueOnce(new TypeError('offline'));
    const respondWith = vi.fn<(response: Promise<Response>) => void>();
    handlers.get('fetch')!({ request: { method: 'GET', mode: 'navigate', url: root }, respondWith });
    expect(await (await respondWith.mock.calls[0]![0]).text()).toBe('offline entry');
  });

  it('activates a verified release without waiting for old game tabs to close', async () => {
    const { handlers, skipWaiting } = worker(vi.fn());
    const waitUntil = vi.fn<(completion: Promise<void>) => void>();
    handlers.get('install')!({ waitUntil });
    expect(skipWaiting).not.toHaveBeenCalled();
    await waitUntil.mock.calls[0]![0];
    expect(skipWaiting).toHaveBeenCalledOnce();
  });
});
