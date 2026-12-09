import { afterEach, expect, it, vi } from 'vitest';
import { ModelStreaming } from '@/engine/render/model-streaming';
import { modelResources } from '@/engine/render/resource-stream';
import { modelLoading } from '@/engine/render/model-loading';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); modelLoading.pending = 0; });

it('does not start background work during startup, hidden frames or required loads', () => {
  vi.stubGlobal('document', { hidden: false });
  const tick = vi.spyOn(modelResources, 'tick').mockImplementation(() => {});
  vi.spyOn(modelResources, 'prefetch').mockImplementation(() => {});
  const stream = new ModelStreaming();
  for (let n = 1; n < 100; n++) stream.frame(n * 16);
  expect(tick).not.toHaveBeenCalled();
  stream.enabled = true;
  modelLoading.pending = 1;
  for (let n = 100; n < 200; n++) stream.frame(n * 16);
  expect(tick).not.toHaveBeenCalled();
  modelLoading.pending = 0;
  vi.stubGlobal('document', { hidden: true });
  for (let n = 200; n < 300; n++) stream.frame(n * 16);
  expect(tick).not.toHaveBeenCalled();
});

it('waits for recovered frame pacing and spaces background starts apart', () => {
  vi.stubGlobal('document', { hidden: false });
  const tick = vi.spyOn(modelResources, 'tick').mockImplementation(() => {});
  vi.spyOn(modelResources, 'prefetch').mockImplementation(() => {});
  const stream = new ModelStreaming(); stream.enabled = true;
  for (let n = 1; n <= 100; n++) stream.frame(n * 50);
  expect(tick).not.toHaveBeenCalled();
  for (let n = 1; n <= 44; n++) stream.frame(5000 + n * 16);
  expect(tick).not.toHaveBeenCalled();
  stream.frame(5720);
  expect(tick).toHaveBeenCalledTimes(1);
  for (let n = 46; n < 90; n++) stream.frame(5000 + n * 16);
  expect(tick).toHaveBeenCalledTimes(1);
  stream.dispose();
  for (let n = 90; n < 200; n++) stream.frame(5000 + n * 16);
  expect(tick).toHaveBeenCalledTimes(1);
});
