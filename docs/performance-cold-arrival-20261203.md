# Cold town arrival, 2026-12-03

## Cause and change

On baseline `ba37d6f`, the first cold flight frame spent 16.3 ms generating a town layout on the main thread, even though its worker was already generating the same layout. The whole game update was 53.8 ms. The previous batch had also captured a 24.4 ms synchronous layout within a 67.7 ms update.

High flight now waits for the worker's early layout when a bounded local terrain survey places the player safely above nearby scenery. The survey uses the actual city grid, includes nearby higher ground and conservative house/tree reach and height allowances, and is reused while the player remains in the same grid cell. It samples 324 heights regardless of village size. On the measured route it cost 0.8-1.2 ms, was reused on the next frame, and the early layout arrived at frame 2.

Walking, low flight, descent to the clearance bound, explicit town entry and unavailable/failed workers retain immediate collision preparation. The existing scene build budget consumes the worker's geometry as before. No NPC, combat or player interaction is disabled.

This extends the same optimization principle beyond animation: reuse unchanged results and avoid duplicating work already in progress, while retaining the updates needed for nearby interaction and collisions.

## Validation

- The shared worktree and isolated candidate each passed 73 tests: approach clearance (8), flight streaming (10), city worker streaming (5), early layout (3), colliders (4), worker transport (1), physics (20), cooperative streaming (4), friends (9) and travel altars (9).
- New tests compare every vertex of generated full/far scenery and rotated collider corners against the clearance bound on uneven terrain, exercise fractional world offsets, nearby hills and fixed survey size, and cover cached high flight, descent, walking, failed workers and explicit entry.
- Both TypeScript checks passed. The isolated production build passed with 340 modules and the existing bundle-size advisory.
- Ego Lite: a village loaded along the flight route had nine district LODs and 230 buildings. Actual W-key walking advanced 14.24 m after landing; the player remained grounded and WebGL error was zero. See `walk-check.json` and `streamed-village.png`.
- Unrelated arrival/save changes in the shared SceneManager file remain local and are excluded from this commit.

## Measurements and limits

Same approximately 4.86 km route, seed 4242, high quality, 3840 x 2160 viewport and normal dynamic resolution governor. Rain, wetness and cloud were forced to 1; snow, fog and thunder to 0. Each sample lasted 90 seconds, used native RAF, stayed focused and visible, and had no disjoint GPU timer queries. The authorized Watch card review loop was paused per sample and restored in `finally`. Tests, typechecks and builds had finished before the final samples.

| Sample | Frames | CPU p99 / max | RAF p99 / max | GPU p99 / max | >50 ms CPU / RAF / GPU |
| --- | ---: | --- | --- | --- | --- |
| Before, CPU profiler and per-draw diagnostics | 4,962 | 25.5 / 53.8 ms | 30.5 / 55.2 ms | 17.43 / 48.32 ms | 1 / 1 / 0 |
| After, same diagnostics | 4,949 | 24.7 / 54.5 ms | 30.5 / 55.4 ms | 18.73 / 44.76 ms | 1 / 2 / 0 |
| After, no CPU profiler, per-draw diagnostics retained | 4,933 | 25.9 / 57.7 ms | 30.7 / 60.3 ms | 18.76 / 41.16 ms | 2 / 5 / 0 |
| After, no CPU profiler or per-draw wrappers | 4,969 | 24.1 / 41.6 ms | 29.8 / 46.6 ms | 18.67 / 28.55 ms | 0 / 0 / 0 |

With identical diagnostic settings, the first update fell from 53.8 to 39.4 ms. Its synchronous layout was replaced by a 1.2 ms clearance check. The lightweight final run's first update was 38.6 ms; it recorded zero Long Tasks and zero Long Animation Frames. These are individual samples, not proof of a stable whole-game FPS gain or complete acceptance. The final row has less instrumentation and must not be compared as an isolated code-effect percentage against the first row.

The per-draw diagnostic wraps many GL calls, records timing and allocates argument arrays. It is useful for locating rendering stalls but can itself influence allocation/GC. In the baseline's 28 ms shadow-render event, the CPU profile contained six GC samples and one matrix-update sample; it captured no GL call over 5 ms. The earlier long GPU draw did not repeat in these runs. Interval-weighting across large CPU-profiler sampling gaps can misattribute time; `sample-counts.mjs` reports actual samples inside each event instead.

Other diagnostic runs still showed a roughly 41 ms monster path-planning event, render/terrain tails and traveller construction up to 24.3 ms. The path probe's `pending` value only counts detour jobs, not all coarse-path jobs, so a zero value does not establish that the path queue was empty. In the lightweight run, a chunk generator step still took 28.5 ms and traveller updates reached 17.1 ms. Resident creation repeatedly scans skinned vertices for sizing and sole support, making unchanged geometry preparation a further candidate for this optimization class.

No roughly 0.85-second GPU stall occurred in these samples, but the broad smoothness goal remains open. This batch does not establish crowded-village acceptance, repeatable long-duration GPU acceptance or connected-server behavior; the local traveller-plan service on port 5195 was unavailable.

Artifacts: `artifacts/draw-cold-20261203/`, including the four `flight-*.json` samples and metrics, worker messages, diagnostic CPU profiles, immutable browser rounds and the walking check. Candidate build: `artifacts/draw-cold-candidate-20261203/`.
