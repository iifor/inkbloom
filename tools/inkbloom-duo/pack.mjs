import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const esbuild = createRequire(import.meta.resolve('vite'))('esbuild');
const entry = fileURLToPath(new URL('gallery.mjs', import.meta.url));
const bundle = await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  minify: true,
  format: 'esm',
  write: false,
  legalComments: 'inline',
});
const folder = new URL('../../art/models/inkbloom/', import.meta.url);
writeFileSync(new URL('motion.mjs', folder), readFileSync(new URL('motion.mjs', import.meta.url)));
writeFileSync(new URL('player.mjs', folder), readFileSync(new URL('player.mjs', import.meta.url)));
const models = ['Yanzhou', 'Zhutang'].map((n) =>
  readFileSync(new URL(n + '-Shift.glb', folder)).toString('base64'),
);
const html = readFileSync(new URL('gallery.html', import.meta.url), 'utf8');
const license = readFileSync(new URL('../../node_modules/three/LICENSE', import.meta.url), 'utf8');
writeFileSync(
  new URL('InkBloom.html', folder),
  html
    .replace('ASSET_BYTES', () => JSON.stringify(models))
    .replace('BUNDLE_CODE', () => '/* Three.js\n' + license + '*/\n' + bundle.outputFiles[0].text),
);
