import { readFile } from 'node:fs/promises';
import { Bone, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { PLAYER_MODEL_ROSTER } from '@/content/player-model-roster';
import { characterModelPath, defaultLook } from '@/content/characters';
import { PlayerResponse } from '@/systems/player/player-response';
import { headless } from './support/headless';
import { TUNING } from '@/content/tuning';
import { sharedGltfLoader } from '@/engine/render/gltf-loader';
import { ResidentFigure } from '@/systems/figures/kaykit-villager';
import { residentMotions } from '@/systems/figures/resident-models';

it.each(PLAYER_MODEL_ROSTER.human)(
  '$name keeps pace and support through acceleration and reversal',
  async (hero) => {
    const data = await readFile(new URL('../public/' + characterModelPath(hero.look), import.meta.url));
    const gltf = await sharedGltfLoader.parseAsync(
      data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
      '',
    );
    const actor = new ResidentFigure(gltf, 0, residentMotions(hero.key));
    actor.applyPlayerLook(defaultLook(hero.look));
    const action = (name: string) => actor.mixer.clipAction(gltf.animations.find((c) => c.name === name)!);
    const run = action('Run'),
      sprint = action('Sprint'),
      walk = action('Walk');
    const phase = (a: typeof run) => a.time / a.getClip().duration;
    const joint = (name: string) => actor.model.getObjectByName(name)!.getWorldPosition(new Vector3());
    const dt = 1 / 120;
    let t = 0,
      z = 0;
    const sample = (speed: number) => {
      const stride = Math.min(1.7, Math.abs(speed) / TUNING.player.walkSpeed);
      z += speed * dt;
      t += dt;
      actor.root.position.z = z;
      actor.poseAt([stride > 1.15 ? 'Run' : stride ? 'Walk' : 'Idle'], t, {
        x: 0,
        y: 0,
        z,
        yaw: Math.PI,
        pitch: 0,
        walk: 0,
        stride,
        groundSpeed: Math.abs(speed),
        backpedal: speed < 0,
        air: false,
        glide: false,
        hurt: 0,
        dying: -1,
        t,
      });
    };
    try {
      for (const speed of [TUNING.player.walkSpeed, 2.1, 6, 10, -10, -6, -2.1]) {
        for (let i = 0; i < 90; i++) sample(speed);
        if (Math.abs(speed) <= TUNING.player.walkSpeed) continue;
        const forwardLean: number[] = [];
        let slip = 0,
          samples = 0,
          gap = 0,
          hz = 0;
        for (let i = 0; i < 135; i++) {
          const lastPhase = phase(run),
            before = joint('Foot_L');
          sample(speed);
          const now = phase(run),
            foot = joint('Foot_L');
          if (speed === 10) {
            // Average both shoulders so torso rotation does not change the measured pitch.
            const spine = joint('UpperArm_L').lerp(joint('UpperArm_R'), 0.5).sub(joint('Hips'));
            forwardLean.push((Math.atan2(spine.z, spine.y) * 180) / Math.PI);
            const strideZ = foot.z - joint('Foot_R').z;
            if (Math.abs(strideZ) > 0.35) {
              const swingZ = joint('Fist_L').z - joint('Fist_R').z;
              expect(swingZ * strideZ).toBeLessThan(0);
            }
          }
          hz += ((now - lastPhase + 1.5) % 1) - 0.5;
          gap = Math.max(
            gap,
            foot.distanceTo(joint('LowerLeg_L_end')),
            joint('Foot_R').distanceTo(joint('LowerLeg_R_end')),
          );
          if (sprint.isScheduled()) expect(phase(sprint)).toBeCloseTo(now, 5);
          // The ankle travels at the opposite of world velocity before toe-off.
          if (Math.min(now, lastPhase) >= 0.01 && Math.max(now, lastPhase) <= 0.09) {
            slip = Math.max(slip, Math.abs(foot.z - before.z));
            samples++;
          }
        }
        expect(samples).toBeGreaterThan(3);
        expect(gap).toBeLessThan(0.003);
        expect(slip).toBeLessThan(0.001);
        if (speed === 10) {
          const mean = forwardLean.reduce((sum, pitch) => sum + pitch, 0) / forwardLean.length;
          const range = Math.max(...forwardLean) - Math.min(...forwardLean);
          expect(mean).toBeGreaterThan(15);
          expect(mean).toBeLessThan(18);
          expect(range).toBeGreaterThan(1.5);
          expect(range).toBeLessThan(5);
        }
        if (Math.abs(speed) === 10) {
          expect(sprint.getEffectiveWeight()).toBeCloseTo(1, 5);
          expect(hz / (135 * dt)).toBeCloseTo(speed / 4.5, 4);
        }
      }
      for (let i = 0; i < 130; i++) {
        sample(i < 48 ? Math.min(10, 0.5 * i) : i < 68 ? 10 - 0.5 * (i - 48) : 0);
        const active = [walk, run, sprint].filter((a) => a.isScheduled());
        for (const a of active) expect(phase(a)).toBeCloseTo(phase(active[0]!), 5);
      }
      expect([walk, run, sprint].some((a) => a.isScheduled())).toBe(false);
    } finally {
      actor.dispose();
    }
  },
);

it('banks the torso into a change in travel heading and settles after braking', () => {
  const { ctx } = headless();
  const response = new PlayerResponse(ctx);
  const dt = 1 / 60;
  const torso = new Bone();
  torso.name = 'Torso';
  const pose = () => {
    torso.quaternion.identity();
    response.offset(torso, torso.position, torso.quaternion);
    return torso.rotation.clone();
  };
  try {
    Object.assign(ctx.player, { grounded: true, speed: 0, yaw: 0 });
    response.update(dt, false, 0);
    Object.assign(ctx.player, { speed: 8 });
    for (let i = 1; i <= 8; i++) response.update(dt, false, i * 0.1);
    const bank = pose();
    expect(bank.x).toBeGreaterThan(0);
    expect(bank.z).toBeLessThan(-0.01);
    Object.assign(ctx.player, { speed: 0 });
    response.update(dt, false, 0.8);
    expect(pose().x).toBeLessThan(0);
    for (let i = 0; i < 60; i++) response.update(dt, false, 0.8);
    expect(Math.abs(pose().z) + Math.abs(pose().x)).toBeLessThan(0.00001);
  } finally {
    response.dispose();
  }
});
