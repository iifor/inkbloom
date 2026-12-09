/** Wait for an interrupted action's finally block before giving inputs to its successor. */
export class AiActionScheduler {
  private current?: AbortController;
  private settling: Promise<unknown> = Promise.resolve();
  revision = 0;

  interrupt(): Promise<void> {
    this.revision++;
    this.current?.abort(new DOMException('控制权已交接', 'AbortError'));
    return this.settling.then(
      () => {},
      () => {},
    );
  }

  async run<T>(lifetime: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    this.current = controller;
    const abort = () => controller.abort(lifetime.reason);
    lifetime.addEventListener('abort', abort, { once: true });
    if (lifetime.aborted) abort();
    const task = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return work(controller.signal);
    });
    this.settling = task;
    try {
      return await task;
    } finally {
      lifetime.removeEventListener('abort', abort);
      if (this.current === controller) this.current = undefined;
    }
  }
}
