/** Bounded insertion-order cache. Keep eviction order in a ring instead of creating a
 * Map iterator that repeatedly scans deleted entries during long-distance streaming. */
export class FifoCache<K, V> {
  private readonly values = new Map<K, V>();
  private readonly order: K[] = [];
  private next = 0;

  constructor(private readonly capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('Invalid cache capacity');
  }

  get size(): number {
    return this.values.size;
  }

  get(key: K): V | undefined {
    return this.values.get(key);
  }

  set(key: K, value: V): void {
    // Updating or reading a key must not change its original place in the FIFO.
    if (!this.values.has(key)) {
      if (this.values.size === this.capacity) this.values.delete(this.order[this.next]!);
      this.order[this.next] = key;
      this.next = (this.next + 1) % this.capacity;
    }
    this.values.set(key, value);
  }
}
