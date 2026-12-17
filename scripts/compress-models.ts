// Losslessly gzip every released model. The game unpacks them itself (resource-stream.ts), so
// no server setting is needed. `.glbz` rather than `.gz`: servers may label a .gz file with a
// Content-Encoding, which would unpack it early and break the offline integrity check.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const pack = promisify(gzip);

/** Write a `.glbz` beside each `.glb` under `dir`. The originals stay for browsers without
 * DecompressionStream and for tabs still running the previous release. */
export async function compressModels(dir: string): Promise<void> {
  const files = (await readdir(dir, { recursive: true })).filter((file) => file.endsWith('.glb'));
  const work = async () => {
    for (let file = files.pop(); file; file = files.pop()) {
      const path = resolve(dir, file);
      await writeFile(path + 'z', await pack(await readFile(path), { level: 9 }));
    }
  };
  await Promise.all(Array.from({ length: 4 }, work));
}
