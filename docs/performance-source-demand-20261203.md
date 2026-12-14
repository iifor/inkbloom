# Visible-source construction and narrow road rasterization

> Archived benchmark. The test interactions and inventory values describe the December 3 build only. See [current gameplay](game-design.md).
>
> Today, [WildScenery](../src/systems/wilderness/wild-scenery.ts) streams decorative meshes within `TUNING.world.sceneryView`. The plants and minerals in this test no longer offer a harvest action or award inventory items.

This batch reduces work for scenery that cannot yet be seen. The overall stutter goal remains open: the final test found a separate long worker-message task outside the game update.

## Evidence and changes

The baseline 90-second rainy-flight CPU profile contained a 62.1 ms game update with a 40.2 ms chunk step whose samples included pigment-reed buffer construction and garbage collection. Another 53.1 ms update was dominated by garbage-collector samples. A separate grass update spent about 16 ms building a town's paving raster. CPU samples are approximate attribution, not exact per-function timings.

`WildSources.add()` previously generated every source's full geometry immediately, including sources beyond the 140 m display radius or hidden after harvesting. It now registers lightweight source data and interactions. Each update creates at most one eligible visible mesh, nearest first. Existing meshes are reused on return visits and regrowth. A view refresh also occurs after moving 16 m, so fast travel does not wait for the one-second periodic refresh. Unload, replacement and disposal cancel queued creation and release resources once. Reeds keep their existing wind material and shadow exclusion.

Road paving now scans a narrow band along each segment's major axis, retaining the original closest-point predicate, endpoint caps and clipping. Fields and squares keep their original rules. The original and new classification match at all 2,578,496 sampled grid positions across eight villages, four sizes and fractional world offsets. A committed fingerprint regression test preserves those results. The median cold-call time across the eight-layout benchmark decreased from 43.98 to 35.63 ms (about 19%); this includes other cold lawn preparation, not just street scanning.

## Validation

- Current working tree and isolated candidate each passed 30 tests in six files: source visibility/lifecycle, reed anchoring, lawn parity, village outline, cooperative streaming, and city flight.
- TypeScript passed in both; isolated production build passed with the existing bundle-size advisory.
- Ego Lite: approached a real berry source, observed the E prompt, pressed E, and verified generic pigment 40 → 43, ink 0 → 3, immediate mesh hiding and the regrowth message. Advancing that source's regrowth timestamp showed the same geometry again. Test inventory/unlocks and that harvest record were restored afterward. WebGL error was 0.
- Unrelated shared-worktree changes are excluded from this commit. No animation, geometry appearance, harvest reward or save rule was changed.

## Flight measurements

Same 4.86 km route and high-quality 3840 × 2160 viewport as earlier batches, normal automatic resolution governor, forced rain/wetness/cloud 1 and snow/fog/thunder 0. Native RAF and WebGL timer queries, visible and focused throughout. The authorized Watch card review window was paused for each approximately 90-second sample and restored in `finally`. CPU profiling used 2 ms sampling where indicated.

| Sample | Frames | Game CPU p99 / max | RAF interval p99 / max | GPU p99 / max | >50 ms CPU / RAF / GPU |
| --- | ---: | --- | --- | --- | --- |
| Baseline `9dd67e4`, CPU sampled | 4,947 | 25.5 / 62.1 ms | 30.0 / 63.5 ms | 16.48 / 42.43 ms | 3 / 7 / 0 |
| After, CPU sampled | 4,982 | 23.9 / 52.4 ms | 29.1 / 61.6 ms | 16.87 / 20.39 ms | 1 / 2 / 0 |
| After, without CPU profiler | 4,971 | 22.7 / 49.8 ms | 28.8 / 86.3 ms | 16.56 / 31.55 ms | 0 / 2 / 0 |

Both after samples registered 236 new sources and built only 94 meshes, avoiding 142 constructions (60%). The maximum simultaneously retained source meshes was 18 versus 50 registered sources. Source-update maximum was 2.4 ms with CPU sampling and 1.9 ms without. All five streamed towns used completed worker geometry. No GPU timer disjoint event occurred.

The sampled run's only >50 ms game update was the first cold teleport step, including terrain preparation and synchronous city layout. In the unprofiled run, the first frame took 49.8 ms and led to a 51.5 ms RAF interval. A later 86.3 ms RAF interval contained 16.4 ms of preceding game work and a 69.9 ms gap. Long Animation Frame attribution identified a 69.2 ms `Worker.onmessage` callback in `city-registry.ts` during that gap. This is real main-thread blocking outside the measured game step, not evidence of an 86 ms GPU draw. Distinguishing result deserialization, allocation/GC and callback work is the next investigation. There were two Long Tasks and four Long Animation Frames in the final run, so zero >50 ms game updates alone does not establish completion.

The previously observed isolated character-panel timing spike did not recur as a >10 ms panel event in these CPU-sampled runs; no speculative panel optimization was made. Traveller model construction remains a smaller observed hotspot, around 15–17 ms in some updates.

AI traveller-plan requests to local port 5195 were unavailable. These are offline client measurements, not connected-server acceptance. No roughly 0.85-second GPU query occurred, but the remaining RAF tail means the complete smoothness goal is not yet accepted.

Artifacts: `artifacts/frame-tail-20261203/{flight-profile,flight-after,flight-unprofiled}.json`, corresponding CPU profiles/timing/analysis files, `harvest-check.json`, `lawn-benchmark.json`, `probe.mjs`, and browser round scripts.
