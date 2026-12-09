/** Tracks parsing as well as downloads, including requests started by another model's callback. */
export class ModelLoading {
  pending = 0;
  revision = 0;
  error: unknown;

  track<T>(request: Promise<T>): Promise<T> {
    this.pending++;
    this.revision++;
    return request.then(value => {
      this.pending--;
      return value;
    }, error => {
      this.pending--;
      this.error = error;
      throw error;
    });
  }
}

export const modelLoading = new ModelLoading();

/** No timeout-to-success: a slow or broken first screen must not silently enter gameplay. */
export async function prepareModelFrame(
  models: ModelLoading,
  prepare: () => boolean,
  yieldFrame: () => Promise<void>,
  timeout = 90000,
): Promise<void> {
  const deadline = performance.now() + timeout;
  let stable = 0;
  while (stable < 2) {
    const revision = models.revision;
    const ready = prepare();
    await yieldFrame();
    if (models.error) throw new Error('首屏角色模型加载失败，请重新加载', { cause: models.error });
    stable = ready && models.pending === 0 && revision === models.revision ? stable + 1 : 0;
    if (performance.now() > deadline) throw new Error('首屏角色准备超时，请检查网络后重新加载');
  }
}
