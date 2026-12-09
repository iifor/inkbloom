import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../public/models/wild/', import.meta.url));
const catalogue = {};
for (const family of readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
  for (const file of readdirSync(join(root, family.name)).sort()) {
    if (!file.endsWith('.glb')) continue;
    const bytes = readFileSync(join(root, family.name, file));
    const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
    catalogue[family.name + '/' + file.slice(0, -4)] = Object.fromEntries(
      (gltf.animations ?? []).map(animation => [
        animation.name,
        Math.max(0, ...animation.samplers.map(s => gltf.accessors[s.input].max[0])),
      ]).filter(([name, seconds]) => name && seconds > 0),
    );
  }
}
const lines = Object.keys(catalogue).sort().map(key => '  ' + JSON.stringify(key) + ': ' + JSON.stringify(catalogue[key]));
const contents = '{\n' + lines.join(',\n') + '\n}\n';
const target = new URL('../src/content/ink-clips.json', import.meta.url);
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8').replaceAll('\r\n', '\n') !== contents) throw Error('Run node scripts/ink-clips.mjs to update model clips');
} else {
  writeFileSync(target, contents);
}
