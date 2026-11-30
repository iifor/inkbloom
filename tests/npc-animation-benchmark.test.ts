import { readFile } from 'node:fs/promises';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { it, expect } from 'vitest';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';

it('measures 44 real villager skeletons with full and distant animation cadence', async () => {
  const bytes = await readFile(new URL('../public/models/kaykit/rogue.glb', import.meta.url));
  const source = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const actors = Array.from({ length: 44 }, (_, i) => new ResidentFigure(source, i / 44, undefined, i));
  const results: { distance: number; meanMs: number }[] = [];
  try {
    for (const distance of [0, 60, 0, 60]) {
      for (let f = 0; f < 10; f++) for (const actor of actors) actor.update(1 / 60, false, 'walk', undefined, distance ** 2);
      const start = performance.now();
      for (let f = 0; f < 120; f++) for (const actor of actors) actor.update(1 / 60, false, 'walk', undefined, distance ** 2);
      results.push({ distance, meanMs: (performance.now() - start) / 120 });
    }
    console.log('NPC animation CPU milliseconds per frame:', JSON.stringify(results));
    expect(actors.every(actor => Number.isFinite(actor.model.position.y))).toBe(true);
  } finally {
    for (const actor of actors) actor.dispose();
  }
}, 30000);
