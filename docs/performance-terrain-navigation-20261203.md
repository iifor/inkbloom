# Wilderness navigation query reuse

This batch applies the same unchanged-input optimization used for environmental animation
to terrain navigation. It does not change monster behavior, path budgets, grass interaction,
NPC animation cadence, or rendering quality.

## Change

`cachedTerrainNav` reuses cell heights and obstacle queries across adjacent steps and monster
searches. The existing `terrainNav` still decides water, jump and drop limits. A fixed 8,192
slot table uses 200 KiB of typed-array storage, with no allocation on cache hits and no growth
with travel distance. Full coordinate tags distinguish negative, distant and colliding cells.
Collisions cause a fresh query rather than returning another cell's result.

`WildMonsterCamps` invalidates the complete table after adding a chunk's heights and obstacles,
and again after unloading them. This covers transitions between procedural fallback heights
and loaded samples, as well as trees and ruins. Existing suspended searches keep the same
navigation object and see refreshed queries after invalidation, just as with the uncached grid.

## Validation

- Root: 48 relevant tests across seven files, plus TypeScript check, passed.
- Isolated commit candidate: 47 tests across the same seven files, TypeScript check and Vite
  production build (342 modules) passed. The extra root test belongs to an unrelated existing
  change and is excluded from this commit.
- Nine new regressions cover shared reads, lazy blocked cells, water, directed slopes,
  large-coordinate collisions, invalidation, identical paths, suspended searches, and actual
  wilderness chunk load/unload behavior.
- Existing navigation, monster path budget, roaming, occupation recovery and wilderness
  population tests passed. The build retains the existing bundle-size advisory.

## Controlled browser comparison

Ego Lite, 24 path requests taken from the diagnostic flight, real wilderness terrain and town
queries. Procedural data was warmed before timing. Cached and uncached batches alternated order
for eight batches per variant; every batch used a fresh navigation wrapper. All route outputs
were identical. This measures repeated navigation work, not cold streaming or whole-game FPS.

| Per 24 requests | Uncached | Cached |
| --- | ---: | ---: |
| Mean elapsed | 167.79 ms | 68.19 ms |
| Median elapsed | 165.00 ms | 67.35 ms |
| Height queries | 1,091,873 | 12,724 |
| Obstacle queries | 367,457 | 12,952 |

## Whole-game flight

Before and after used the native game loop, high quality, 3840 × 2160 display, normal adaptive
resolution, forced sustained rain/wetness, 90 seconds and approximately 4.86 km of sprint flight.
The same CPU sampler, GC trace and frame/GPU probes were installed on both runs. The separately
authorized Watch card review loop was paused during each run, then restored in `finally` and
verified running. Framebuffers ramped normally during entry; quality was not forced downward.

| Measurement | Before | After |
| --- | ---: | ---: |
| Frames sampled | 4,973 | 4,991 |
| CPU step p99 / max | 24.9 / 45.6 ms | 22.9 / 45.0 ms |
| Frame interval p99 / max | 27.5 / 47.2 ms | 26.7 / 47.0 ms |
| GPU draw p99 / max | 18.41 / 24.60 ms | 18.73 / 38.26 ms |
| CPU / frame interval / GPU > 50 ms | 0 / 0 / 0 | 0 / 0 / 0 |
| Long tasks / long animation frames | 0 / 0 | 0 / 0 |

These samples show a modest CPU tail reduction, not a GPU improvement or proof that all
stutters are gone. Random monster routes, streaming completion and GC timing differ between
runs. Before had 597 main-thread minor collections and 10 major collections; after had 514
and 9, but the longest major pause increased from 21.69 to 31.65 ms. Nested GC events were
unioned rather than summed (1,069.48 versus 964.47 ms during the measured intervals).

The after run's 31.8 ms grass-generation slice contains a 31.65 ms major collection, so it is
not evidence that grass generation itself spent 31.8 ms computing. A cold navigation slice
still took 10.8 ms despite cached repeated queries. Streaming and memory-allocation tails,
plus crowded-village end-to-end acceptance, remain work to complete.

Local raw evidence: `artifacts/frame-stalls-20261203/` contains `nav-ab.json`, the before/after
flight JSON, CPU profiles, GC traces, timing anchors and analysis scripts. Temporary instrumentation
and unrelated shared-worktree changes are excluded from the commit.

## Crowded village follow-up

The first 60-second rotating-view follow-up (`crowd-after.json`) used the actual window
resolution, 2548 × 1348, rather than 4K. CDP viewport overrides did not survive the separate
setup invocation. Its CPU max was 27.6 ms, frame interval max 30.1 ms, GPU max 18.04 ms, with
no long tasks or long animation frames. The previous resident-preparation report has been
corrected for the same issue. The flight measurements set the override in the measurement
invocation and are not affected.

A new 60-second run (`crowd-4k.json`) set 3840 × 2160 in the same invocation as measurement.
It used high quality, the normal resolution governor, sustained rain, two full camera turns,
and 39–44 active resident models in the 1,129-person village. The framebuffer ramped through
960 × 540 and 1920 × 1080 during entry, then reached 3840 × 2160.

| Metric | 4K crowded rain result |
| --- | ---: |
| Frames | 3,367 |
| CPU p99 / max | 19.6 / 27.1 ms |
| Frame interval p99 / max | 24.5 / 44.7 ms |
| GPU p99 / max | 18.84 / 28.46 ms |
| CPU / frame interval / GPU > 50 ms | 0 / 0 / 0 |
| Long tasks / long animation frames | 0 / 1 |

The one long animation frame lasted 51.1 ms during measurement; it must not be hidden by the
smaller CPU-step and RAF-interval maxima. A separate untimed eight-view draw check submitted
11–26 resident models per view and all 44 across the sweep. This verifies rendering submissions,
not absence of building occlusion. The player remained grounded, the page remained focused and
visible, no disjoint GPU events occurred, and WebGL returned no error. The screenshot
`crowd-4k.jpg` confirms rain and the rendered street. The authorized other loop was restored.

A separate 30-second heap sampling run, after the timed window-size run, retained samples of
both live and already-collected objects. Its estimated cumulative allocation volume is about
1.94 GB, not retained heap size. The largest application stacks are foot support and its terrain
sampling calls (`SoleSupport.lift`, `roadCorner` and the city ground callback). Heap sampling can
perturb execution; this identifies further investigation targets, not a measured allocation
reduction or a proven cause of every frame spike. See `crowd-allocation.json` and
`crowd-allocations-analysis.json`. No grounding behavior was changed in this batch.
