# Resident preparation, 2026-12-03

## Change

Baseline `dca7c7c` traversed every posed character vertex three times during resident construction: once to fit height, once to find the foot threshold, and once to select boot vertices. Each traversal repeated native skinning. This was visible in the previous flight's traveller-update samples.

`sampleSolePose` now measures the bounds and double-precision vertex heights in one pass. SoleSupport selects its small boot set from those heights. Resident fitting reuses this pose when all relevant bones follow the model and a positive uniform fit cannot change boot membership. Detached/external skeletons, unusual geometry, materially non-normalized weights, or an uncertain threshold cause a new fitted measurement.

Real model weights have Float32 rounding error up to roughly 4.47e-8. The reuse check bounds the resulting vertical error for both vertices and the ankle threshold, with additional rounding slack. Vertices close enough to change sides cause a fallback; accepting a small weight error alone is insufficient. Scratch heights are not retained by the character. Per-frame animation, terrain support, gaze, combat and interactions are unchanged.

## Verification

- Shared worktree and isolated candidate each passed 199 tests in seven files: pose preparation (17), native skinning/sole palettes (2), sole support (18), resident bounds (69), shared skeletons (6), Quaternius residents (81) and NPC job models (6).
- The new tests compare fitted support against the original native measurement across nine real character models, three starting phases and walking transitions. They cover morphs, attached/detached/external bones, non-normalized weights, floating-point threshold ambiguity, other geometry and the actual constructor's number of full scans.
- Both TypeScript checks passed. The isolated production build passed with 341 modules and the existing bundle-size advisory.

## Constructor measurements

Ego Lite, six loaded character models, 32 instances of each per implementation. A browser-only copy of the baseline ResidentFigure and SoleSupport was imported beside the current implementation; each round alternated which version ran first. Creation was timed; disposal was outside the timer. The authorized second test loop was paused and restored for this roughly 2.6-second comparison. Diagnostic baseline files are not application imports or committed changes.

| Model | Before median | After median |
| --- | ---: | ---: |
| Rogue | 12.7 ms | 7.0 ms |
| Knight | 14.3 ms | 8.5 ms |
| Casual female | 7.1 ms | 3.6 ms |
| Wizard | 3.5 ms | 2.5 ms |
| Cube character | 2.5 ms | 1.5 ms |
| Platformer character | 2.6 ms | 1.6 ms |

Across the 192 creations per version, the mean was 7.61 to 4.29 ms and p95 was 15.3 to 9.2 ms. The baseline maximum was 66.3 ms and the modified maximum 13.1 ms. This establishes a constructor improvement, not the same percentage improvement in game FPS.

A separate non-interleaved final burst recorded one 171.9 ms creation, despite a 7.3 ms rogue median. It had no CPU profile, so the source of that isolated stall is unknown. Sequential synthetic creation bursts, page initialization, allocation and runtime pauses make their maxima unsuitable as whole-game acceptance. The raw `constructor-{before,after,final,ab}.json` files retain every result; the `after` file is an intermediate strict-weight experiment, not the final implementation.

## Game measurements

All game samples used native RAF, high quality and the normal resolution governor. The flight used a 3840 x 2160 viewport. The three crowd runs actually returned to the 2548 x 1348 window size after a setup invocation ended; their recorded framebuffers confirm this, so they must not be treated as 4K results. A subsequent 4K crowd check is recorded in `performance-terrain-navigation-20261203.md`. Rain, wetness and cloud were forced to 1. CPU sampling and per-draw GL wrappers were disabled. Tests and builds were finished before sampling, and the authorized Watch card review loop was restored after every bounded sample.

| Sample | Frames | CPU p99 / max | RAF p99 / max | GPU p99 / max | >50 ms CPU / RAF / GPU |
| --- | ---: | --- | --- | --- | --- |
| Before, crowd model refill, 30 s | 1,685 | 15.9 / 26.2 ms | 25.9 / 35.9 ms | 12.70 / 24.74 ms | 0 / 0 / 0 |
| After, crowd model refill, 30 s | 1,688 | 17.3 / 27.6 ms | 25.2 / 29.8 ms | 12.98 / 20.03 ms | 0 / 0 / 0 |
| After, high-speed flight, 90 s | 4,978 | 23.8 / 62.8 ms | 27.0 / 64.3 ms | 18.50 / 34.09 ms | 2 / 2 / 0 |
| After, full turn in crowded village, 30 s | 1,686 | 19.2 / 47.6 ms | 23.5 / 48.1 ms | 13.22 / 15.11 ms | 0 / 0 / 0 |

The crowd was in a real village with 1,129 residents, at a location with 97 homes' residents within 80 m. Both refill runs began with 44 active models, disposed just the visual instances, and let the normal per-frame load budget bring them back; routes and fighters were retained. Both reached 44 again, with no failed model loads or GL errors. Population turnover and route availability differed: the first reached 44 after 16.02 seconds, the second after 0.89 seconds. That difference is not attributable to the constructor optimization alone. The fixed camera faced a nearby wall, so these runs do not establish GPU acceptance when looking across the crowded street. A separate rotating-view check follows below.

The flight followed the same approximate 4.86 km route as the preceding batch. Its first three game steps were 26.2, 27.4 and 13.6 ms. It remained flying, focused and visible throughout, with no disjoint queries. The two >50 ms CPU updates occurred at 70.90 seconds (59.3 ms, including a 17.8 ms chunk step and 15.3 ms landscape update) and 84.07 seconds (62.8 ms, including 30.2 ms monster updating and 15.4 ms in the closed character panel). A separate coarse-path planning event took 28.4 ms. The probe's pending count measures detours only, not all path work.

There were two Long Tasks and three Long Animation Frames in the flight. No roughly 0.85-second GPU stall repeated, but the overall smoothness goal remains open. These remaining CPU tails require targeted diagnosis; a closed-panel timing spike alone does not prove the panel's ordinary work was its cause. The local traveller-plan service on port 5195 was unavailable, so these are offline client measurements.

For the full turn, the camera faced out from the house front, then rotated through 360 degrees over 30 seconds while 41-44 active characters kept updating in rain. Natural route planning was allowed to fill the population first; it had only 14 models after the initial 600 frames and 29 after another 600, before reaching 44. This latency is separate from individual model construction. The sweep recorded zero Long Tasks but one Long Animation Frame, and a 39.9 ms resident update remains to be diagnosed. A subsequent untimed check across eight views recorded 13-22 residents submitted to the main camera per view and 43 distinct residents across all views, out of 44 active. It verifies actual draw submission, not that every character was unobstructed by buildings. The player remained grounded and WebGL error was zero. Per-mesh draw hooks were used only in that separate check, never in the timing runs.

Artifacts: `artifacts/resident-prepare-20261203/`; isolated application candidate: `artifacts/resident-prepare-candidate-20261203/`.
