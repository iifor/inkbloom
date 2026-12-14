import { expect, it } from 'vitest';
import { Bone, InstancedMesh, Matrix4, Scene, Vector3 } from 'three';
import { color } from '@/content/palette';
import { roleArea } from '@/content/role-area';
import type { ModelKey, MoveVariant } from '@/content/role-combat';
import { roleStroke, RoleStrokes } from '@/systems/effects/role-stroke';
import { headless } from './support/headless';

const at = new Vector3(0, 1.5, 0), end = new Vector3(0, 0, -12);
const direction = new Vector3(0, 0, -1);
function sample(seconds: number, draw: (fx: RoleStrokes) => void) {
  const scene = new Scene(), fx = new RoleStrokes(scene);
  const mesh = scene.getObjectByName('role-attack-strokes') as InstancedMesh;
  draw(fx);
  fx.update(seconds);
  const pigments = new Set<number>(), matrix = new Matrix4();
  let extent = 0;
  const count = mesh.count;
  for (let i = 0; i < count; i++) {
    mesh.getMatrixAt(i, matrix);
    extent = Math.max(extent, Math.abs(matrix.elements[12]));
    pigments.add(mesh.instanceColor!.getX(i));
  }
  fx.update(0.6);
  expect(mesh.count).toBe(0);
  fx.dispose();
  return { pigments, extent, count };
}

function release(model: ModelKey, variant?: MoveVariant, seconds = 0.095) {
  return sample(seconds, fx => fx.add({ model, variant, stage: 'release', at, muzzle: at, end, direction }));
}

it('narrows the sword arc to a thrust and opens the charged sweep beyond either edge', () => {
  const model = 'inkbloom/Yanzhou';
  const cut = release(model), thrust = release(model, 'follow'), sweep = release(model, 'heavy');
  expect(cut.extent).toBeGreaterThan(0.6);
  expect(thrust.extent).toBeLessThan(0.45);
  expect(sweep.extent).toBeGreaterThan(1.4);
  for (const stroke of [cut, thrust, sweep]) expect(stroke.pigments.has(color('teal'))).toBe(true);
});

it('keeps violet and blue echoes close on the thrust and doubles the slash on the finisher', () => {
  const thrust = release('assassin'), slash = release('assassin', 'follow'), cross = release('assassin', 'heavy');
  expect(slash.extent).toBeGreaterThan(thrust.extent);
  expect(cross.extent).toBeGreaterThan(slash.extent);
  expect(cross.count).toBeGreaterThan(slash.count);
  for (const stroke of [thrust, slash, cross]) {
    expect(stroke.pigments.has(color('purple'))).toBe(true);
    expect(stroke.pigments.has(color('sky'))).toBe(true);
  }
});

it('gives the mage a pinpoint shot and a wider petal field on each stronger cast', () => {
  const model = 'inkbloom/Zhutang';
  expect(release(model).extent).toBeLessThan(0.3);
  for (const variant of ['follow', 'heavy'] as const) {
    const bloom = release(model, variant, 0.135);
    expect(bloom.extent).toBeCloseTo(roleArea(model, variant)!.radius, 1);
    expect(bloom.pigments).toEqual(new Set([color('red'), color('pink'), color('yellow')]));
  }
});

it('binds a drawn arrow to the hero hand without needing Ranger bow bones', () => {
  const scene = new Scene(), fx = new RoleStrokes(scene), node = new Bone();
  const mesh = scene.getObjectByName('role-attack-strokes') as InstancedMesh;
  const matrix = new Matrix4();
  for (const x of [0, 3]) {
    node.position.set(x, 1.5, -0.3);
    fx.update(1 / 60, { model: 'archer', variant: 'heavy', fraction: 1, eye: at, forward: direction, socket: { node } });
    expect(mesh.count).toBeGreaterThan(0);
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      const local = new Vector3().setFromMatrixPosition(matrix).sub(node.position);
      expect(Math.abs(local.x)).toBeLessThan(0.08);
      expect(Math.abs(local.z)).toBeLessThan(0.5);
    }
  }
  fx.dispose();
});

it('leaves the hero string to the gear mesh and draws the arrow between the hands', () => {
  const scene = new Scene(), fx = new RoleStrokes(scene), node = new Bone(), drawHand = new Bone();
  const mesh = scene.getObjectByName('role-attack-strokes') as InstancedMesh;
  node.position.set(0, 1.4, -0.6);
  drawHand.position.set(0, 1.4, 0);
  fx.update(1 / 60, { model: 'archer', variant: 'heavy', fraction: 1, eye: at, forward: direction, socket: { node, drawHand } });
  const matrix = new Matrix4();
  expect(mesh.count).toBe(3);
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, matrix);
    expect(new Vector3().setFromMatrixPosition(matrix).y).toBeCloseTo(1.4);
  }
  fx.dispose();
});

it('shows the gold and teal wave only after the charged arrow arrives', () => {
  for (const variant of [undefined, 'follow', 'heavy'] as const) {
    const shot = release('archer', variant);
    expect(shot.extent).toBeLessThan(0.3);
    expect(shot.pigments.has(color('yellow'))).toBe(true);
    expect(shot.pigments.has(color('teal'))).toBe(true);
    const result = release('archer', variant, 0.21);
    if (variant === 'heavy') expect(result.extent).toBeCloseTo(roleArea('archer', variant)!.radius, 1);
    else expect(result.count).toBe(0);
  }
});

it.each(['inkbloom/Zhutang', 'archer'] as const)('%s never creates fields on air, simulated shots or extra contacts', model => {
  const { ctx } = headless();
  const miss = sample(0.405, fx => {
    ctx.events.on('role:stroke', event => fx.add(event));
    roleStroke(ctx, model, 'release', at, direction, undefined, 'heavy');
  });
  expect(miss.count).toBe(0);
  const event = { model, variant: 'heavy', at, muzzle: at, end, direction } as const;
  const simulated = sample(0.15, fx => fx.add({ ...event, stage: 'release' }, 0.82, true));
  expect(simulated.extent).toBeLessThan(0.3);
  const contacts = sample(0.09, fx => {
    for (let i = 0; i < 5; i++) fx.add({ ...event, stage: 'impact', at: end });
  });
  expect(contacts.count).toBeGreaterThan(0);
  expect(contacts.extent).toBeLessThan(0.3);
  expect(contacts.count).toBeLessThanOrEqual(60);
});
