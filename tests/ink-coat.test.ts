import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { color } from '@/content/palette';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { ACCENT, inkCoat, SECOND_ACCENT } from '@/systems/combat/ink-coat';
import { InkAnimal } from '@/systems/combat/ink-animal';
import type { Pose } from '@/systems/combat/monster-figure';

describe('the ink coat of imported monsters', () => {
  it('turns the body to ink, the pupils to the accent and keeps teeth pale', () => {
    const coat = inkCoat(new Map([[color('green'), 70], [color('brown'), 15], [color('rock'), 10], [color('ink'), 3], [color('red'), 2]]));
    expect(coat.get(color('green'))).toBe(color('ink'));
    expect(coat.get(color('brown'))).toBe(color('teal'));
    expect(coat.get(color('rock'))).toBe(color('cream'));
    expect(coat.get(color('ink'))).toBe(ACCENT);
    expect(coat.get(color('red'))).toBe(color('yellow'));
  });

  it('keeps a body that was already black in ink, and a ragged textured second colour too', () => {
    expect(inkCoat(new Map([[color('green'), 60], [color('ink'), 40]])).get(color('ink'))).toBe(color('ink'));
    expect(inkCoat(new Map([[color('green'), 60], [color('brown'), 40]]), true).get(color('brown'))).toBe(color('ink'));
  });

  it('paints the eyes in the accent of each monster, and never leaves a stand-in colour behind', async () => {
    const bytes = Uint8Array.from(readFileSync('public/models/wild/cute/Pig.glb'));
    const gltf = await sharedGltfLoader.parseAsync(bytes.buffer, '');
    const material = new THREE.MeshBasicMaterial();
    const pose = (colors: number[], flash = false): Pose => ({ x: 0, y: 0, z: 0, yaw: 0, t: 0, stride: 0, walk: 0,
      attack: -1, hurt: 0, air: false, dying: -1, colors, flash } as unknown as Pose);
    const pigments = (figure: InkAnimal) => {
      const seen = new Set<number>(), lit = new Set<number>();
      figure.root.traverse((node) => {
        if (!(node instanceof THREE.Mesh)) return;
        const pigment = node.geometry.getAttribute('aColor'), pane = node.geometry.getAttribute('aPane');
        for (let i = 0; i < pigment.count; i++) {
          seen.add(pigment.getX(i));
          if (pane.getY(i) === 1) lit.add(pigment.getX(i));
        }
      });
      return { seen, lit };
    };
    const monster = new InkAnimal('cute/Pig', gltf, material, { inked: true });
    const animal = new InkAnimal('cute/Pig', gltf, material);
    try {
      monster.pose(pose([color('red'), color('yellow')]), 1);
      expect(pigments(monster).seen.has(color('ink'))).toBe(true);
      expect([...pigments(monster).lit]).toEqual([color('red')]);
      monster.pose(pose([color('sky'), color('yellow')]), 1);
      expect([...pigments(monster).lit]).toEqual([color('sky')]);
      monster.pose(pose([color('snow')], true), 1);
      expect([...pigments(monster).seen]).toEqual([color('snow')]);
      monster.pose(pose([color('red')]), 1);
      expect([...pigments(monster).lit]).toEqual([color('red')]);
      for (const stand of [ACCENT, SECOND_ACCENT]) expect(pigments(monster).seen.has(stand)).toBe(false);
      animal.pose(pose([color('red')]), 1);
      expect(pigments(animal).lit.size).toBe(0);
    } finally {
      monster.dispose();
      animal.dispose();
      material.dispose();
    }
  });
});
