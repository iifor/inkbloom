import { afterEach, expect, it } from 'vitest';
import { Scene, Vector3, type InstancedMesh } from 'three';
import { InkPattern, garden, insideInk, inkMultiplier, type InkField, type InkSpirit } from '@/content/ink-pattern';
import { inkControlGroups } from '@/content/ink-controls';
import { InfectionSystem } from '@/systems/combat/infection';
import { inkFighter } from '@/systems/combat/npc-combat';
import { InkPatternFx } from '@/systems/effects/ink-pattern-fx';
import { inkCastPose, localInk } from '@/systems/figures/ink-transition';
import { headless } from './support/headless';

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach(f => f()));

it('keeps three distinct points in stroke order, ages them independently and drops distant ink', () => {
  const p = new InkPattern();
  p.place([0,0,0], 0);
  p.place([1,0,0], 1);
  expect(p.marks).toHaveLength(1);
  p.place([4,0,0], 2);
  p.place([7,0,0], 3);
  p.place([10,0,0], 4);
  expect(p.marks.map(m => m.at[0])).toEqual([4,7,10]);
  p.prune('yongchao', 11, [0,0,0]);
  expect(p.marks.map(m => m.at[0])).toEqual([7,10]);
  p.prune('yongchao', 11, [-6,0,0]);
  expect(p.marks.map(m => m.at[0])).toEqual([7]);
});

it('locks the footprint at G, consumes only old ink, fires once and keeps cooldown across resets', () => {
  const p = new InkPattern();
  const origin: [number,number,number] = [0,0,0];
  expect(p.cast('yongchao', 0, origin)).toBeUndefined();
  p.place([6,0,0], 0);
  const f = p.cast('yongchao', 1, origin)!;
  origin[2] = 5;
  p.place([3,0,5], 1.2);
  expect(f.origin).toEqual([0,0,0]);
  expect(p.marks).toHaveLength(1);
  expect(p.resolve(1.5)).toBeUndefined();
  expect(p.resolve(1.56)).toBe(f);
  expect(p.resolve(1.57)).toBeUndefined();
  p.clear();
  p.place(origin, 2);
  expect(p.cast('feiling', 6.99, origin)).toBeUndefined();
  expect(p.cast('feiling', 7, origin)).toBeTruthy();
  expect([1,2,3,4].map(inkMultiplier)).toEqual([1,1.4,1.8,1.8]);
});

it('runs up a sloped return path, without filling the space between bends or hitting other floors', () => {
  const f: InkField = { model: 'yongchao', marks: [[0,0,-7],[7,4,-7]], origin: [7,4,0] };
  expect(insideInk(f,[3.5,2,-5.5])).toBe(true);
  expect(insideInk(f,[3.5,2,-5.4])).toBe(false);
  expect(insideInk(f,[3.5,0,-7])).toBe(false);
  expect(insideInk(f,[7,4,1.54])).toBe(true);
  expect(insideInk(f,[3,2,-3])).toBe(false);
});

it('flowers bloom at each point, with the interior only for real triangles in either winding', () => {
  const f: InkField = { model: 'feiling', marks: [[-4,0,-3],[4,0,-3],[0,0,-11]], origin: [0,0,0] };
  expect(garden(f.marks)).toBe(true);
  expect(insideInk(f,[0,0,-6])).toBe(true);
  expect(insideInk({ ...f, marks: [...f.marks].reverse() }, [0,0,-6])).toBe(true);
  expect(insideInk(f, [0,3,-6])).toBe(false);
  expect(insideInk(f,[5.99,0,-3])).toBe(true);
  expect(insideInk(f,[3,0,-8])).toBe(false);
  expect(insideInk({...f, marks: f.marks.slice(0,2)},[0,0,-3])).toBe(false);
  expect(garden([[-5,0,0],[0,0,0.3],[5,0,0]])).toBe(false);
});

function setup(model: InkSpirit) {
  const h = headless();
  h.ctx.state.infectedAt = { scene: { kind: 'wild' }, x: 0, y: 0, z: 0 };
  const sys = new InfectionSystem(h.ctx, undefined, true, () => model);
  cleanup.push(() => sys.dispose());
  const p = localInk.get(h.ctx)!.pattern;
  const tick = (t: number) => h.run(t, (dt) => sys.update(dt), 0.01);
  const attack = () => { h.held.add('use'); sys.update(0.01); h.held.clear(); tick(1.08); };
  const cast = () => {
    h.ctx.input.pressed = key => key === 'skill';
    sys.update(0.01);
    h.ctx.input.pressed = () => false;
  };
  const person = (x: number, z: number) => {
    const npc = inkFighter(h.ctx, h.physics, new Vector3(x,0,z), 'resident:pattern-' + x + '-' + z, 'villager');
    cleanup.push(() => npc.dispose());
    return npc;
  };
  h.place(0,0,0);
  tick(0.02);
  return { h, p, tick, attack, cast, person };
}

it('a missed tide stroke still paints, and walking out during the tell avoids its hit', () => {
  const { h, p, tick, attack, cast, person } = setup('yongchao');
  attack();
  h.place(0,0,6);
  expect(p.marks).toHaveLength(1);
  const dodged = person(0,3), struck = person(0.8,2);
  cast();
  tick(0.4);
  expect(struck.hp).toBe(60);
  dodged.position.x = 3;
  tick(0.4);
  expect(dodged.hp).toBe(60);
  expect(struck.hp).toBeCloseTo(33);
  expect(p.pending).toBeUndefined();
});

it('does not stack at bends or strike through walls', () => {
  const { h, p, tick, cast, person } = setup('yongchao');
  p.place([0,0,-6],0);
  p.place([0,0,-3],0);
  p.place([2,0,-3],0);
  const struck = person(0,-3), hidden = person(0,-6);
  h.physics.addBox('cover',new Vector3(-1,0,-5),new Vector3(1,3,-4));
  cast(); tick(0.8);
  expect(struck.hp).toBeCloseTo(60 - 27 * 1.8);
  expect(hidden.hp).toBe(60);
});

it('paints real terrain without triggering a false ranged hit, but never the sky or a wall', () => {
  const { h, p, attack, person } = setup('feiling');
  h.physics.ground = () => 0;
  const bystander = person(1.9,-5);
  h.place(0,0,0,new Vector3(0,-1.6,-5));
  attack();
  expect(p.marks).toHaveLength(1);
  expect(bystander.hp).toBe(60);
  p.clear();
  h.place(0,0,0,new Vector3(0,1,-5));
  attack();
  expect(p.marks).toHaveLength(0);
  h.physics.addBox('wall', new Vector3(-1,0,-3), new Vector3(1,4,-2));
  h.place(0,0,0,new Vector3(0,0,-5));
  attack();
  expect(p.marks).toHaveLength(0);
});

it('records only the primary chain victim and cancels a cast when its owner jumps', () => {
  const { h, p, tick, attack, cast, person } = setup('feiling');
  const main = person(0,-2);
  const side = person(2,-2);
  attack();
  expect(p.marks.map(m => m.at)).toEqual([[0,0,-2]]);
  expect(side.hp).toBeLessThan(60);
  const after = main.hp;
  cast();
  expect(p.pending).toBeTruthy();
  Object.assign(h.ctx.player, { grounded: false });
  tick(0.6);
  expect(p.pending).toBeUndefined();
  expect(main.hp).toBe(after);
  expect(h.log.some(e => e.type === 'ink:pattern' && (e.payload as {stage:string}).stage === 'cancel')).toBe(true);
});

it('clears marks on a model swap or loss of the ink body', () => {
  const h = headless();
  h.ctx.state.infectedAt = { scene:{kind:'wild'}, x:0, y:0, z:0 };
  let model: InkSpirit = 'feiling';
  const sys = new InfectionSystem(h.ctx, undefined, true, () => model);
  cleanup.push(() => sys.dispose());
  const p = localInk.get(h.ctx)!.pattern;
  sys.update(0.01);
  p.place([0,0,0], 0);
  model = 'yongchao';
  sys.update(0.01);
  expect(p.marks).toHaveLength(0);
  p.place([0,0,0], 0);
  h.ctx.state.infectedAt = null;
  sys.update(0.01);
  expect(p.marks).toHaveLength(0);
});

it('reaches the centre of a garden without requiring an enemy at a flower', () => {
  const { p, tick, cast, person } = setup('feiling');
  p.place([-4,0,-3], 0);
  p.place([4,0,-3], 0);
  p.place([0,0,-11], 0);
  const centre = person(0,-6), outside = person(4,-7);
  cast(); tick(0.65);
  expect(centre.hp).toBeCloseTo(60 - 17 * 1.8);
  expect(outside.hp).toBe(60);
});

it('exposes the finisher only on the two paired spirits', () => {
  for (const model of ['yongchao','feiling'] as const)
    expect(inkControlGroups(model).combat.some(([keys]) => keys === 'G')).toBe(true);
  expect(inkControlGroups('mage').combat.some(([keys]) => keys === 'G')).toBe(false);
});

it('aligns the native pose contact with the end of the warning', () => {
  expect(inkCastPose(0)).toBe(0);
  expect(inkCastPose(0.55)).toBeCloseTo(0.38);
  expect(inkCastPose(0.91)).toBeGreaterThan(0.9 - 0.02);
  expect(inkCastPose(1)).toBe(-1);
});

it('batches ground marks, warnings and bloom particles with bounded counts and disposes everything', () => {
  const scene = new Scene(), fx = new InkPatternFx(scene), p = new InkPattern();
  const meshes = scene.children as InstancedMesh[];
  p.place([-5,0,1],0); p.place([0,0,-6],1); p.place([5,0,1],2);
  fx.update(0.01, p, 'feiling', 3, new Vector3(), () => 0);
  expect(meshes).toHaveLength(2);
  expect(meshes.every(m => m.count > 0)).toBe(true);
  const field = p.cast('feiling',3,[0,0,0])!;
  for (let i = 0; i < 15; i++) fx.add({ stage: 'cast', field, remote: i + 1 });
  fx.add({ stage: 'cast', field: { ...field, model: 'yongchao' } });
  for (let i = 0; i < 9; i++) {
    fx.update(0.1);
    for (const m of meshes) expect(m.count > 0 && m.count <= m.instanceMatrix.count).toBe(true);
  }
  fx.update(0.6);
  expect(meshes.every(m => m.count === 0)).toBe(true);
  fx.dispose();
  expect(scene.children).toHaveLength(0);
});
