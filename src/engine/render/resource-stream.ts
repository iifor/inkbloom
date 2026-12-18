export type ByteProgress = (loaded: number, total: number) => void;

/** Speculative downloads only: decoding and GPU uploads remain demand-driven. */
export class ResourceStream {
  private queued = new Map<string, number>();
  private cache = new Map<string, ArrayBuffer>();
  private flights = new Map<string, { request: Promise<ArrayBuffer>; listeners: Set<ByteProgress> }>();
  private consumed = new Set<string>();
  private retryAfter = new Map<string, number>();
  private bytes = 0;
  private demanding = 0;
  private background = false;
  constructor(
    private readonly fetchBytes: (url: string, progress: ByteProgress) => Promise<ArrayBuffer>,
    private readonly budget = 32 * 1024 * 1024,
  ) {}

  /** Downloads queued or in flight (diagnostics). */
  get backlog(): number {
    return this.queued.size + this.flights.size;
  }

  prefetch(url: string, priority = 0): void {
    if (this.consumed.has(url) || this.cache.has(url) || this.flights.has(url)) return;
    if (Date.now() < (this.retryAfter.get(url) ?? 0)) return;
    this.queued.set(url, Math.max(priority, this.queued.get(url) ?? -Infinity));
    if (this.queued.size > 32) {
      const lowest = [...this.queued].sort((a, b) => a[1] - b[1])[0]!;
      this.queued.delete(lowest[0]);
    }
  }

  async demand(url: string, progress?: ByteProgress): Promise<ArrayBuffer> {
    this.queued.delete(url);
    this.demanding++;
    try {
      const bytes = this.cache.get(url) ?? await this.download(url, progress);
      this.consumed.add(url);
      const cached = this.cache.get(url);
      if (cached) { this.bytes -= cached.byteLength; this.cache.delete(url); }
      return bytes;
    } finally { this.demanding--; }
  }

  /** Start at most one speculative transfer on a healthy rendered frame. */
  tick(healthy: boolean): void {
    if (!healthy || this.background || this.demanding || !this.queued.size) return;
    const [url] = [...this.queued].sort((a, b) => b[1] - a[1])[0]!;
    this.queued.delete(url);
    this.background = true;
    void this.download(url).then(bytes => {
      if (this.consumed.has(url) || bytes.byteLength > this.budget) return;
      while (this.bytes + bytes.byteLength > this.budget && this.cache.size) {
        const oldest = this.cache.keys().next().value!;
        this.bytes -= this.cache.get(oldest)!.byteLength;
        this.cache.delete(oldest);
      }
      this.cache.set(url, bytes);
      this.bytes += bytes.byteLength;
    }, () => {
      // Avoid repeatedly downloading a missing optional asset as nearby sites refresh.
      this.retryAfter.set(url, Date.now() + 30_000);
    })
      .finally(() => { this.background = false; });
  }

  clearQueue(): void { this.queued.clear(); }

  private download(url: string, progress?: ByteProgress): Promise<ArrayBuffer> {
    let flight = this.flights.get(url);
    if (!flight) {
      const listeners = new Set<ByteProgress>();
      const request = this.fetchBytes(url, (loaded, total) => {
        for (const listener of listeners) listener(loaded, total);
      }).finally(() => { this.flights.delete(url); });
      flight = { request, listeners };
      this.flights.set(url, flight);
    }
    if (progress) flight.listeners.add(progress);
    return flight.request;
  }
}

/** Read a response as it arrives, so a large model can report real progress. */
export async function readBytes(response: Response, progress: ByteProgress): Promise<ArrayBuffer> {
  // A compressed response's Content-Length counts encoded bytes, not the ones read here.
  const total = response.headers.get('Content-Encoding') ? 0 : Number(response.headers.get('Content-Length'));
  if (!response.body || !(total > 0)) return response.arrayBuffer();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    progress(loaded, total);
  }
  const bytes = new Uint8Array(loaded);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
  return bytes.buffer;
}

/** Undo the release build's lossless gzip; the result is the original file, byte for byte. */
export function unpack(bytes: ArrayBuffer): Promise<ArrayBuffer> {
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

// Only a release build has packed models (scripts/compress-models.ts).
const packed = import.meta.env.PROD && typeof DecompressionStream !== 'undefined';

export const modelResources = new ResourceStream(async (url, progress) => {
  const response = await fetch(packed ? `${url}z` : url);
  if (!response.ok) throw new Error(`Model download failed (${response.status}): ${url}`);
  const bytes = await readBytes(response, progress);
  return packed ? unpack(bytes) : bytes;
});
