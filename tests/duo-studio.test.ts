import { readFile } from 'node:fs/promises';
import { Box3, Mesh, MeshStandardMaterial, OrthographicCamera, PerspectiveCamera, Scene, ShaderMaterial, SkinnedMesh, Vector3 } from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { characterModelPath, defaultLook } from '@/content/characters';
import { HERO_CLASSES, heroCombatKey, PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { contactPhase } from '@/content/attack-motion';
import { chargeSeconds, roleMove } from '@/content/role-combat';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { DuoStudio } from '@/systems/figures/duo-studio';
import { DuoPreviewActor, heroPreviewEntries, heroPreviewPose } from '@/systems/figures/duo-preview';

// Exercise the actual GLB, materials, actors and gestures without a graphics context.
let stage: Scene, camera: OrthographicCamera;
function visibleGear(scene = stage) {
  const props: Mesh[] = [];
  scene.traverseVisible(node => {
    if (node instanceof Mesh && node.name.startsWith('inkbloom-gear-')) props.push(node);
  });
  return props;
}
function expectHands(prop: Mesh, eye: PerspectiveCamera) {
  const grip = prop.getWorldPosition(new Vector3()).project(eye);
  expect(Math.abs(grip.x), prop.name + ' wrist horizontal').toBeLessThan(1);
  expect(Math.abs(grip.y), prop.name + ' wrist vertical').toBeLessThan(1);
  expect(Math.abs(grip.z)).toBeLessThan(1);
}

function expectInFrame(prop: Mesh) {
  const box = new Box3().setFromObject(prop, true);
  for (const corner of [box.min, box.max]) {
    const ndc = corner.project(camera);
    expect(Math.abs(ndc.x), prop.name + ' horizontal').toBeLessThan(1);
    expect(Math.abs(ndc.y), prop.name + ' vertical').toBeLessThan(1);
  }
}

vi.mock('three', async importOriginal => ({
  ...await importOriginal<typeof import('three')>(),
  WebGLRenderer: class {
    domElement = { parentElement: { clientWidth: 700, clientHeight: 600 }, remove() {} };
    setPixelRatio() {}
    setSize() {}
    clear() {}
    render(scene: Scene, cam: OrthographicCamera) {
      stage = scene;
      camera = cam;
      camera.updateMatrixWorld();
      scene.updateMatrixWorld(true);
    }
    dispose() {}
    forceContextLoss() {}
  },
}));
afterEach(() => { vi.unstubAllGlobals(); });

it.each(PLAYER_MODEL_ROSTER.human)('$name previews every profession on one dressed rig', async hero => {
  const bytes = await readFile(new URL('../public/' + characterModelPath(hero.look), import.meta.url));
  const gltf = await sharedGltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  const studio = new DuoStudio();
  const world = new Scene();
  const eye = new PerspectiveCamera(78, 700 / 600, 0.01, 60);
  const hands = new DuoPreviewActor(world, gltf, hero.key, false);
  world.add(hands.actor.root);
  const poseHands = (look: ReturnType<typeof defaultLook>, motion: string, elapsed = 0) => {
    hands.draw(look, motion, 1 / 30, elapsed, 0, eye);
    world.updateMatrixWorld(true);
    return visibleGear(world);
  };
  const hand = () => stage.getObjectByName('Fist_R')!.getWorldPosition(new Vector3());
  try {
    studio.show(gltf, hero.key);
    for (const profession of HERO_CLASSES) {
      const look = { ...defaultLook(hero.look), profession };
      const key = heroCombatKey(look);
      studio.draw(0.1, 'Idle', 0, look);
      const body = stage.getObjectByProperty('isSkinnedMesh', true) as SkinnedMesh;
      expect(body.material).toBeInstanceOf(MeshStandardMaterial);
      expect(body.geometry.hasAttribute('aCharacterTint')).toBe(true);
      const props = visibleGear();
      expect(props).toHaveLength(profession === 'assassin' ? 2 : 1);
      for (const prop of props) {
        expect(prop.material).toBeInstanceOf(MeshStandardMaterial);
        expectInFrame(prop);
      }
      const held = poseHands(look, 'idle');
      expect(held).toHaveLength(props.length);
      for (const item of held) {
        expect(item.material).toBeInstanceOf(ShaderMaterial);
        expectHands(item, eye);
      }
      const rest = hand();
      const entries = heroPreviewEntries(look);
      expect(entries.map(([id]) => id)).toEqual(['hero-basic', 'hero-follow', 'hero-heavy']);
      for (const [id, title] of entries) {
        const variant = id === 'hero-basic' ? undefined : id === 'hero-heavy' ? 'heavy' : 'follow';
        const move = roleMove(key, variant)!;
        expect(title).toContain(move.name);
        const charge = variant === 'heavy' ? chargeSeconds(move.kind) : 0;
        if (charge) {
          const pose = heroPreviewPose(look, id, charge * 0.5, 1, 0);
          expect(pose.prep).toEqual({ variant, fraction: 0.5 });
          studio.draw(0.1, 'Idle', 0, look, id, charge * 0.5);
        }
        const contact = contactPhase(key, variant);
        const time = charge + move.interval * contact;
        const pose = heroPreviewPose(look, id, time, 1, 0);
        expect(pose.action?.variant).toBe(variant);
        expect(pose.action?.t).toBeCloseTo(contact);
        studio.draw(0.1, 'Idle', 0, look, id, time);
        expect(visibleGear().map(mesh => mesh.uuid)).toEqual(props.map(mesh => mesh.uuid));
        const visible = poseHands(look, id, time);
        expect(visible.map(m => m.uuid)).toEqual(held.map(m => m.uuid));
        for (const prop of visible) {
          expectHands(prop, eye);
          expect(prop.parent?.name).toMatch(/^Fist_[LR]$/);
        }
        expect(hand().distanceTo(rest)).toBeGreaterThan(0.01);
        expect(stage.getObjectByProperty('isSkinnedMesh', true)).toBe(body);
        expect(heroPreviewPose(look, id, charge + move.interval + 0.1, 1, 0).action).toBeUndefined();
        for (const turn of [0, -Math.PI / 4, Math.PI / 4, Math.PI / 2]) {
          studio.draw(1, 'Idle', turn, look, id, 0);
          const framing = camera.top;
          for (let i = 0; i <= 20; i++) {
            studio.draw(1 / 20, 'Idle', turn, look, id, (charge + move.interval) * i / 20);
            expect(camera.top).toBeCloseTo(framing, 4);
            for (const prop of props) expectInFrame(prop);
          }
        }
      }
      studio.draw(0.1, 'Swim', 0, look, 'swim');
      expect(visibleGear()).toHaveLength(0);
      expect(poseHands(look, 'swim')).toHaveLength(0);
      expect(poseHands(look, 'native-Sit_Down')).toHaveLength(0);
      expect(poseHands(look, 'idle')).toHaveLength(props.length);
    }
  } finally {
    studio.dispose();
    hands.dispose();
  }
  stage.traverse(object => { expect(object).not.toBeInstanceOf(Mesh); });
});
