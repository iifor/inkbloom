// Pack the release's code, styles and pages once, at build time, as `.br` and `.gz` beside each
// file. The Go server sends whichever the browser takes (cmd/inkbloom/static.go): browsers offer
// Brotli only over HTTPS or on localhost, so a plain-HTTP server on a LAN needs the gzip copy.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const br = promisify(brotliCompress);
const gz = promisify(gzip);

/** Below this a packed copy saves nothing worth a file: it fits one network packet anyway. */
const SMALLEST = 1400;

export async function compressText(dir: string): Promise<void> {
  const files = (await readdir(dir, { recursive: true })).filter((f) => /\.(js|css|html|svg|json)$/.test(f));
  await Promise.all(
    files.map(async (file) => {
      const path = resolve(dir, file);
      const bytes = await readFile(path);
      if (bytes.length < SMALLEST) return;
      const params = {
        [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
        [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
      };
      await Promise.all([
        br(bytes, { params }).then((packed) => writeFile(path + '.br', packed)),
        gz(bytes, { level: 9 }).then((packed) => writeFile(path + '.gz', packed)),
      ]);
    }),
  );
}
