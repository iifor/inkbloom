import { readFileSync } from 'node:fs';
import { AnimationMixer, Box3, MeshBasicMaterial, Object3D, Quaternion, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { attackClipPhase } from '@/content/attack-motion';
import { defaultLook } from '@/content/characters';
import { NPC_MODEL_ROSTER, PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { ROLE_ATTACKS, type ModelKey } from '@/content/role-combat';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { AttackFootwork, combatStepSpeed, GroundSteps } from '@/systems/figures/attack-footwork';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { residentMotions } from '@/systems/figures/resident-models';
import { InkAnimal } from '@/systems/combat/ink-animal';

it('advances steps by displacement, reverses for backpedalling and ignores teleports', () => {
  const steps = new GroundSteps();
  steps.advance(0, -0.05, 1 / 60, 0);
  const phase = steps.phase;
  steps.advance(0, 0.05, 1 / 60, 0);
  expect(steps.phase).toBeCloseTo(0);
  expect(steps.turn).toBeCloseTo(0);
  steps.advance(0.05, 0, 1 / 60, 0);
  expect(steps.phase).toBeCloseTo(phase);
  expect(steps.turn).toBeCloseTo(-Math.PI / 2);
  for (const dx of [0, 100]) {
    steps.advance(dx, 0, 1 / 60, 0);
    expect(steps.moving).toBe(false);
    expect(steps.phase).toBeCloseTo(phase);
  }
});

it.each([...NPC_MODEL_ROSTER.human, ...NPC_MODEL_ROSTER.ink])(
  '$name takes grounded walk and run steps at its own attack pace',
  ({ key }) => {
    for (const running of [false, true]) {
      const speed = combatStepSpeed(key, running);
      const steps = new GroundSteps();
      for (let frame = 0; frame < 30; frame++) steps.advance(0, -speed / 60, 1 / 60, 0, key);
      expect(steps.running).toBe(running);
      expect(steps.phase).toBeCloseTo(running ? 0.45 : 0.975);
    }
  },
);

it.each(PLAYER_MODEL_ROSTER.human)(
  '$name keeps each planted boot still during moving attacks',
  async (hero) => {
    const bytes = readFileSync(new URL(`../public/models/${hero.key}.glb`, import.meta.url));
    const source = await sharedGltfLoader.parseAsync(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      '',
    );
    const actor = new ResidentFigure(source, 0, residentMotions(hero.key));
    actor.applyPlayerLook(defaultLook(hero.look));
    actor.root.rotation.y = Math.PI;
    const feet = ['Foot_L', 'Foot_R'].map((name) => actor.model.getObjectByName(name)!);
    const attack = ROLE_ATTACKS[hero.key];
    const dt = 1 / 60;
    try {
      for (const sprint of [false, true]) {
        const speed = combatStepSpeed(hero.key, sprint);
        for (const heading of [0, Math.PI, Math.PI / 2, -Math.PI / 4]) {
          const steps = new GroundSteps();
          const dx = -Math.sin(heading) * speed * dt;
          const dz = -Math.cos(heading) * speed * dt;
          actor.root.position.setScalar(0);
          const anchor = new Vector3();
          const ankle = new Vector3();
          let planted: Object3D | undefined;
          let samples = 0;
          let slip = 0;
          for (let frame = 1; frame * dt < attack.interval * 2; frame++) {
            actor.root.position.x += dx;
            actor.root.position.z += dz;
            steps.advance(dx, dz, dt, 0, hero.key);
            const phase = ((frame * dt) / attack.interval) % 1;
            actor.poseAttack(attack.clip, attackClipPhase(hero.key, phase), steps, frame * dt);
            // Exclude heel strike and toe-off, when the ankle rotates around the sole.
            const contact = steps.phase % 0.5;
            if (contact < 0.1 || contact > 0.43) {
              planted = undefined;
              continue;
            }
            const foot = feet[steps.phase < 0.5 ? 0 : 1]!;
            foot.getWorldPosition(ankle);
            if (foot !== planted) anchor.copy(ankle);
            else {
              slip = Math.max(slip, ankle.distanceTo(anchor));
              samples++;
            }
            planted = foot;
          }
          expect(samples).toBeGreaterThan(40);
          expect(slip, `sprint=${sprint} heading=${heading}`).toBeLessThan(0.003);
        }
      }
    } finally {
      actor.dispose();
    }
  },
);

function transforms(root: Object3D, match: RegExp) {
  const values: number[] = [];
  root.traverse((node) => {
    if (match.test(node.name)) values.push(...node.position.toArray(), ...node.quaternion.toArray());
  });
  expect(values.length).toBeGreaterThan(0);
  return values;
}
function difference(a: number[], b: number[]) {
  return Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));
}

it.each([...NPC_MODEL_ROSTER.human, ...NPC_MODEL_ROSTER.ink])(
  '$name keeps its supporting ankle planted while advancing through repeated attacks',
  async ({ key }) => {
    const path = (key.includes('/') ? 'quaternius/' : 'kaykit/') + key;
    const bytes = readFileSync(new URL('../public/models/' + path + '.glb', import.meta.url));
    const { scene, animations } = await sharedGltfLoader.parseAsync(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      '',
    );
    const mixer = new AnimationMixer(scene);
    mixer.clipAction(animations.find((c) => c.name === 'Idle')!).play();
    mixer.update(0);
    const scale = 1.65 / new Box3().setFromObject(scene, true).getSize(new Vector3()).y;
    const ankles: Object3D[] = [];
    scene.traverse((node) => {
      if (/^foot[_.]?[lr]$/i.test(node.name)) ankles.push(node);
    });
    expect(ankles.length).toBe(2);
    const walk = animations.find((c) => c.name === residentMotions(key).walk.clip)!;
    const attack = animations.find((c) => c.name === ROLE_ATTACKS[key].clip)!;
    for (const sprint of [false, true]) {
      const steps = new GroundSteps(),
        motion = new AttackFootwork(mixer);
      const step = 3 / 240,
        dt = step / combatStepSpeed(key, sprint);
      let previous: Vector3[] | undefined,
        slip = 0;
      for (let i = 0; i <= 240; i++) {
        steps.advance(0, i === 0 ? 0 : -step, dt, 0, key);
        motion.sample(attack, (i % 60) / 60, walk, steps);
        const now = ankles.map((ankle) => ankle.getWorldPosition(new Vector3()).multiplyScalar(scale));
        if (previous) {
          const foot = previous[0]!.y + now[0]!.y < previous[1]!.y + now[1]!.y ? 0 : 1;
          slip += Math.abs(step + now[foot]!.z - previous[foot]!.z);
        }
        previous = now;
      }
      motion.stop();
      expect(slip / 3).toBeLessThan(0.15);
    }
  },
);

it.each([...NPC_MODEL_ROSTER.human, ...NPC_MODEL_ROSTER.ink])(
  '$name keeps stepping through a strike and returns to the planted attack',
  async (model) => {
    const key: ModelKey = model.key;
    const folder = key.includes('/') ? 'quaternius' : 'kaykit';
    const bytes = readFileSync(new URL(`../public/models/${folder}/${key}.glb`, import.meta.url));
    const gltf = await sharedGltfLoader.parseAsync(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      '',
    );
    const material = new MeshBasicMaterial();
    const actor =
      'look' in model
        ? new ResidentFigure(gltf, 0, residentMotions(key))
        : new InkAnimal(model.key, gltf, material);
    const steps = new GroundSteps();
    const sample = (phase: number) => {
      if (actor instanceof ResidentFigure)
        actor.poseAttack(ROLE_ATTACKS[key].clip, attackClipPhase(key, phase), steps);
      else
        actor.pose(
          {
            x: 0,
            y: 0,
            z: 0,
            yaw: 0,
            walk: 0,
            t: 2,
            nativeOnly: true,
            colors: [],
            groundSteps: steps,
            stride: steps.moving ? 1 : 0,
            air: false,
            attack: phase,
            hurt: 0,
            dying: -1,
          },
          1.65,
        );
    };
    try {
      sample(0.38);
      const planted = transforms(actor.root, /upperleg|foot/i);
      const arms = transforms(actor.root, /upperarm|lowerarm/i);
      steps.moving = true;
      for (const running of [false, true]) {
        steps.running = running;
        steps.phase = 0.12;
        sample(0.38);
        const left = transforms(actor.root, /upperleg|foot/i);
        steps.phase = 0.62;
        sample(0.38);
        expect(difference(left, transforms(actor.root, /upperleg|foot/i))).toBeGreaterThan(0.01);
        expect(difference(arms, transforms(actor.root, /upperarm|lowerarm/i))).toBeLessThan(1e-5);
      }
      const chest = actor.root.getObjectByName('chest') ?? actor.root.getObjectByName('Torso')!;
      const aim = chest.getWorldQuaternion(new Quaternion());
      steps.turn = Math.PI / 2;
      sample(0.38);
      expect(aim.angleTo(chest.getWorldQuaternion(new Quaternion()))).toBeLessThan(0.002);
      steps.moving = false;
      sample(0.38);
      expect(difference(planted, transforms(actor.root, /upperleg|foot/i))).toBeLessThan(1e-5);
    } finally {
      actor.dispose();
      material.dispose();
    }
  },
);
