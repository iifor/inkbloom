// Live counts that systems report for diagnostics (the stall recorder in development
// builds): how many characters are active and how much work is waiting. Reading happens only
// when a record is written, never per frame; registering costs one Set entry.
type Read = () => number;

const counters = new Map<string, Set<Read>>();

/** Report `read()` under `name` (summed over every reporter). Returns the unregister call. */
export function perfCounter(name: string, read: Read): () => void {
  let set = counters.get(name);
  if (!set) counters.set(name, (set = new Set()));
  set.add(read);
  return () => {
    set.delete(read);
    if (!set.size) counters.delete(name);
  };
}

/** Every counter's current total. */
export function readPerfCounters(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, set] of counters) {
    let total = 0;
    for (const read of set) total += read();
    out[name] = total;
  }
  return out;
}
