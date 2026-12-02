# City worker reception, 2026-12-03

## Cause and change

The previous flight's 69 ms Worker callback motivated a separate measurement of the first `MessageEvent.data` access and the application's listener. On baseline `58fc1f0`, the 9,444-collider town took 33.8 ms just to read its finished result; the listener's cache operations were below 1 ms. A 6,280-collider town took 22.3 ms. The old message cloned the complete layout a second time, along with thousands of collider/vector objects, even though geometry arrays already used transferables. The exact earlier 69 ms event was not reproduced in this baseline, but the reception bottleneck was measured directly.

The worker now publishes the layout once. Finished results contain geometry and packed colliders: double-precision bounds/yaw/group indices in a transferred Float64Array, a group table, and the original hit metadata. Empty metadata objects share one object. Float64 retains the original world coordinates, including small offsets at large distances; no Float32 quantization or hit-data schema reduction is introduced.

The registry only stores an iterable. Its message callback does not reconstruct the collider objects. CityScene's existing budgeted iteration reconstructs them as consumed, yielding after 128 colliders. Unloaded scenes drop unfinished work. Arrays remain valid BuiltCity inputs for existing local/test callers. Worker errors still leave the early layout usable and permit the existing local fallback.

## Validation

- Shared worktree and clean candidate each passed 47 tests in seven files: collider fidelity, actual worker message transport, layout prefetch, scene batching/unload, flight streaming, physics and cooperative world generation.
- Tests cover transferable detachment, exact large-coordinate and yaw values, all ColliderData fields, multiple groups, empty results, repeatable lazy traversal, complete generated village collider equality, painted-door ray hits, rotated boxes, zero decoding at message receipt, and stopping after one 128-box scene batch.
- Both typechecks passed. The clean candidate production build passed (339 modules), with the existing bundle-size advisory.
- In Ego Lite, all five towns on the flight route consumed completed worker results. A streamed village with 230 buildings and nine district LODs rendered correctly. Real W-key walking advanced 14.19 m; the player remained grounded, and WebGL error was zero. See `walk-check.json` and `streamed-village.png`.
- The shared worktree's unrelated player-teleport and planet-circumference edits are retained locally and excluded from this commit.

## Browser measurements

Same approximately 4.86 km route, seed 4242, high quality and 3840 x 2160 viewport with the normal dynamic resolution governor. Rain, wetness and cloud were forced to 1; snow, fog and thunder to 0. Native RAF, visible/focused throughout, WebGL timer queries without disjoint events. The authorized Watch card review loop was paused for each approximately 90-second sample and restored in `finally`.

| Finished city result | Colliders | Baseline data read | After, CPU sampled | After, no CPU profiler |
| --- | ---: | ---: | ---: | ---: |
| c-42_-43 | 9,444 | 33.8 ms | 6.2 ms | 7.3 ms |
| c-34_-48 | 6,280 | 22.3 ms | 4.3 ms | 4.3 ms |
| c-12_-51 | 3,566 | 11.9 ms | 1.7 ms | 2.6 ms |

The largest result's read cost fell about 78-82%. The final run's complete receive callback maximum was 7.4 ms. Its early layout still took up to 6.9 ms to read; this change does not eliminate all structured-clone work.

| Sample | Frames | Game CPU p99 / max | RAF p99 / max | GPU p99 / max | >50 ms CPU / RAF / GPU |
| --- | ---: | --- | --- | --- | --- |
| Baseline, 2 ms CPU sampling | 4,970 | 25.3 / 59.4 ms | 30.1 / 61.1 ms | 16.24 / 45.44 ms | 2 / 2 / 0 |
| After, 2 ms CPU sampling | 4,965 | 25.7 / 82.2 ms | 30.5 / 94.0 ms | 16.75 / 30.38 ms | 2 / 2 / 0 |
| After, without CPU profiler | 4,975 | 23.4 / 67.7 ms | 28.9 / 107.5 ms | 16.86 / 55.74 ms | 2 / 3 / 2 |

Two typechecks overlapped the beginning of the sampled-after diagnostic, so its cold-arrival maximum is not a controlled comparison. Tests, builds and typechecks were finished before the final unprofiled sample. These are individual samples, not evidence of a stable whole-game FPS improvement.

## Remaining work

The final unprofiled run still had two Long Tasks and four Long Animation Frames. Its first cold-arrival game step was 67.7 ms, including 24.4 ms synchronous city layout, 9.7 ms grass work and other terrain/draw/HUD work. The first RAF interval was 107.5 ms. At about 68.8 seconds, a different frame spent 48.1 ms in drawing (65.8 ms total game update) and its GPU query was 55.74 ms. The corresponding city result had already been received in 2.6 ms; this was not a repeat of the old receive stall. A further RAF interval was 55.7 ms with only 8 ms of prior game work and no identified blocking script. Traveller updating also had a 26.6 ms event.

Next investigation should address cold arrival and draw submission/GPU tails with targeted instrumentation. Do not interpret the reception gain as completion of the overall smoothness goal. No roughly 0.85-second GPU query occurred in these samples, but the remaining tails still fail the goal's complete acceptance. The local AI traveller-plan service on port 5195 was unavailable; these remain offline client measurements, not connected-server acceptance.

Artifacts: `artifacts/worker-receive-20261203/`, including `flight-{before,after,final}.json`, matching worker-message timing files, CPU profiles for the two diagnostic runs, `flight-final-summary.json`, `walk-check.json`, the screenshot, and immutable browser rounds.
