import { readFile } from 'node:fs/promises';
import { Color, Group, InstancedMesh, Matrix4, PerspectiveCamera, Quaternion, Scene, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import { characterModelPath, defaultLook } from '@/content/characters';
import { PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { InkWings } from '@/systems/figures/ink-wings';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { residentMotions } from '@/systems/figures/resident-models';
import { PoseFrames } from '@/systems/player/pose-frames';
import { PlayerFollowView } from '@/systems/player/spectator';
import type { PlayerSystem } from '@/systems/player/player';
import type { ToolBelt } from '@/systems/tools/tool';
import { headless } from './support/headless';

function flight() {
  const root = new Group(), pilot = new Group(), wings = new InkWings(root);
  const frames = new PoseFrames();
  pilot.userData.characterFigure = true;
  root.add(pilot);
  const socket = new Vector3(0, 1.29, 0.105);
  const draw = (x: number, yaw: number, blend: number, t: number, speed = 0) => {
    pilot.position.set(x, 1500, -1123456.732);
    pilot.rotation.y = yaw + Math.PI;
    const anchor = socket.clone().applyQuaternion(pilot.quaternion).add(pilot.position);
    wings.begin();
    wings.draw({
      x, y: pilot.position.y, z: pilot.position.z, yaw, pitch: 0, walk: 0, stride: 0,
      air: true, glide: false, hurt: 0, dying: -1, t, flight: { blend, bank: 0, pitch: 0 },
    }, anchor, false);
    wings.end();
    frames.capture(root, undefined, pilot.position, '', 1 / 60, undefined, speed);
    return root.getObjectByName('ink-feather-wings') as InstancedMesh;
  };
  return { pilot, frames, socket, draw, dispose: () => wings.dispose() };
}

function read(mesh: InstancedMesh, index: number) {
  const matrix = new Matrix4(), point = new Vector3(), q = new Quaternion(), s = new Vector3(), tint = new Color();
  mesh.getMatrixAt(index, matrix);
  mesh.getColorAt(index, tint);
  matrix.decompose(point, q, s);
  point.add(mesh.position);
  return { point, q, s, tint };
}

it('keeps tiny feather segments in local space even on a distant continent', () => {
  const rig = flight();
  try {
    const mesh = rig.draw(1100001.152, 0.61, 1, 0.66);
    const anchor = rig.socket.clone().applyQuaternion(rig.pilot.quaternion).add(rig.pilot.position);
    for (const i of [0, 1]) {
      expect(read(mesh, i).point.distanceTo(anchor)).toBeLessThan(0.00001);
      const instance = new Matrix4();
      mesh.getMatrixAt(i, instance);
      expect(new Vector3().setFromMatrixPosition(instance).length()).toBeLessThan(60);
    }
    expect(mesh.geometry.getAttribute('uv').count).toBe(mesh.geometry.getAttribute('position').count);
    expect(mesh.geometry.index!.count / 3).toBeLessThan(5760);
    // Each flight feather narrows to one vertex. No collapsed triangles at either end.
    const pos = mesh.geometry.getAttribute('position'), idx = mesh.geometry.index!;
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    let smallest = Infinity;
    for (let j = 0; j < idx.count; j += 3) {
      a.fromBufferAttribute(pos, idx.getX(j));
      b.fromBufferAttribute(pos, idx.getX(j + 1)).sub(a);
      c.fromBufferAttribute(pos, idx.getX(j + 2)).sub(a);
      smallest = Math.min(smallest, b.cross(c).lengthSq());
    }
    expect(smallest).toBeGreaterThan(0);
  } finally { rig.dispose(); }
});

it('interpolates unfolding, beat and flex across a cell edge at cruise speed and restores both instances', () => {
  const rig = flight();
  try {
    const start = 1100000 - 3;
    const a = rig.draw(start, Math.PI - 0.02, 0.47, 0.21);
    const origin = a.position.clone();
    const first = [read(a, 0), read(a, 1)];
    const b = rig.draw(start + 6, -Math.PI + 0.02, 0.51, 0.21 + 1 / 60, 360);
    expect(origin.x).not.toBe(b.position.x);
    const last = [read(b, 0), read(b, 1)];
    const raw = b.instanceMatrix.array.slice(), tint = b.instanceColor!.array.slice();
    for (const alpha of [0, 0.25, 0.5, 0.75, 1]) {
      rig.frames.apply(alpha);
      expect(rig.pilot.position.x).toBeCloseTo(start + 6 * alpha, 6);
      const socket = rig.socket.clone().applyQuaternion(rig.pilot.quaternion).add(rig.pilot.position);
      for (const i of [0, 1]) {
        const { point, q, s, tint } = read(b, i);
        const from = first[i]!, to = last[i]!;
        expect(point.distanceTo(socket)).toBeLessThan(0.00001);
        expect(s.x).toBeCloseTo(from.s.x + alpha * (to.s.x - from.s.x), 5);
        expect(tint.g).toBeCloseTo(from.tint.g + alpha * (to.tint.g - from.tint.g), 6);
        expect(q.normalize().angleTo(from.q.clone().normalize().slerp(to.q.clone().normalize(), alpha))).toBeLessThan(0.001);
      }
      rig.frames.restore();
      expect(b.instanceMatrix.array).toEqual(raw);
      expect(b.instanceColor!.array).toEqual(tint);
    }
    rig.draw(start + 6, 0, 0, 1);
    const reopened = rig.draw(start + 600, 0, 1, 2);
    rig.frames.apply(0);
    expect(read(reopened, 1).point.x).toBeCloseTo(start + 600);
    expect(read(reopened, 1).s.x).toBeCloseTo(1);
    rig.frames.restore();
  } finally { rig.dispose(); }
});

it.each(PLAYER_MODEL_ROSTER.human)('$name lowers both hands near the hips after flying and keeps the legs afloat', async hero => {
  const data = await readFile(new URL('../public/' + characterModelPath(hero.look), import.meta.url));
  const gltf = await sharedGltfLoader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
  const actor = new ResidentFigure(gltf, 0, residentMotions(hero.key));
  actor.applyPlayerLook(defaultLook(hero.look));
  const at = (name: string) => actor.model.getObjectByName(name)!.getWorldPosition(new Vector3());
  const cycle = gltf.animations.find(c => c.name === 'Hover')!.duration;
  const heights: number[] = [];
  try {
    for (let i = 0; i <= 60 + Math.ceil(cycle * 60); i++) {
      actor.poseAt([i < 36 ? 'Flying' : 'Hover'], i / 60);
      if (i < 60) continue;
      heights.push(at('Foot_L').y);
      for (const side of ['_L', '_R']) {
        const upper = at('UpperArm' + side), elbow = at('LowerArm' + side), wrist = at('Fist' + side);
        expect(upper.y - elbow.y).toBeGreaterThan(0.19);
        expect(elbow.y - wrist.y).toBeGreaterThan(0.16);
        expect(Math.abs(wrist.y - at('UpperLeg' + side).y)).toBeLessThan(0.16);
      }
    }
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.015);
  } finally { actor.dispose(); }
});

it('keeps the follow view centred on lateral flight and visible in reverse between ticks', () => {
  const { ctx, place } = headless();
  const camera = new PerspectiveCamera(65, 16 / 9, 0.1, 100), scene = new Scene();
  let visible = false;
  const renderFrame = () => { visible = scene.getObjectByName('local-player-body')!.visible; };
  Object.assign(ctx, { renderer: { scene, camera, renderFrame } });
  Object.assign(ctx.player, {
    currentLook: defaultLook('yanzhou'), flying: true, grounded: false, speed: 360,
    body: { vel: new Vector3(360, 0, 0) },
  });
  const belt = { inHand: () => ({ item: null }) } as ToolBelt;
  const view = new PlayerFollowView(ctx, ctx.player as PlayerSystem, belt);
  const now = vi.spyOn(performance, 'now');
  let time = 1000;
  const step = (x: number, z = 0) => {
    place(x, 30, z);
    ctx.state.clock += 1 / 60;
    camera.position.copy(ctx.player.eye);
    view.update(1 / 60);
  };
  const render = (alpha: number, dx: number, dz: number) => {
    now.mockReturnValue(time += 1000 / 120);
    camera.position.copy(ctx.player.eye);
    camera.position.x -= dx * (1 - alpha);
    camera.position.z -= dz * (1 - alpha);
    view.interpolate(alpha);
    view.render();
  };
  try {
    for (let i = 0; i < 120; i++) {
      step(i * 6);
      render(1, 6, 0);
    }
    step(720);
    for (const a of [0, 0.25, 0.5, 0.75, 1]) {
      render(a, 6, 0);
      expect(Math.abs(view.camera.getWorldDirection(new Vector3()).x)).toBeLessThan(0.0001);
      expect(visible).toBe(true);
    }
    step(720, 6);
    for (const a of [0, 0.15, 0.25, 0.5, 0.75, 1]) {
      render(a, 0, 6);
      expect(visible).toBe(true);
    }
  } finally { now.mockRestore(); view.dispose(); }
});
