/** Speculative downloads only: decoding and GPU uploads remain demand-driven. */
export class ResourceStream {
  private queued = new Map<string, number>();
  private cache = new Map<string, ArrayBuffer>();
  private flights = new Map<string, Promise<ArrayBuffer>>();
  private consumed = new Set<string>();
  private retryAfter = new Map<string, number>();
  private bytes = 0;
  private demanding = 0;
  private background = false;
  constructor(
    private readonly fetchBytes: (url: string) => Promise<ArrayBuffer>,
    private readonly budget = 32 * 1024 * 1024,
  ) {}

  prefetch(url: string, priority = 0): void {
    if (this.consumed.has(url) || this.cache.has(url) || this.flights.has(url)) return;
    if (Date.now() < (this.retryAfter.get(url) ?? 0)) return;
    this.queued.set(url, Math.max(priority, this.queued.get(url) ?? -Infinity));
    if (this.queued.size > 32) {
      const lowest = [...this.queued].sort((a, b) => a[1] - b[1])[0]!;
      this.queued.delete(lowest[0]);
    }
  }

  async demand(url: string): Promise<ArrayBuffer> {
    this.queued.delete(url);
    this.demanding++;
    try {
      const bytes = this.cache.get(url) ?? await this.download(url);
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

  private download(url: string): Promise<ArrayBuffer> {
    let request = this.flights.get(url);
    if (!request) {
      request = this.fetchBytes(url).finally(() => { this.flights.delete(url); });
      this.flights.set(url, request);
    }
    return request;
  }
}

export const modelResources = new ResourceStream(async url => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Model download failed (${response.status}): ${url}`);
  return response.arrayBuffer();
});
