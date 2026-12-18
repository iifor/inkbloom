// A fixed route through the situations that hitch, for comparing builds: stand, walk, a
// town, a fight with a camp of ink monsters, a realm (in and out) and a fast flight. Every
// stretch is a recorder phase; `scripts/perf-report.ts` prints them side by side, and
// `-- compare <a> <b>` compares two runs. Development builds: `await inkbloom.scenario()`
// once in game. Run it on the same save to compare builds: the route follows the world.
import * as THREE from 'three';
import type { OpenWorld } from '@/modes/open-world';
import type { Action } from '@/content/bindings';
import { TUNING } from '@/content/tuning';
import { wildMonstersInChunk } from '@/world/wilderness/wild-monsters';
import { RealmAtlas } from '@/world/wilderness/realm-sites';
import type { PerfRecorder } from './perf-recorder';

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** Arrival (streaming in after a teleport) is its own phase: it is not walking into a place. */
const ARRIVE_MS = 4000;

export async function runPerfScenario(game: OpenWorld, recorder: PerfRecorder, log = console.info): Promise<object> {
  const { ctx } = game;
  const { player, input, wilderness, combat } = ctx;
  if (!game.loop.isRunning || game.loop.isPaused) throw new Error('Start the game (and close the menu) first');
  const home = player.position.clone();
  const homeYaw = player.yaw;
  const held = new Set<Action>();
  const hold = (a: Action, on: boolean) => {
    input.setHeld(a, on);
    if (on) held.add(a);
    else held.delete(a);
  };
  const release = () => {
    for (const a of held) input.setHeld(a, false);
    held.clear();
  };
  const ground = (x: number, z: number) => wilderness.townAt(x, z)?.y ?? wilderness.heightAt(x, z);
  const teleport = (x: number, z: number, yaw?: number) => {
    player.flying = false;
    player.teleport(new THREE.Vector3(x, ground(x, z) + 0.05, z));
    if (yaw !== undefined) player.yaw = yaw;
  };
  const phases: string[] = [];
  const phase = (name: string) => {
    log(`[perf scenario] ${name}`);
    phases.push(name);
    recorder.phase(name);
  };
  /** Walk for `ms`, sprinting every other stretch and turning a little each stretch. */
  const walk = async (ms: number, turn = 0.35) => {
    for (let elapsed = 0, i = 0; elapsed < ms; elapsed += 4000, i++) {
      hold('forward', true);
      hold('sprint', i % 2 === 1);
      await sleep(Math.min(4000, ms - elapsed));
      player.yaw += i % 2 ? -turn : turn;
    }
    release();
  };
  const skipped: string[] = [];
  const started = performance.now();
  recorder.record({ type: 'scenario', stage: 'start', seed: ctx.state.seed, terrainVersion: ctx.state.terrainVersion, home: [Math.round(home.x), Math.round(home.z)] });
  try {
    phase('stand');
    await sleep(8000);

    phase('walk');
    await walk(20000);

    // The town nearest home: from its centre, walked through.
    const town = wilderness
      .entrancesNear(home.x, home.z, 3)
      .sort((a, b) => Math.hypot(a.x - home.x, a.z - home.z) - Math.hypot(b.x - home.x, b.z - home.z))[0];
    if (town) {
      phase('town:arrive');
      teleport(town.x, town.z, homeYaw);
      await sleep(ARRIVE_MS);
      phase('town');
      await walk(20000, 0.5);
    } else skipped.push('town');

    // The camp with the most ink monsters within six chunks of home, fought with a shield up.
    const size = TUNING.world.chunkSize;
    const hx = Math.floor(home.x / size), hz = Math.floor(home.z / size);
    let camp: { x: number; z: number; n: number } | null = null;
    for (let dx = -6; dx <= 6; dx++)
      for (let dz = -6; dz <= 6; dz++) {
        const monsters = wildMonstersInChunk(wilderness, hx + dx, hz + dz, 0);
        if (monsters.length > (camp?.n ?? 0)) {
          const x = monsters.reduce((a, m) => a + m.x, 0) / monsters.length;
          const z = monsters.reduce((a, m) => a + m.z, 0) / monsters.length;
          camp = { x, z, n: monsters.length };
        }
      }
    if (camp) {
      phase('combat:arrive');
      teleport(camp.x + 14, camp.z, Math.PI / 2);
      await sleep(ARRIVE_MS);
      phase('combat');
      const end = performance.now() + 25000;
      let i = 0;
      while (performance.now() < end && combat.alive) {
        if (combat.shieldLeft < 200) combat.shield(1e6, 30);
        const p = player.position;
        player.yaw = Math.atan2(-(camp.x - p.x), -(camp.z - p.z));
        hold('forward', Math.hypot(camp.x - p.x, camp.z - p.z) > 4);
        input.tap('roleMelee');
        if (++i % 6 === 0) input.tap('skill');
        await sleep(350);
      }
      release();
    } else skipped.push('combat');

    // The nearest realm: through its gate, a walk inside, and out again.
    const atlas = new RealmAtlas(wilderness);
    const search = atlas.clues(home.x, home.z, new Set());
    let next = search.next();
    while (!next.done) next = search.next();
    const site = next.value.sort((a, b) => Math.hypot(a.x - home.x, a.z - home.z) - Math.hypot(b.x - home.x, b.z - home.z))[0];
    const dungeons = ctx.dungeons;
    if (site && dungeons) {
      phase('realm:arrive');
      teleport(site.x + 3, site.z + 3);
      let entered = false;
      for (const until = performance.now() + 15000; !entered && performance.now() < until; await sleep(250))
        entered = player.grounded && dungeons.enterNearest();
      if (entered) {
        phase('realm:enter');
        for (const until = performance.now() + 30000; !dungeons.inside && performance.now() < until; ) await sleep(100);
        phase('realm');
        await walk(15000, 0.6);
        phase('realm:leave');
        input.tap('secondary');
        await sleep(5000);
      } else skipped.push('realm (no gate came into reach)');
    } else skipped.push('realm');

    // A straight, fast flight over unloaded land.
    phase('flight:arrive');
    teleport(home.x, home.z, homeYaw);
    await sleep(ARRIVE_MS);
    phase('flight');
    player.flying = true;
    const x0 = home.x, z0 = home.z, dx = -Math.sin(homeYaw), dz = -Math.cos(homeYaw);
    const t0 = performance.now();
    for (let t = 0; t < 20000; t = performance.now() - t0) {
      const d = (40 * t) / 1000;
      const x = x0 + dx * d, z = z0 + dz * d;
      player.teleport(new THREE.Vector3(x, wilderness.heightAt(x, z) + 30, z));
      await new Promise((done) => requestAnimationFrame(done));
    }
  } finally {
    recorder.phase(null);
    release();
    if (ctx.dungeons?.active) input.tap('secondary');
    teleport(home.x, home.z, homeYaw);
  }
  const summary = { type: 'scenario', stage: 'end', phases, skipped, seconds: Math.round((performance.now() - started) / 1000) };
  recorder.record(summary);
  log('[perf scenario] done', summary);
  return { ...summary, file: recorder.status().file };
}
