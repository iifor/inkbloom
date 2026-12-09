import { readFileSync } from 'node:fs';
import { MeshBasicMaterial, Object3D, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { attackClipPhase, CONTACT_PHASE, strokeMotion } from '@/content/attack-motion';
import { PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { roleMove } from '@/content/role-combat';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { InkAnimal } from '@/systems/combat/ink-animal';
import { GroundSteps } from '@/systems/figures/attack-footwork';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { residentMotions } from '@/systems/figures/resident-models';
import { followOffset } from '@/systems/player/aim-point';

function bone(root: Object3D, name: RegExp) {
  let found: Object3D | undefined;
  root.traverse(node => { if (name.test(node.name)) found = node; });
  if (!found) throw new Error('Missing bone ' + name);
  return found;
}
const position = (node: Object3D) => node.getWorldPosition(new Vector3());

it.each([...PLAYER_MODEL_ROSTER.human, ...PLAYER_MODEL_ROSTER.ink])(
  '$name aims all available attacks while its planted and moving feet follow the native clip',
  async model => {
    const { key } = model;
    const path = (key.includes('/') ? 'quaternius/' : 'kaykit/') + key;
    const bytes = readFileSync(new URL('../public/models/' + path + '.glb', import.meta.url));
    const asset = await sharedGltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
    const material = new MeshBasicMaterial();
    const actor = 'look' in model ? new ResidentFigure(asset, 0, residentMotions(key)) : new InkAnimal(model.key, asset, material);
    const elbow = bone(actor.root, /^lowerarm[_.]?r$/i);
    const shoulder = bone(actor.root, /^upperarm[_.]?r$/i);
    const wrist = bone(actor.root, /^(hand|fist)[_.]?r$/i);
    const head = bone(actor.root, /^head$/i);
    const feet = ['l', 'r'].map(side => bone(actor.root, new RegExp('^foot[_.]?' + side + '$', 'i')));
    const bow = actor.root.getObjectByName('Ranger_Bow')?.parent;
    const steps = new GroundSteps();
    const yaw = 0.31;
    try {
      if (bow && actor instanceof ResidentFigure) {
        const stringHand = bone(actor.root, /^FistL$/);
        for (const focus of [new Vector3(0, 1.6, -30), new Vector3(-0.4, 2.4, -3)]) {
          actor.root.rotation.y = Math.PI;
          actor.poseAttack('Bow_Draw', 1, steps);
          const drawError = () => position(bow).sub(position(stringHand)).angleTo(focus.clone().sub(position(bow)));
          expect(drawError()).toBeGreaterThan(0.4);
          actor.attackAim.apply(focus, true, 1, true);
          expect(drawError()).toBeLessThan(0.002);
          // A correct ray alone missed the original regression: the head
          // obscured the drawn bow from the default shoulder camera.
          const eye = new Vector3(0, 1.5, 0);
          const camera = new PerspectiveCamera(70, 16 / 9, 0.05, 100);
          camera.position.copy(eye);
          camera.lookAt(focus);
          camera.position.add(followOffset(new Vector3(), key).applyQuaternion(camera.quaternion));
          camera.lookAt(focus);
          camera.updateMatrixWorld();
          const gripX = position(bow).project(camera).x;
          expect(Math.abs(gripX)).toBeLessThan(0.065);
          expect(position(head).project(camera).x - gripX).toBeGreaterThan(0.025);
          expect(head.getWorldDirection(new Vector3()).angleTo(focus.clone().sub(position(head)))).toBeLessThan(0.03);
        }
      }
      for (const variant of [undefined, 'heavy', 'follow', 'alternate', 'alternateHeavy'] as const) {
        const move = roleMove(key, variant);
        if (!move) continue;
        const ranged = move.kind === 'ranged';
        for (const moving of [false, true]) {
          steps.moving = moving;
          steps.phase = 0.62;
          steps.turn = moving ? Math.PI / 2 : 0;
          for (const height of [-1.5, 3.4]) {
            const focus = new Vector3(-1.8, height, -5.4);
            const pose = (aim: boolean) => {
              if (actor instanceof ResidentFigure) {
                actor.root.rotation.y = yaw + Math.PI;
                const clip = actor.poseAttack(move.clip, attackClipPhase(key, CONTACT_PHASE, variant), steps);
                if (aim) actor.attackAim.apply(focus, ranged, CONTACT_PHASE, false, clip,
                  strokeMotion(key, variant).beat, moving ? steps.turn : undefined);
              } else {
                actor.pose({x:0, y:0, z:0, yaw, t:2, walk:0, stride:Number(moving), groundSteps:steps,
                  colors:[], air:false, hurt:0, dying:-1, nativeOnly:true, attack:CONTACT_PHASE, variant,
                  aimTarget:aim ? focus : undefined}, 1.65);
              }
            };
            pose(false);
            const planted = feet.map(position);
            const nativeWrist = position(wrist);
            const nativeHead = head.quaternion.clone();
            pose(true);
            for (const [i, foot] of feet.entries()) expect(position(foot).distanceTo(planted[i]!)).toBeLessThan(1e-5);
            const thrust = key === 'rpg/Rogue';
            const weaponEnd = actor.root.getObjectByName('attack-tip');
            const tip = position(bow ?? ((ranged || thrust) && weaponEnd ? weaponEnd : wrist));
            const base = bow ? bone(actor.root, /^FistL$/) : ranged ? elbow : thrust ? weaponEnd!.parent! : shoulder;
            const direction = (ranged && !bow ? position(wrist) : tip.clone()).sub(position(base));
            const expected = focus.clone().sub(tip);
            if (!ranged && !thrust) {
              // A cut travels across the aim plane, retaining the blade's native elevation.
              direction.y = expected.y = 0;
            }
            expect(direction.angleTo(expected), key + ' ' + move.clip).toBeLessThan(ranged ? 0.002 : 0.17);
            if (weaponEnd && !ranged && !thrust) {
              const end = position(weaponEnd);
              const facing = end.clone().sub(position(weaponEnd.parent!)).setY(0);
              expect(facing.angleTo(focus.clone().sub(end).setY(0)), key + ' ' + move.clip).toBeLessThan(0.18);
            }
            if (key === 'rpg/Cleric' || key === 'rpg/Wizard') expect(weaponEnd!.position.x).toBeLessThan(-0.8);
            if (bow) {
              const bowDirection = new Vector3(0, 0.93, 0.36).applyQuaternion(bow.getWorldQuaternion(new Quaternion()));
              expect(bowDirection.angleTo(expected)).toBeLessThan(0.002);
            }
            pose(false);
            expect(position(wrist).distanceTo(nativeWrist)).toBeLessThan(1e-5);
            expect(head.quaternion.angleTo(nativeHead)).toBeLessThan(0.001);
          }
        }
      }
    } finally { actor.dispose(); material.dispose(); }
  },
);
