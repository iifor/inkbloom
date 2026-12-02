/** Keep a few complete frames in flight, without waiting on the main thread. A full
 * queue drops an obsolete view; input and simulation can still advance to the next one. */
export class GpuFrameQueue {
  private readonly pending: WebGLSync[] = [];
  private failed = false;

  constructor(private readonly gl: WebGL2RenderingContext) {}

  ready(): boolean {
    const gl = this.gl;
    if (gl.isContextLost()) {
      this.dispose();
      return false;
    }
    // A failed sync must not leave gameplay permanently unable to draw. Retry syncs
    // after context restoration; otherwise let the browser pace this context.
    if (this.failed) return true;
    while (this.pending.length) {
      const sync = this.pending[0]!;
      const status = gl.clientWaitSync(sync, 0, 0);
      if (status === gl.TIMEOUT_EXPIRED) break;
      if (status === gl.WAIT_FAILED) {
        this.fail();
        return !gl.isContextLost();
      }
      this.pending.shift();
      gl.deleteSync(sync);
    }
    // Leave one more slot for the browser's delayed fence notifications. With
    // only three, a regular 60 Hz simulation can discard otherwise usable views.
    // Keep a hard bound instead of queueing stale cameras indefinitely.
    return this.pending.length < 4;
  }

  submitted(): void {
    if (this.failed || this.gl.isContextLost()) return;
    const sync = this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) {
      this.fail();
      return;
    }
    this.pending.push(sync);
    this.gl.flush();
  }

  private fail(): void {
    this.dispose();
    this.failed = true;
  }

  dispose(): void {
    for (const sync of this.pending) this.gl.deleteSync(sync);
    this.pending.length = 0;
    this.failed = false;
  }
}
