import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { compressText } from '../scripts/compress-text';

it('packs code and pages both ways without changing a byte, and leaves the rest alone', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'inkbloom-text-'));
  try {
    await mkdir(join(dir, 'assets'));
    const code = Buffer.from('const 墨 = 1;\n'.repeat(400));
    await writeFile(join(dir, 'assets/a.js'), code);
    await writeFile(join(dir, 'tiny.css'), 'a{}');
    await writeFile(join(dir, 'map.png'), Buffer.alloc(5000));
    await compressText(dir);
    expect((await readdir(dir)).sort()).toEqual(['assets', 'map.png', 'tiny.css']);
    expect(brotliDecompressSync(await readFile(join(dir, 'assets/a.js.br'))).equals(code)).toBe(true);
    expect(gunzipSync(await readFile(join(dir, 'assets/a.js.gz'))).equals(code)).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('serves both fonts from the release, each character from one file only', async () => {
  const page = await readFile('index.html', 'utf8');
  expect(page).not.toMatch(/fonts\.(googleapis|gstatic)/);
  const css = await readFile('src/shell/fonts/fonts.css', 'utf8');
  for (const family of ['Ma Shan Zheng', 'ZCOOL XiaoWei']) {
    const seen = new Set<number>();
    const faces = css.split('@font-face').filter((f) => f.includes(`'${family}'`));
    expect(faces.length).toBeGreaterThan(2);
    for (const face of faces) {
      await readFile(join('src/shell/fonts', /url\('\.\/(.+?)'\)/.exec(face)![1]!));
      for (const [, a, b] of face.matchAll(/U\+([0-9A-F]+)(?:-([0-9A-F]+))?/g))
        for (let c = parseInt(a!, 16); c <= parseInt(b ?? a!, 16); c++) {
          expect(seen.has(c)).toBe(false);
          seen.add(c);
        }
    }
    for (const c of '弥澜竞技场返到') expect(seen.has(c.codePointAt(0)!)).toBe(true);
    // drawn as a solid block in this one: the next font in the stack has it
    expect(seen.has('回'.codePointAt(0)!)).toBe(family === 'Ma Shan Zheng');
  }
});
