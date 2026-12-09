import { expect, it } from 'vitest';
import { ModelLoading, prepareModelFrame } from '@/engine/render/model-loading';

it('waits for parsed models, chained animation loads and actor creation before revealing the frame', async () => {
  const models = new ModelLoading();
  let finishModel!: () => void;
  let finishAnimation!: () => void;
  let created = false;
  let source = false;
  void models.track(new Promise<void>(resolve => { finishModel = resolve; })).then(() => {
    void models.track(new Promise<void>(resolve => { finishAnimation = resolve; })).then(() => { source = true; });
  });
  let frames = 0;
  await prepareModelFrame(models, () => {
    if (source) created = true;
    return created;
  }, async () => {
    frames++;
    if (frames === 3) finishModel();
    if (frames === 6) finishAnimation();
    await Promise.resolve();
  });
  expect(created).toBe(true);
  expect(frames).toBeGreaterThanOrEqual(8);
  expect(models.pending).toBe(0);
});

it('does not treat a failed model as a completed first screen', async () => {
  const models = new ModelLoading();
  await models.track(Promise.reject(new Error('missing glb'))).catch(() => {});
  await expect(prepareModelFrame(models, () => true, async () => {})).rejects.toThrow('加载失败');
});

it('waits for budgeted skeleton instances even when every file is already cached', async () => {
  const models = new ModelLoading();
  let actors = 0;
  let frames = 0;
  await prepareModelFrame(models, () => {
    if (actors < 18) { actors++; models.revision++; }
    return true;
  }, async () => { frames++; });
  expect(actors).toBe(18);
  expect(frames).toBe(20);
});

it('reports timeout instead of allowing unfinished actors into gameplay', async () => {
  await expect(prepareModelFrame(new ModelLoading(), () => false, async () => {}, -1)).rejects.toThrow('超时');
});
