# Navigation frame budgeting

This batch continues the performance goal beyond idle animations. It fixes synchronous fine-grid searches that bypassed the existing monster path budget, and applies the same treatment to civilian walking, combat approach, and village alarm routes. Whole-game stutter is not yet fully resolved.

## Cause and changes

The preceding rainy-flight profiles caught `localDetour → findPath → findPathSteps → walkable/sample` inside a 58.7 ms city monster update, within a 77.3 ms game step. An unprofiled repeat also caught a 45.4 ms wild-monster update in a 52.7 ms game step. Ordinary monster routes already yielded, but body-sized collision detours synchronously drained the entire search.

- Fine-grid searches now yield every 16 expanded cells. Floor samples remain cached within each search. Default coarse-search cadence is unchanged.
- Monster avoidance and ordinary routes share the existing 1.5 ms / 12-step budget. Round-robin service prevents either queue from starving. Goals and origins are copied; death, changed destination, teleport, knockback, attack, jump, or scene disposal cancel obsolete detours.
- Walking NPCs and alarm routes share one queue per `NpcBattles`, advanced once per game clock value. Budget does not multiply by the number of NPCs. Owner death/disposal cancels unfinished work.
- Alarm repair, long-distance partial routing, and physical fallback all yield. Successful obstacle repair retains the previous eight-second route hold; normal replanning retains two seconds.
- Existing player movement, collision, attacking, retreating, and animation are still updated normally while routes are prepared.

## Verification

- Isolated candidate based on `3a679d8`: 95 tests in 10 files passed, TypeScript passed, production build passed. Existing bundle-size advisory remains.
- Shared working tree: the same 10 files passed 95 cases before the final alarm hold correction; the corrected alarm and budget tests passed 39 cases including one new case, covering 96 distinct cases in total. Final TypeScript passed. The additional shared-tree navigation case belongs to pre-existing planet work.
- New tests cover bounded fine-grid chunks, wall clearance, exact destination, 40-owner fairness, unreachable monster detours, defeat/goal/teleport cancellation, one NPC budget per game frame, obsolete alarm goals, and retaining repaired alarm routes.
- Existing tests cover melee pursuit around walls, ranged retreat, village expeditions, alarm response, personal space, stairs, and returning home.
- Shared files containing unrelated infection and planet changes were preserved. Only this candidate's navigation changes are included in the commit.

## Browser measurements

Ego Lite, native RAF, WebGL timer queries, high quality, 3840 × 2160 viewport with the normal automatic resolution governor. Rain / wetness / cloud fixed at 1, snow / fog / thunder at 0. Both samples remained visible and focused. Watch card review was paused under existing authorization and restored in `finally` after each measurement, then verified running before closing the test page.

| Sample | Frames | CPU p99 / max | RAF interval p99 / max | GPU p99 / max | >50 ms CPU / RAF / GPU |
| --- | ---: | --- | --- | --- | --- |
| Previous committed code, rainy flight 90 s | 4,991 | 24.7 / 58.9 ms | 28.6 / 62.8 ms | 16.54 / 31.27 ms | 2 / 3 / 0 |
| Candidate, rainy flight 90 s | 4,972 | 24.2 / 61.9 ms | 28.8 / 78.9 ms | 16.17 / 34.32 ms | 2 / 3 / 0 |
| Current complete working tree, rainy village 60 s | 3,366 | 18.3 / 34.4 ms | 24.0 / 41.4 ms | 19.51 / 33.18 ms | 0 / 0 / 0 |

Flight covered about 4.86 km on the same route as the preceding sample. All five towns used completed worker geometry. There were 145 monster planner calls with a pending physical detour; none exceeded 3 ms. The maximum monster planner call was 7.4 ms with no pending physical detour. NPC queue maximum was 1.1 ms across 96 active calls. These observations demonstrate bounded avoidance work, not an end-to-end FPS improvement: total flight tail latency is similar and still contains long frames.

The integrated village used the existing seed-173 world, town `c2_1`, with 223 residents in its population, 49 registered NPCs at start, and 42–44 allocated resident models during sampling. The player walked about 35 m, remained in the village, and ended grounded with WebGL error 0. Of 3,366 frames, 3,347 used a 3840 × 2160 render buffer; the first 19 used smaller buffers during the normal governor transition. NPC queue maximum was 1.2 ms across 103 active calls. There were no Long Tasks or Long Animation Frames in this sample. This is a different scene and seed, not a direct before/after flight comparison.

## Remaining limits and next investigation

The candidate flight still had a 61.9 ms first step on cold arrival and a 58.3 ms step later. The latter included 29.3 ms in scenes and a 21 ms timing interval attributed to the character panel. That interval alone does not establish panel computation as the cause; GC or scheduling can occur inside the measured interval. The next investigation should capture CPU samples around these remaining tails before changing those systems.

No ~0.85 s GPU query occurred in these samples, but a short sample does not establish that all intermittent stalls are eliminated. AI traveller-plan backend calls to local port 5195 were unavailable; these are offline client checks, not connected-server acceptance. Candidate flight preceded the final alarm hold correction; the full working-tree village sample, final tests and build include that correction.

Raw artifacts: `artifacts/path-work-20261203/flight-candidate.json`, `crowd-root.json`, `crowd-root.png`, `round-01.mjs` through `round-08.mjs`, and `probe.mjs`. The preceding baseline is `artifacts/ground-work-20261203/flight-unprofiled.json`.
