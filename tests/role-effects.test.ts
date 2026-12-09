import { describe, expect, it } from 'vitest';
import { Bone, Matrix4, Scene, Vector3, InstancedMesh } from 'three';
import { NativeAttackTrail } from '@/systems/figures/native-attack-trail';
import { roleMove, type MoveVariant } from '@/content/role-combat';
import { PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { RoleStrokes } from '@/systems/effects/role-stroke';

it('follows a moving hand in world space and resets when the skin is reused', () => {
  const root = new Scene(), hand = new Bone(), head = new Bone();
  hand.name = 'WeaponHand'; head.name = 'Head'; root.add(head, hand);
  const trail = new NativeAttackTrail(root), points: number[][] = [];
  const draw = (a: Vector3, b: Vector3) => points.push([a.x,b.x]);
  trail.sample(1,0.2,0,1,draw);
  root.position.x = 2;
  trail.sample(1,0.3,0.1,1,draw); // Translation alone must not choose a limb.
  hand.position.x = 0.3;
  trail.sample(1,0.4,0.2,1,draw);
  expect(points).toEqual([[2,2.3]]);
  root.position.x = 20;
  trail.sample(2,0.5,0.24,1,draw);
  expect(points).toHaveLength(1);
});

const roles = [...PLAYER_MODEL_ROSTER.human, ...PLAYER_MODEL_ROSTER.ink];
it('keeps both string segments attached to the animated grip and drawing hand', () => {
  const scene = new Scene(), strokes = new RoleStrokes(scene);
  const node = new Bone(), drawHand = new Bone();
  const mesh = scene.getObjectByName('role-attack-strokes') as InstancedMesh;
  const matrix = new Matrix4();
  for (const shift of [0, 2]) {
    node.position.set(4 + shift, 2, -2);
    node.rotation.set(0, shift, 1);
    drawHand.position.set(4 + shift, 1.9, -1.5);
    strokes.update(1 / 60, { model: 'rpg/Ranger', fraction: 1, eye: new Vector3(),
      forward: new Vector3(0, 0, -1), socket: { node, drawHand } });
    expect(mesh.count).toBe(3);
    for (const [index, x] of [-1.10, 1.057].entries()) {
      mesh.getMatrixAt(index, matrix);
      const midpoint = node.localToWorld(new Vector3(x, -0.168, -0.07)).lerp(drawHand.position, 0.5);
      expect(new Vector3().setFromMatrixPosition(matrix).distanceTo(midpoint)).toBeLessThan(1e-5);
    }
  }
  strokes.update(1 / 60);
  expect(mesh.count).toBe(0);
  strokes.dispose();
});
const variants: (MoveVariant | undefined)[] = [undefined, 'follow', 'alternate', 'heavy', 'alternateHeavy'];
it('keeps the arc in the same place at the same elapsed time at 30, 60 and 120 Hz', () => {
  const sample = (fps: number) => {
    const scene = new Scene(), strokes = new RoleStrokes(scene);
    strokes.add({ model: 'knight', stage: 'release', variant: 'heavy', at: new Vector3(),
      direction: new Vector3(0, 0, -1), end: new Vector3(0, 0, -2) });
    for (let frame = 0; frame < fps / 10; frame++) strokes.update(1 / fps);
    const mesh = scene.getObjectByName('role-attack-strokes') as InstancedMesh;
    const matrices = Array.from(mesh.instanceMatrix.array.slice(0, mesh.count * 16), n => Math.round(n * 1e5));
    strokes.dispose();
    return matrices;
  };
  const reference = sample(60);
  expect(reference.length).toBeGreaterThan(0);
  expect(sample(30)).toEqual(reference);
  expect(sample(120)).toEqual(reference);
});

it.each(['release','impact'] as const)('draws a distinct %s silhouette for every playable model', stage => {
  const paths = roles.map(({key}) => {
    const scene = new Scene(), strokes = new RoleStrokes(scene);
    strokes.add({model:key, stage, at:new Vector3(), direction:new Vector3(0,0,-1), end:new Vector3(0,0,-12)});
    strokes.update(0.085);
    const mesh = scene.getObjectByName('role-attack-strokes') as InstancedMesh;
    const path = Array.from({length:mesh.count}, (_, i) => mesh.instanceMatrix.array
      .slice(i*16+12, i*16+15).map(v => Math.round(v*1000)).join(',')).join('|');
    strokes.dispose();
    return path;
  });
  expect(new Set(paths).size).toBe(roles.length);
});

describe.each(roles)('$name attack feedback', ({ key }) => {
  for (const variant of variants.filter(v => roleMove(key, v))) {
    it(`draws and clears the entire ${variant ?? 'normal'} stroke, including a vertical strike`, () => {
      const scene = new Scene(), strokes = new RoleStrokes(scene);
      const mesh = scene.getObjectByName('role-attack-strokes') as InstancedMesh;
      const eye = new Vector3(2, 5, 4), forward = new Vector3(0, 1, 0);
      const event = { model: key, variant, at: eye, direction: forward, end: new Vector3(2, 10, 4) };
      const heavy = variant === 'heavy' || variant === 'alternateHeavy';
      const stages = heavy ? ['ready', 'charged', 'release', 'impact'] as const : ['ready', 'release', 'impact'] as const;
      for (const stage of stages) {
        strokes.add({ ...event, stage });
        strokes.update(1 / 60);
        strokes.update(1 / 60);
        expect(mesh.count).toBeGreaterThan(0);
        expect(mesh.instanceMatrix.array.slice(0, mesh.count * 16).every(Number.isFinite)).toBe(true);
        for (let i = 0; i < 30; i++) strokes.update(1 / 60);
        expect(mesh.count).toBe(0);
      }
      if (heavy) {
        strokes.update(1 / 60, { model: key, variant, fraction: 1, eye, forward });
        expect(mesh.count).toBeGreaterThan(0);
        strokes.update(1 / 60);
        expect(mesh.count).toBe(0);
      }
      strokes.dispose();
    });
  }
});
