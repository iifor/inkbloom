// Every gameplay and generation number in one place. Change values here, not in systems.
// Values marked "design" come from docs/game-design.md section 14 and are expected to move
// after playtesting.

export const TUNING = {
  world: {
    /** Metres per chunk side. */
    chunkSize: 128,
    /** Terrain cell size in metres; a chunk is chunkSize / cellSize cells across. */
    cellSize: 4,
    /** Chunks loaded around the player (Chebyshev radius). */
    loadRadius: 2,
    /** Chunks beyond this radius are unloaded. */
    unloadRadius: 3,
    /** View distance for decorative wilderness plants and rocks, in metres. */
    sceneryView: 140,
    /** Decorative ground cover streams ahead of the visible field, within a per-frame CPU budget. */
    grassStreaming: { buildMs: 1.5, ahead: 8 },
    /** Per-frame CPU allowances and disposal limit for streamed world detail. */
    streaming: { chunkMs: 2, riverMs: 0.8, sceneryMs: 0.5, unloads: 2 },
    /** Visual-only terrain beyond the interactive chunks; no actors or colliders. */
    landscape: { rootSize: 1024, radius: 3, cells: 8, far: 5000, hazeStart: 1600, hazeEnd: 3000 },
    /** Spawn area is flattened grassland within this many metres. */
    spawnCalmRadius: 220,
  },
  structures: {
    /** Towns: one per grid cell of this many chunks (design: one per 6–8 chunks). Each stands
     * in the middle of its cell, so neighbouring towns are always a few hundred metres apart. */
    cityGrid: 7,
    /** The first town's id comes from this chunk (ids are kept stable for saves). */
    firstCityChunk: [2, 1] as const,
    /** The first town's north-west corner, just across the river east of spawn. */
    firstTownOrigin: [260, 60] as const,
    /** A town stands this far (metres, either way) from the middle of its grid cell. */
    townJitter: 60,
    /** Share of the land's rise and fall a town keeps: its hills, gentler. */
    townRelief: 0.5,
    /** Metres over which the land eases from a town's gentler hills back to the wild ones. */
    townSkirt: 60,
    /** Minimum distance between a town wall and wild flora, ruins or monsters. */
    townClearance: 12,
    /** Ruins: one chance per grid cell of this many chunks. design: every 4×4 chunks, 60% */
    ruinGrid: 4,
    ruinChance: 0.6,
    /** Distance for discovering a ruin. */
    ruinRadius: 6,
  },
  influence: {
    /** The influence of a Xuanmo settlement is strongest inside this radius. */
    innerRadius: 40,
    /** Xuanmo influence fades out completely by this distance from the wall. */
    outerRadius: 170,
    /** Shader uniform capacity for nearby cities. */
    maxCities: 8,
  },
  /** 村民遇袭呼救、跑向祭坛报信，再召集全村增援。 */
  villageAlarm: {
    /** 村民在村里看见墨怪的距离，米：白天、雨雪天、夜里。战斗职业按自身 notice 同比缩放，但不少于此值。 */
    sight: { day: 20, storm: 14, night: 10 },
    sightHalfAngle: Math.PI / 4,
      searchSeconds: 20,
      pursuitBeyondVillage: 120,
    /** 声音和第一批援军的听见范围，米。 */
    shoutRadius: 90,
    /** 祭坛报信传遍村庄的范围，米。 */
    altarRadius: 260,
    runners: [1, 3] as const,
    runSpeed: 4.4,
    helpSpeed: 3.6,
    /** 一次警报处理的入侵范围；不追到很远的野外。 */
    defenceRadius: 90,
    /** 刚撤退的敌人在边界徘徊时不反复报警；再次遇袭会立即报警。 */
    cooldownSeconds: 20,
  },
  /** 野外占领要求墨怪数量持续达标，且至少一只连续驻留。 */
  occupation: {
    enabled: true,
    monsters: 3,
    dwellSeconds: 60,
    radius: 24,
    expandSeconds: 20,
    recoverSeconds: 8,
  },
  city: {
    /** City side length in chunks (design: 5×5). */
    chunks: 5,
    /** The peaceful village next to spawn is smaller than other towns. */
    firstCityChunks: 2,
    /** Naturally peaceful share of other villages; the first village is always peaceful. */
    legacyPeacefulChance: 0.2,
    peacefulChanceRange: [0.4, 0.6] as const,
    settlements: {
      /** Pyramid distribution: ~72% small villages, ~20% small towns, ~8% grand cities (chunks >= 4). */
      smallShare: 0.72,
      mediumShare: 0.2,
      small: [1, 2] as const,
      medium: [3] as const,
      town: [4, 5] as const,
      /** Other rolls split equally between the other two materials and no boundary. */
      typicalBoundary: 0.85,
      /** People per settlement, by size (docs/living-villages-design.md 5.1): a village of one
       * or two blocks, a three-block one, a town. Occupied, the same number are ink-taken. */
      population: { small: [12, 24], medium: [32, 60], town: [80, 140] } as const,
    },
    /** Each player can claim this once per liberated village. */
    completeReward: { ink: 40 },
    /** Raster cell for road growth and lots, metres. */
    cell: 4,
    /** Street widths, metres. */
    streets: { main: 7, side: 5, lane: 3.5 },
    /** How much more a street costs per cell for each unit of (rise / run)²: streets bend
     * round hills instead of climbing them. */
    climbCost: 60,
    /** Street cost added by a slow noise field, 0..this: streets wander a little. */
    wander: 0.8,
    /** Cost of a street crossing a cell of river, against 1 for open ground: streets bridge
     * the river where they must, at its narrows, and not twice where once will do. */
    bridgeCost: 30,
    /** Cost of running along an existing street, against 1 for open ground: lanes join the
     * nearest street and follow it, so they branch like a tree. */
    reuse: 0.35,
    /** Lanes reach out to points about this far apart (metres). */
    reachSpacing: 36,
    /** The town square's radius, metres. */
    square: 9,
    houses: {
      /** Width along the street and depth, metres, for a cottage; barns and shops scale it. */
      width: [7.5, 11],
      depth: [6.5, 9],
      /** Front garden between the street's edge and the house. */
      setback: [1.6, 3.4],
      /** Space between neighbouring houses along a street. */
      gap: [2.5, 7],
      /** Most the ground may rise across a house's footprint; its pad makes up the rest. */
      maxRise: 2.2,
      /** Chance of a house where there is room, from the square (first) to the wall. */
      density: [0.95, 0.4],
      floorHeight: 3.2,
    },
    /** Maximum width of a yard patch, in cells. */
    yardPatch: 6,
  },
  player: {
    eyeHeight: 1.65,
    height: 1.8,
    halfWidth: 0.35,
    stepHeight: 0.55,
    swimDepth: 1.15,
    swimBodyDepth: 0.72,
    swimStrokeRate: 4.2,
    swimSpeed: 3,
    walkSpeed: 1.6,
    // Net support-foot travel per full cycle at the in-game model height.
    walkCycleMetres: { yanzhou: 1.1159, zhutang: 1.1566 },
    walkAcceleration: 8,
    walkBraking: 10,
    sprintSpeed: 10,
    inkWalkSpeed: 6,
    inkSprintSpeed: 10.2,
    inkTurfSprintSpeed: 12.2,
    inkJumpMultiplier: 1.2,
    accelGround: 60,
    accelAir: 14,
    jumpSpeed: 7.6,
    gravity: 22,
    terminalFallSpeed: 48,
    /** Impact speeds in m/s: ordinary jumps are safe; 32 costs 100 HP before protection. */
    fallSafeSpeed: 12,
    fallSevereSpeed: 32,
    airJumps: 1,
    /** Forgiving jumps (systems/player/jump-window.ts): seconds after leaving the ground a jump
     * still counts as from the ground, and seconds a press is remembered before landing. */
    coyoteTime: 0.1,
    jumpBuffer: 0.12,
    /** Head bob at walking pace, metres (presentation only; the aim does not move). */
    bob: 0.035,
    /** Deepest camera dip on a hard landing, metres. */
    landDip: 0.22,
    /** Paper plane: hold jump while falling. design: glide ratio about 1:4 */
    glideFall: 2.6,
    glideSpeed: 11,
    mouseSensitivity: 0.0022,
    flySpeed: 30,
    flyCruiseSpeed: 120,
    /** Free flight (F2) goes no higher than this, metres: the land seen as a map, still within
     * the camera's reach. */
    flyCeiling: 300,
    /** New spherical worlds measure free flight above land or the sea surface. */
    planetFlightHeight: 10_000,
  },
  combat: {
    playerHp: 100,
    /** Seconds without damage before health comes back. */
    regenDelay: 4.5,
    /** Shorter regen delay for Xuanmo players standing on friendly territory. */
    inkTurfRegenDelay: 2.5,
    /** design: 11 per second while exploring */
    regenPerSecond: 11,
    /** Seconds of invulnerability after respawning. */
    respawnGrace: 2,
    /** Share of held ink dropped on death, recoverable where you fell. design: half */
    deathInkShare: 0.5,
    dropPickupRadius: 2.5,
    /** Monsters per Xuanmo stronghold: [min, max] for the first city and the rest. */
    stronghold: { first: [2, 3], other: [3, 6] },
    /** Chance that a stronghold monster is a spitter rather than a blot. */
    spitterChance: 0.35,
    /** Chance the first wild monster in an occupied chunk is a 墨巨. */
    giantChance: { wild: 0.15 },
    /** Chance of a 墨鼬 among wild monsters other than spitters. */
    weaselChance: 0.3,
    /** Upper end of the wild kind roll reserved for ink frogs. */
    wildFrogChance: 0.12,
    /** Share of wild rolls reserved for imported wilderness creatures other than frogs. */
    wildCreatureChance: 0.23,
    /** A monster gives up and goes home beyond this distance from its post. */
    leash: 45,
    /** Highest ledge a monster jumps up onto, metres. Above the player's own jump (about
     * 1.3 m), so a terrace the player can jump onto is no refuge. */
    monsterJump: 1.6,
    /** Highest drop a monster's path will step down, metres. */
    monsterDrop: 4,
    /** Monster counts per chunk in Xuanmo strongholds and on their frontier.
     * Both thresholds use Minglan influence, from 0 to 1. */
    wild: { coreBelow: 0.35, frontierBelow: 0.75, core: [4, 7], frontier: [1, 3] },
    /** Seconds of play before a defeated ink well guard can return. */
    wildRespawnSeconds: 900,
    /** 普通野怪被打败后，只有附近（`chunks` 个地块内）还有未净化的墨泉时才会回来：
     * 等待 `base` 秒，离最近的墨泉每远 1 米多等 `perMetre` 秒。墨泉全部净化后不再回来。 */
    wildReturn: { chunks: 2, base: 1200, perMetre: 2 },
    /** Ink well placement, guard count, rewards and the radius of the visual effect. */
    /** relief: seconds until a fallen well guard (a Minglan person) is replaced from the villages. */
    wells: { chance: 0.16, guards: [2, 3], ink: 20, bloom: 45, reach: 4, spawnSafeRadius: 60, relief: 600 },
    /** How hits feel. design: docs/game-design.md section 8 */
    feel: {
      /** Player ink form: damage lands during the visible strike; recovery stays at 0.85 s. */
      inkAttack: { cycle: 0.42, animation: 0.3, slamContact: 0.38, lungeContact: 0.3, hitstop: 0.04 },
      /** Hitting a monster while it winds up breaks the attack (破招), if the hit is at least
       * this big: the katana, sniper, launcher and staff do it, the rifle's pellets do not. */
      interruptMin: 30,
      /** Seconds a broken attack leaves the monster reeling, and the hit's damage bonus. */
      interruptStun: 0.5,
      interruptBonus: 1.3,
      /** Knockback, metres per second of shove: a katana hit, a shell's direct hit (less
       * further out), and a monster's blow on the player. About a metre each. */
      knockMelee: 6,
      knockBlast: 7,
      knockPlayer: 5,
      /** Seconds the blade and the struck monster hold still on a heavy hit (presentation). */
      hitstop: 0.05,
      /** A monster's blow slows the player to this share of their speed for a moment. */
      slowFactor: 0.7,
      slowSeconds: 0.25,
      /** A blow tips the view up this much (radians, about 1.5°); it eases back. */
      aimPunch: 0.026,
      /** Below this share of health the screen edges darken with ink. */
      lowHealth: 0.3,
    },
  },
  marks: {
    max: 3,
  },
  interaction: {
    radius: 4,
  },
  /** The day cycle (presentation only: light, sky, lit windows). The hour follows the world
   * clock, so it is saved with the world. */
  day: {
    /** Seconds of play for a full 24 hours. */
    length: 1440,
    /** Hour of day when a new world starts. */
    startHour: 9,
  },
  /** The year: the sun's path, plants and snow (presentation only). It follows the world
   * clock too, so no time passes while the game is closed. */
  season: {
    /** Days in each season; four seasons make a year. */
    days: 7,
    /** Day of the year a new world starts on (0 = the first day of spring). */
    startDay: 2,
    /** Degrees north. Sets how far the sun's height and the length of the day swing. */
    latitude: 35,
    /** Daily mean temperature at ground level over the year, °C: `meanTemp ± tempSwing`,
     * warmest at midsummer. */
    meanTemp: 12,
    tempSwing: 13,
    /** °C colder per metre up. Game hills are short, so far steeper than the real 6.5 °C/km:
     * peaks keep snow through spring and autumn, plains only get it in midwinter. */
    lapse: 0.4,
    /** How far apart in the year (0..1) places turn: woods change patch by patch, not at once. */
    stagger: 0.05,
  },
  /** Weather: a pure function of (seed, clock, position); see world/climate/weather.ts. */
  weather: {
    /** Metres across the two cloud fields that drift over the land and grow and fade where
     * they overlap. */
    fields: [1500, 900],
    /** The small field drifts this much faster than the wind, turned this many radians. */
    driftSpeed: 1.6,
    driftTurn: 1,
    /** Humidity (the cloud field, about -1..1) where cloud starts, and where it is overcast. */
    cloudFrom: -0.15,
    cloudFull: 0.1,
    /** Humidity where rain or snow starts, and where it is at its heaviest. */
    rainFrom: 0.13,
    rainFull: 0.45,
    /** How much the land's own moisture (forests, lakes) adds to humidity. */
    landMoisture: 0.15,
    /** Humidity taken off over fully dry country (the desert), so it is mostly clear. */
    dryAir: 0.18,
    /** °C: warmest in mid-afternoon, coldest before dawn; plus a slow wander (warm spells,
     * cold snaps) over a couple of days. */
    dayNight: 4,
    wander: 3,
    /** Gusts, as a share of the wind; and extra wind in heavy rain, metres per second. */
    gust: 0.5,
    stormWind: 6,
    /** On blustery days the prevailing wind blows up to this much stronger (1 = double),
     * rain or not; about one day in four. */
    windyDays: 1.2,
    /** Play-clock seconds: fair weather until the first, back to normal by the second. */
    calmStart: [1440, 2160],
  },
  save: {
    debounceMs: 1500,
  },
} as const;

