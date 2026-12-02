import { PerspectiveCamera, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { engineView } from '@/shell/ai-perception';
import { headless } from './support/headless';

it('reports visible engine objects from the player eye independently of the spectator', () => {
  const { ctx, physics, place } = headless();
  place(0, 0, 0);
  const camera = new PerspectiveCamera(70, 1, 0.1, 100);
  camera.rotation.y = Math.PI;
  camera.updateMatrixWorld();
  const item = (x: number, z: number) => ({
    scene: 'wild',
    pos: new Vector3(x, 0, z),
    radius: 2,
    label: () => '采集',
    activate() {},
  });
  const front = item(2, -8);
  Object.assign(ctx, {
    renderer: { camera },
    interactions: { registered: [front, item(0, 8), item(0, -90)], focused: null },
  });
  const sample = engineView(ctx);
  const first = sample().objects;
  expect(first).toHaveLength(1);
  expect(first[0]!.rightDeg).toBeGreaterThan(0);
  front.pos.z -= 1;
  expect(sample().objects[0]).toMatchObject({ id: first[0]!.id, position: [2, 0, -9] });
  physics.addBox('wall', { x: -2, y: 0, z: -5 }, { x: 3, y: 4, z: -4 });
  expect(sample().objects).toHaveLength(0);
});
