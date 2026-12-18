// `window.inkbloom` in development builds: drive the game from the console or from automated
// browser checks without needing pointer lock. Not shipped in production builds.
import * as THREE from 'three';
import type { OpenWorld } from '@/modes/open-world';
import { CityScene } from '@/systems/city/city-scene';
import { FigureLineup, type LineupAct } from '@/systems/figures/lineup';
import { profileLoop } from './profile-loop';
import { PerfRecorder } from './perf-recorder';
import { runPerfScenario } from './perf-scenario';

export function installDevTools(game: OpenWorld): void {
  if (!import.meta.env.DEV) return;
  const { ctx, scenes } = game;
  // Always-on stall recording, except in AI iframes or with ?perf=0.
  const params = new URLSearchParams(location.search);
  const recorder = params.get('perf') === '0' || params.has('embedded') || params.has('ai') ? null : new PerfRecorder(game);
  recorder?.start();
  const api = {
    /** The stall recorder: `perf.status()`, `perf.mark('note')` (F8 in game). Records are
     * written to artifacts/perf/<session>.jsonl; summarise with scripts/perf-report.ts. */
    perf: recorder,
    /** Play the fixed performance route (stand, walk, town, fight, realm, flight) and record
     * each stretch as a phase; compare runs with scripts/perf-report.ts -- compare. */
    scenario() {
      if (!recorder) throw new Error('The stall recorder is off (?perf=0)');
      return runPerfScenario(game, recorder);
    },
    game,
    ctx,
    /** Move the player; y defaults to the ground. */
    teleport(x: number, z: number, y?: number) {
      // inside a town the land lies just under its paving
      const ground = ctx.wilderness.townAt(x, z)?.y ?? ctx.wilderness.heightAt(x, z);
      ctx.player.teleport(new THREE.Vector3(x, y ?? ground + 0.05, z));
    },
    look(yaw: number, pitch = 0) {
      ctx.player.yaw = yaw;
      ctx.player.pitch = pitch;
    },
    fly(on = true) {
      ctx.player.flying = on;
    },
    /** Go to the main street of the town nearest the player. */
    enterNearestCity() {
      const p = ctx.player.position;
      const e = ctx.wilderness
        .entrancesNear(p.x, p.z, 1)
        .sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))[0];
      if (!e) throw new Error('No town nearby');
      scenes.enterCity(e);
      return e.cityId;
    },
    exitCity() {
      scenes.enterWild();
    },
    /** Advance the simulation by n frames synchronously. */
    step(frames = 1) {
      for (let i = 0; i < frames; i++) game.loop.step(1 / 60);
    },
    info() {
      const p = ctx.player.position;
      const scene = scenes.active;
      return {
        scene: scene.ref,
        name: scene.name,
        pos: [p.x, p.y, p.z].map((v) => Math.round(v * 100) / 100),
        yaw: ctx.player.yaw,
        completed: scene instanceof CityScene ? scene.completed : null,
        inventory: { ink: ctx.state.inventory.ink },
        focused: ctx.interactions.focused?.label() ?? null,
        colliders: scene.physics.boxCount,
      };
    },
    async save() {
      await game.save.flush();
    },
    /** The playtest report as Markdown (what the pause menu exports). */
    report() {
      return game.playtest.report();
    },
    /** Stand the player characters and monsters in a row in front of the camera, acting out
     * their poses (or holding one act); `lineup(false)` takes them away. */
    lineup(on: boolean | LineupAct = true) {
      if (on === false) {
        lineup?.dispose();
        lineup = null;
        return;
      }
      if (!lineup) {
        const l = (lineup = new FigureLineup(ctx));
        let last = performance.now();
        const tick = (now: number): void => {
          if (lineup !== l) return;
          l.update(Math.min(0.1, (now - last) / 1000));
          last = now;
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }
      lineup.place();
      lineup.act = on === true ? 'cycle' : on;
    },
    /** GPU milliseconds per render pass, each drawn n times and waited for. */
    benchPasses: (n = 20) => ctx.renderer.benchPasses(n),
    /** Where a frame's time goes, averaged over `seconds`: each system's update on the CPU and
     * each render pass on the GPU (timer queries), in milliseconds per frame. */
    async profile(seconds = 4) {
      const { cpu, gpu, frames, steps, calls, triangles, manual, elapsedMs, timing } = await profileLoop(
        game.loop,
        ctx.renderer,
        seconds,
      );
      const per = (m: Map<string, number>, n: number) =>
        Object.fromEntries(
          [...m]
            .sort((a, b) => b[1] - a[1])
            .map(([k, v]) => [k, Math.round((v / Math.max(1, n)) * 100) / 100]),
        );
      const size = ctx.renderer.renderer.getDrawingBufferSize(new THREE.Vector2());
      return {
        hidden: manual,
        timing,
        mode: manual ? 'paced-60hz' : 'animation-frame',
        fps: Math.round((frames * 1000) / elapsedMs),
        elapsedMs: Math.round(elapsedMs),
        frames,
        steps,
        drawingBuffer: `${size.x}x${size.y}`,
        calls: Math.round(calls / Math.max(1, frames)),
        triangles: Math.round(triangles / Math.max(1, frames)),
        cpu: per(cpu, steps),
        gpu: per(gpu, ctx.renderer.gpuFrames),
        gpuTotal:
          Math.round(
            ([...gpu.values()].reduce((a, b) => a + b, 0) / Math.max(1, ctx.renderer.gpuFrames)) * 100,
          ) / 100,
      };
    },
  };
  let lineup: FigureLineup | null = null;
  (window as unknown as { inkbloom: typeof api }).inkbloom = api;
}
