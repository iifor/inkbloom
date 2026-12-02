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
