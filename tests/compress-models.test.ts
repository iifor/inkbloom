import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { compressModels } from '../scripts/compress-models';
import { unpack } from '@/engine/render/resource-stream';

it('packs nested release models smaller and the game restores every byte', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'inkbloom-models-'));
  try {
    const model = join(dir, 'models/kaykit/rogue.glb');
    await mkdir(join(dir, 'models/kaykit'), { recursive: true });
    await copyFile(new URL('../public/models/kaykit/rogue.glb', import.meta.url), model);
    await compressModels(dir);
    const original = await readFile(model);
    const packed = await readFile(model + 'z');
    expect(packed.length).toBeLessThan(original.length);
    expect(original.equals(Buffer.from(await unpack(Uint8Array.from(packed).buffer)))).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('rejects a damaged download instead of passing on a broken model', async () => {
  await expect(unpack(new ArrayBuffer(64))).rejects.toThrow();
});
