import { readFile } from 'node:fs/promises';
import { Group, Object3D, Quaternion, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { attackClipPhase, CONTACT_PHASE, contactPhase, strokeMotion } from '@/content/attack-motion';
import { characterModelPath, defaultLook } from '@/content/characters';
import { HERO_CLASSES, heroCombatKey, PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { roleMove } from '@/content/role-combat';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { GroundSteps } from '@/systems/figures/attack-footwork';
import { duoAttackClips } from '@/systems/figures/duo-attack-pose';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { NativeModelActors } from '@/systems/figures/native-model-actors';
import type { PlayerPose } from '@/systems/figures/player-pose';
import { residentMotions } from '@/systems/figures/resident-models';

const point = (node: Object3D) => node.getWorldPosition(new Vector3());

it.each(PLAYER_MODEL_ROSTER.human)('$name keeps the same footing and release timing in every profession', async hero => {
  const bytes = await readFile(new URL('../public/' + characterModelPath(hero.look), import.meta.url));
  const source = await sharedGltfLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const view = new Group();
  const actors = new NativeModelActors(view);
  const body = new ResidentFigure({ scene: source.scene, animations: duoAttackClips(source.animations) }, 0, residentMotions(hero.key));
  const reference = new ResidentFigure(source, 0, residentMotions(hero.key));
  actors.bindPortrait(hero.key, source, body);
  view.add(body.root);
  const feet = ['Foot_L', 'Foot_R'];
  const left = body.model.getObjectByName('Fist_L')!, right = body.model.getObjectByName('Fist_R')!;
  const steps = new GroundSteps();
  steps.model = hero.key;
  steps.phase = 0.57;
  let release: Object3D | undefined, support: Object3D | undefined;
  const aim = new Vector3(0, 2.7, 8);
  const pose = {
    x: 0, y: 0, z: 0, yaw: Math.PI, pitch: 0.15, walk: 0, stride: 0, air: false, glide: false,
    hurt: 0, dying: -1, t: 0, groundSteps: steps, aimTarget: aim,
    releaseSocket: (node: Object3D, other?: Object3D) => { release = node; support = other; },
  };
  try {
    for (const profession of HERO_CLASSES) {
      const look = { ...defaultLook(hero.look), profession };
      const key = heroCombatKey(look);
      const palms = () => [point(left), point(right)];
      const sample = (part: Partial<PlayerPose>) => {
        actors.begin();
        actors.draw(look, { ...pose, ...part });
        actors.end();
        return palms();
      };
      const charged = sample({ prep: { variant: 'heavy', fraction: 1 } });
      const start = sample({ action: { kind: 'attack', variant: 'heavy', t: 0 } });
      for (let i = 0; i < 2; i++) expect(charged[i]!.distanceTo(start[i]!)).toBeLessThan(1e-5);
      if (profession === 'mage') expect(charged[0]!.distanceTo(charged[1]!)).toBeLessThan(0.2);
      if (profession === 'archer') {
        // Reproduce the full-charge studio angle. Keep the visible palm ahead
        // of the collar and the elbow high enough to read against the silhouette.
        const focus = new Vector3(0, 1.16, 3.25);
        sample({ prep: { variant: 'heavy', fraction: 1 }, aimTarget: focus });
        const elbow = body.model.getObjectByName('LowerArm_R')!;
        const shoulder = body.model.getObjectByName('UpperArm_R')!;
        const head = point(body.model.getObjectByName('Head')!);
        const scale = right.getObjectByName('IndexFinger1_R')!.position.y;
        const palm = right.localToWorld(new Vector3(-0.055, 0.99, -0.246).multiplyScalar(scale));
        expect(palm.y).toBeGreaterThan(head.y - 0.11);
        expect(palm.y).toBeLessThan(head.y);
        expect(palm.z - head.z).toBeGreaterThan(0.05);
        expect(palm.x - head.x).toBeLessThan(-0.05);
        expect(point(elbow).y).toBeGreaterThan(point(shoulder).y - 0.03);
        expect(point(left).z - palm.z).toBeGreaterThan(0.25);

        const joints = [shoulder, elbow, right, left];
        for (const height of [1.16, 7, -5]) {
          const aimTarget = height === 1.16 ? focus : new Vector3(0, height, 8);
          let previous: Quaternion[] | undefined;
          let rotation = 0;
          for (let i = 0; i <= 120; i++) {
            sample({ action: { kind: 'attack', t: i / 120 }, aimTarget });
            const current = joints.map(node => node.quaternion.clone());
            if (previous) for (let j = 0; j < current.length; j++)
              rotation = Math.max(rotation, previous[j]!.angleTo(current[j]!));
            previous = current;
          }
          expect(rotation).toBeLessThan(0.42);
        }
      }
      for (const moving of [false, true]) {
        steps.moving = moving;
        steps.turn = moving ? Math.PI / 2 : 0;
        const offHands: Vector3[] = [];
        for (const variant of [undefined, 'follow', 'heavy'] as const) {
          const move = roleMove(key, variant)!;
          const action = { kind: 'attack' as const, variant, t: contactPhase(key, variant) };
          const before = sample({ action });
          offHands.push(before[0]!);
          const clip = reference.poseAttack(move.clip, attackClipPhase(key, CONTACT_PHASE, variant), steps);
          reference.attackAim.apply(aim, move.kind === 'ranged', CONTACT_PHASE, false, clip,
            strokeMotion(key, variant).beat, moving ? steps.turn : undefined);
          for (const foot of feet) {
            const a = point(body.model.getObjectByName(foot)!);
            const b = point(reference.model.getObjectByName(foot)!);
            expect(a.distanceTo(b)).toBeLessThan(1e-5);
          }
          expect(release === (profession === 'archer' ? left : right)).toBe(true);
          if (profession === 'archer') {
            expect(support === right).toBe(true);
            const axis = new Vector3(0, 1, 0).applyQuaternion(left.getWorldQuaternion(new Quaternion()));
            expect(axis.angleTo(aim.clone().sub(point(left)))).toBeLessThan(0.001);
            expect(point(left).sub(point(right)).angleTo(axis)).toBeLessThan(0.025);
          } else {
            expect(point(right).distanceTo(point(reference.attackAim.releaseSocket!))).toBeLessThan(1e-5);
          }
          sample({ action: { ...action, t: 0.75 } });
          const repeated = sample({ action });
          for (let i = 0; i < 2; i++) expect(repeated[i]!.distanceTo(before[i]!)).toBeLessThan(1e-5);
        }
        if (profession === 'mage') {
          expect(offHands[0]!.distanceTo(offHands[1]!)).toBeGreaterThan(0.22);
          expect(offHands[2]!.distanceTo(offHands[1]!)).toBeGreaterThan(0.1);
        }
      }
      steps.moving = false;
      // Sample the fastest part of the approach at 96 intervals per move.
      // A second acceleration curve used to skip over 23 cm in one interval.
      for (const variant of [undefined, 'follow', 'heavy'] as const) {
        let previous: Vector3[] | undefined;
        let maxStep = 0;
        for (let frame = 0; frame <= 40; frame++) {
          const wrists = sample({ action: { kind: 'attack', variant, t: frame / 96 } });
          if (previous) for (let i = 0; i < 2; i++)
            maxStep = Math.max(maxStep, wrists[i]!.distanceTo(previous[i]!));
          previous = wrists;
        }
        expect(maxStep).toBeLessThan(0.19);
      }
      // A peer sends just yaw and pitch. Matching those angles locally should
      // put both wrists at precisely the same place, even after switching roles.
      const focus = body.attackAim.alongView(pose.x, pose.y, pose.z, pose.yaw, pose.pitch).clone();
      const action = { kind: 'attack' as const, variant: 'heavy' as const, t: contactPhase(key, 'heavy') };
      const local = sample({ action, aimTarget: focus });
      const remote = sample({ action, aimTarget: undefined });
      for (let i = 0; i < 2; i++) expect(local[i]!.distanceTo(remote[i]!)).toBeLessThan(1e-5);
    }
  } finally {
    actors.dispose();
    reference.dispose();
  }
});
