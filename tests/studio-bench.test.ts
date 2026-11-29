import { expect, it } from 'vitest';
import * as THREE from 'three';
import { generateCity } from '@/world/city/layout';
import { villageActivities } from '@/world/city/resident-sites';
import { studioBench } from '@/world/city/studio-bench';
import { Studios } from '@/systems/city/studios';
import { headless } from './support/headless';
import type { Interactable } from '@/game/types';

it('mounts usable pigment benches in generated studios with room for the door and the artisan', () => {
  const layout = generateCity('studio-test', 4242, 3);
  const h = headless();
  const prompts: Interactable[] = [];
  Object.assign(h.ctx, {
    wilderness: { seed: 4242 },
    interactions: {
      add: (item: Interactable) => {
        prompts.push(item);
        return () => prompts.splice(prompts.indexOf(item), 1);
      },
    },
  });
  const studios = new Studios(
    h.ctx,
    layout,
    new Uint8Array(layout.surfaces.length),
    () => 1,
    new THREE.MeshBasicMaterial(),
    new THREE.Group(),
    h.physics,
  );
  const area = villageActivities(layout);
  let installed = 0,
    jobs = 0;
  for (const [i, s] of layout.studios.entries()) {
    const b = layout.buildings[s.building]!,
      bench = studioBench(layout, b);
    const prompt = prompts[i]!;
    if (!bench) {
      expect(prompt.pos.x).toBe(s.door.x);
      continue;
    }
    installed++;
    expect(prompt.pos).toMatchObject({ x: bench.stand.x, z: bench.stand.z });
    expect(
      h.physics.raycast({ x: bench.x, y: bench.top + 2, z: bench.z }, { x: 0, y: -1, z: 0 }, 3),
    ).toBeTruthy();
    expect(
      h.physics.raycast({ x: s.door.x, y: bench.top + 2, z: s.door.z }, { x: 0, y: -1, z: 0 }, 3),
    ).toBeNull();
    expect(
      h.physics.raycast({ x: prompt.pos.x, y: bench.top + 2, z: prompt.pos.z }, { x: 0, y: -1, z: 0 }, 3),
    ).toBeNull();
    const work = area.sites.mage.find((p) => Math.hypot(bench.x - p.x, bench.z - p.z) <= 1.5);
    if (work) {
      jobs++;
      expect(
        (bench.x - work.x) * Math.sin(work.facing!) + (bench.z - work.z) * Math.cos(work.facing!),
      ).toBeCloseTo(Math.hypot(bench.x - work.x, bench.z - work.z));
    }
  }
  expect(installed).toBeGreaterThan(0);
  expect(jobs).toBeGreaterThan(0);
  studios.dispose();
  expect(prompts).toHaveLength(0);
});
