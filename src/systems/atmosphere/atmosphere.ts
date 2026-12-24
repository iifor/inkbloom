// Scene lighting follows the local territory, clock, seasons and weather.
import { SEASONS } from '@/content/seasons';
import { TUNING } from '@/content/tuning';
import { dayHours } from '@/engine/render/daylight';
import { SEA_SLOTS } from '@/engine/render/paint-shader';
import { STEAM_SPRINGS } from '@/engine/render/steam';
import type { GameContext, System } from '@/game/types';
import { calendarAt, calendarClock, seasonBlend } from '@/world/climate/calendar';
import { alpinePack, coastalWarmth, lapseAt, meanTemperature, snowCover } from '@/world/climate/temperature';
import { type WeatherAt, boltsAt, createWeather } from '@/world/climate/weather';
import { smoothstep } from '@/world/math/noise';
import { influenceOf, minglanInfluenceAt } from '@/world/wilderness/influence';
import { WATER_LEVEL } from '@/world/wilderness/generator';
import { aridityAt, treelineAt, waterKindAt } from '@/world/wilderness/ecology-rules';
import { bloomOf, SEA_FLOWERS, seasNearSteps, type FlowerSea } from '@/world/wilderness/groves';
import { cleansedNear } from '@/world/wilderness/ink-wells';
import { springLevel, springsNearSteps, type Spring } from '@/world/wilderness/landmarks';

/** Lightning within this many metres is seen and heard. */
const BOLT_REACH = 900;

export function fireflyHabitat(height: number): number {
  return 1 - smoothstep(12, 24, height - WATER_LEVEL);
}

interface NearbyScenery {
  seas: FlowerSea[];
  springs: Spring[];
}

/** The weather as the renderer and audio take it (see `InkRenderer.atmosphere.weather`). */
interface WeatherLook {
  cloud: number;
  rain: number;
  snowfall: number;
  /** Windborne flakes above the snow line, independent of cloud cover. */
  flurry: number;
  fog: number;
  wet: number;
  freshSnow: number;
  windX: number;
  windZ: number;
  /** Petals or leaves blowing about (spring and autumn, in the wild). */
  litter: number;
  /** A rainbow could show (the renderer checks the sun), and hoar frost on the ground. */
  rainbow: number;
  frost: number;
}
const look = (): WeatherLook => ({
  cloud: 0,
  rain: 0,
  snowfall: 0,
  flurry: 0,
  fog: 0,
  wet: 0,
  freshSnow: 0,
  windX: 0,
  windZ: 0,
  litter: 0,
  rainbow: 0,
  frost: 0,
});

/** An instance's hour and weather: a clear spring afternoon with a light wind. */
const STILL = { hour: 15.4, declination: 0.1, year: 0.2, seaTemp: 26 };
const CALM = { ...look(), cloud: 0.3, windX: 1.6, windZ: 0.7, flash: 0 };
const WEATHER_KEYS = Object.keys(look()) as (keyof WeatherLook)[];

export class AtmosphereSystem implements System {
  readonly id = 'atmosphere';
  private colour: number;
  private sampleT = 0;
  private colourTarget: number;
  private readonly release: (() => void)[] = [];
  private readonly weather: WeatherAt;
  private readonly weatherNow = look();
  private readonly weatherTarget = look();
  private readonly moodTarget: [number, number, number] = [1, 1, 1];
  private warmth = 0;
  private weatherT = 0;
  /** Jump straight to the weather on the next sample instead of easing (start, scene change). */
  private snap = true;
  private second = -1;
  private flash = 0;
  private litterSeason = 0;
  private springT = 0;
  private scenery: { x: number; z: number; steps: Generator<void, NearbyScenery> } | null = null;

  constructor(private readonly ctx: GameContext) {
    this.weather = createWeather(ctx.wilderness);
    this.colourTarget = this.colour = this.sample();
    this.release.push(
      ctx.events.on('scene:entered', () => {
        this.sampleT = 0;
        this.weatherT = 0;
        this.snap = true;
      }),
    );
  }

  /** Local influence, from Xuanmo (0) to Minglan (1), including the wilderness boundary. */
  private sample(): number {
    const { player, scenes, cities, wilderness } = this.ctx;
    const ref = scenes.active.ref;
    if (ref.kind === 'city') return cities.progress(ref.id);
    const p = player.position;
    const near = wilderness.entrancesNear(p.x, p.z, 1).map((e) => influenceOf(e, cities.progress(e.cityId)));
    return minglanInfluenceAt(p.x, p.z, near, cleansedNear(wilderness, p.x, p.z, this.ctx.state.cleansed));
  }

  /** Where the weather is read: where the player stands, towns included. */
  private weatherPoint(): { x: number; z: number; ground: number } {
    const { x, z } = this.ctx.player.position;
    return { x, z, ground: Math.max(0, this.ctx.wilderness.heightAt(x, z)) };
  }

  private sampleWeather(snap: boolean): void {
    const { x, z, ground } = this.weatherPoint();
    const clock = calendarClock(this.ctx.state, !!this.ctx.net);
    const w = this.weather(clock, x, z);
    // the shader lays settled snow by height itself; it only needs the fresh fall on top
    const dry = this.ctx.wilderness.planet?.dryClimate(x, z) ?? 0;
    const warmth = coastalWarmth(this.ctx.wilderness.planet, x, z);
    this.warmth = warmth;
    const continent = this.ctx.wilderness.planet?.region(x, z)?.name;
    const aridRegion = aridityAt(this.ctx.wilderness, x, z);
    const alpineRegion = this.ctx.player.position.y > treelineAt(this.ctx.wilderness, x, z) - 16;
    if (aridRegion >= 0.4 || continent === '赭泉') {
      this.moodTarget[0] = 1.07;
      this.moodTarget[1] = 1.0;
      this.moodTarget[2] = 0.87;
    } else if (alpineRegion || continent === '枕岚') {
      this.moodTarget[0] = 0.93;
      this.moodTarget[1] = 0.98;
      this.moodTarget[2] = 1.07;
    } else if (continent === '落灯') {
      this.moodTarget[0] = 0.95;
      this.moodTarget[1] = 1.03;
      this.moodTarget[2] = 1.06;
    } else {
      this.moodTarget[0] = 1;
      this.moodTarget[1] = 1;
      this.moodTarget[2] = 1;
    }
    const settled = snowCover(meanTemperature(calendarAt(clock).yearPhase, ground, warmth), dry);
    const alpine = alpinePack(ground, dry, warmth);
    const snow = Math.max(w.snow, alpine);
    const t = this.weatherTarget;
    t.cloud = w.cloud;
    t.rain = w.precip * (1 - snow);
    t.snowfall = w.precip * snow;
    t.flurry = this.ctx.scenes.active.ref.kind === 'wild'
      ? alpine * (0.43 + 0.17 * smoothstep(1, 7, Math.hypot(...w.wind))) : 0;
    t.fog = w.fog;
    t.wet = w.wetness * (1 - alpine);
    t.freshSnow = Math.max(0, w.snowCover - settled);
    t.windX = w.wind[0];
    t.windZ = w.wind[1];
    t.rainbow = w.rainbow;
    t.frost = w.frost;
    // blossom and leaves come off in the wind, not in a downpour, open ocean, barren desert or snow peaks
    const year = seasonBlend(calendarAt(clock).yearPhase);
    const litter =
      SEASONS[year.from]!.litter.amount * (1 - year.t) + SEASONS[year.to]!.litter.amount * year.t;
    const blow = Math.min(1, 0.3 + Math.hypot(w.wind[0], w.wind[1]) / 10);
    const arid = aridityAt(this.ctx.wilderness, x, z);
    const litterClimate =
      waterKindAt(this.ctx.wilderness, x, z) === 'sea' ||
      ground > treelineAt(this.ctx.wilderness, x, z) - 4
        ? 0
        : 1 - smoothstep(0.35, 0.55, arid);
    t.litter = litter * blow * (1 - 0.7 * w.precip) * litterClimate * (1 - alpine);
    this.litterSeason = year.t < 0.5 ? year.from : year.to;
    // A fast travel to the valley shouldn't bring a cloud of alpine snow along.
    if (alpine === 0) this.weatherNow.flurry = 0;
    // A teleport from a snowy range must not dust the tropical beach.
    if (warmth > 0 && w.temp >= 5 && alpine === 0) {
      this.weatherNow.snowfall = 0;
      this.weatherNow.freshSnow = 0;
      this.weatherNow.frost = 0;
    }
    if (snap) Object.assign(this.weatherNow, t);
  }

  /** Lightning in this play-clock second: draw the bolts, light the sky, let audio thunder. */
  private lightning(second: number): void {
    const { x, z } = this.weatherPoint();
    for (const b of boltsAt(this.weather, this.ctx.wilderness.seed, second, x, z, BOLT_REACH)) {
      const distance = Math.hypot(b.x - x, b.z - z);
      const at = { x: b.x, y: Math.max(0, this.ctx.wilderness.heightAt(b.x, b.z)), z: b.z };
      this.ctx.renderer.strike(at, b.shape);
      this.flash = Math.max(this.flash, 1 - (distance / BOLT_REACH) * 0.7);
      this.ctx.events.emit('weather:bolt', { at, distance });
    }
  }

  /** In an instance the light never changes, so nobody fights in the dark or the rain. Coming out,
   * `scene:entered` snaps the weather back to what it is by then. */
  private still(): void {
    const a = this.ctx.renderer.atmosphere;
    a.colour = 1;
    Object.assign(a, STILL);
    Object.assign(a.weather, CALM);
    a.moodTint.fill(1);
    this.flash = 0;
  }

  update(dt: number): void {
    if (this.ctx.scenes.active.ref.kind === 'arena') {
      this.still();
      return;
    }
    this.sampleT -= dt;
    if (this.sampleT <= 0) {
      this.sampleT = 0.5;
      this.colourTarget = this.sample();
    }
    this.weatherT -= dt;
    if (this.weatherT <= 0) {
      this.sampleWeather(this.snap);
      this.snap = false;
      this.weatherT = 0.25;
    }
    // weather eases in over a few seconds, so nothing pops when the field crosses a threshold
    const k = Math.min(1, dt * 0.6);
    const now = this.weatherNow;
    for (const key of WEATHER_KEYS)
      now[key] += (this.weatherTarget[key] - now[key]) * k;
    const clock = calendarClock(this.ctx.state, !!this.ctx.net);
    const second = Math.floor(clock);
    if (second !== this.second) {
      if (this.second !== -1) this.lightning(second);
      this.second = second;
    }
    this.flash = Math.max(0, this.flash - dt * 5);
    this.colour += (this.colourTarget - this.colour) * Math.min(1, dt * 1.5);
    const a = this.ctx.renderer.atmosphere;
    a.colour = this.colour;
    const cal = calendarAt(clock);
    a.hour = cal.hour;
    a.declination = cal.declination;
    a.year = cal.yearPhase;
    a.seaTemp = meanTemperature(cal.yearPhase, 0, this.warmth);
    Object.assign(a.weather, now);
    a.weather.flash = this.flash;
    a.weather.litterSeason = this.litterSeason;
    const mk = Math.min(1, dt * 0.7);
    a.moodTint[0] += (this.moodTarget[0] - a.moodTint[0]) * mk;
    a.moodTint[1] += (this.moodTarget[1] - a.moodTint[1]) * mk;
    a.moodTint[2] += (this.moodTarget[2] - a.moodTint[2]) * mk;
    this.critters(dt, cal.hour, cal.declination, cal.yearPhase, now);
    this.springs(dt, cal.hour, now);
  }

  /** Flower seas in bloom within sight, for the paint pass's far wash of colour. */
  private seas(year: number, seas: FlowerSea[]): void {
    const { renderer } = this.ctx;
    const near = seas
      .map((s) => ({ s, bloom: bloomOf(s.kind, year) }))
      .filter((o) => o.bloom > 0.02)
      .slice(0, SEA_SLOTS);
    renderer.flowerSeas.forEach((v, i) => {
      const o = near[i];
      v.set(o?.s.x ?? 0, o?.s.z ?? 0, o?.s.r ?? 0, o ? SEA_FLOWERS[o.s.kind]!.colour + o.bloom * 0.9 : 0);
      renderer.flowerSeaLobes[i]!.set(o?.s.lobes[0] ?? 0, o?.s.lobes[1] ?? 0, 0, 0);
    });
  }

  /**
   * Hot springs near the player: their steam (thicker the colder the air at the pool, and in
   * the small hours) and the nearest one's warm patch where snow will not lie.
   */
  private springs(dt: number, hour: number, w: WeatherLook): void {
    const { player, scenes, wilderness, renderer } = this.ctx;
    this.springT -= dt;
    const wild = scenes.active.ref.kind === 'wild';
    const { x, z } = player.position;
    if (this.scenery && (!wild || Math.hypot(x - this.scenery.x, z - this.scenery.z) > 128)) {
      this.scenery.steps.return({ seas: [], springs: [] });
      this.scenery = null;
      this.springT = 0;
    }
    let scenery: NearbyScenery = { seas: [], springs: [] };
    if (wild) {
      if (!this.scenery) {
        if (this.springT > 0) return;
        this.scenery = { x, z, steps: this.surveyScenery(x, z) };
      }
      const until = performance.now() + TUNING.world.streaming.sceneryMs;
      let next = this.scenery.steps.next();
      while (!next.done && performance.now() < until) next = this.scenery.steps.next();
      // Keep the last complete set while surveying distant cells beyond streamed terrain.
      if (!next.done) return;
      scenery = next.value;
      this.scenery = null;
    } else if (this.springT > 0) return;
    this.springT = 0.5;
    this.seas(renderer.atmosphere.year, scenery.seas);
    const near = scenery.springs.slice(0, STEAM_SPRINGS);
    const sources = near.map((s) => ({ x: s.x, y: springLevel(s, wilderness), z: s.z, r: s.r }));
    const nearest = near[0];
    renderer.warmSpot.set(nearest?.x ?? 0, nearest?.z ?? 0, nearest?.r ?? 0, 0);
    const warmth = nearest ? coastalWarmth(wilderness.planet, nearest.x, nearest.z) : 0;
    const air =
      meanTemperature(renderer.atmosphere.year, sources[0]?.y ?? 0, warmth) +
      4 * Math.sin((2 * Math.PI * (hour - 9)) / 24);
    renderer.steam.set(sources, 0.3 + 0.7 * smoothstep(20, 2, air), w.windX, w.windZ);
  }

  private *surveyScenery(x: number, z: number): Generator<void, NearbyScenery> {
    const seas = yield* seasNearSteps(this.ctx.wilderness, x, z, 450);
    const springs = yield* springsNearSteps(this.ctx.wilderness, x, z, 220);
    return { seas, springs };
  }

  /** Fireflies on warm nights, butterflies on fair days, both only in coloured wild land; and
   * birds overhead by day. */
  private critters(dt: number, hour: number, declination: number, year: number, w: WeatherLook): void {
    const { player, scenes, wilderness, renderer } = this.ctx;
    const len = dayHours(declination);
    const day =
      smoothstep(11.5 - len / 2, 12.7 - len / 2, hour) *
      (1 - smoothstep(11.3 + len / 2, 12.5 + len / 2, hour));
    const sb = seasonBlend(year);
    const share = (s: number): number => (sb.from === s ? 1 - sb.t : 0) + (sb.to === s ? sb.t : 0);
    const [spring, summer, autumn] = [share(0), share(1), share(2)];
    const fair = (1 - Math.min(1, w.rain + w.snowfall)) * (scenes.active.ref.kind === 'wild' ? 1 : 0);
    // Wildlife follows its habitat, weather and season on both sides of the boundary.
    const life = fair * (1 - smoothstep(0.02, 0.2, w.freshSnow));
    const px = player.position.x,
      pz = player.position.z,
      py = player.position.y;
    const warmCeiling = (renderer.atmosphere.seaTemp - 5) / lapseAt(coastalWarmth(wilderness.planet, px, pz));
    const arid = aridityAt(wilderness, px, pz);
    const sea = waterKindAt(wilderness, px, pz) === 'sea';
    const groundY = wilderness.heightAt(px, pz);
    const oasis = 1 - smoothstep(0.5, 4, groundY - WATER_LEVEL);
    const treeline = treelineAt(wilderness, px, pz);
    // Butterflies & fireflies vanish over open sea, arid desert (outside oases), and snowy peaks.
    const insectClimate = sea
      ? 0
      : (1 - smoothstep(0.32, 0.54, arid) * (1 - 0.6 * oasis)) *
        (1 - smoothstep(treeline - 8, treeline, py));
    const lowland = fireflyHabitat(py);
    const fireflies =
      (1 - day) * Math.min(1, summer + 0.5 * spring + 0.25 * autumn) * life * lowland * insectClimate;
    const calm = 1 - smoothstep(5, 10, Math.hypot(w.windX, w.windZ));
    const warmth = 1 - smoothstep(warmCeiling - 5, warmCeiling, py);
    const butterflies =
      day * (spring + summer + 0.3 * autumn) * calm * (1 - 0.6 * w.cloud) * life * warmth * insectClimate;
    renderer.critters.update(
      dt,
      px,
      pz,
      (x, z) => wilderness.heightAt(x, z),
      { fireflies, butterflies, warmCeiling, windX: w.windX, windZ: w.windZ },
    );
    // Birds go to roost at dusk and keep off in rain and gales, deserts and deep ocean.
    const gale = 1 - smoothstep(9, 16, Math.hypot(w.windX, w.windZ));
    const birdClimate = (1 - 0.85 * smoothstep(0.4, 0.65, arid)) * (sea ? 0.25 : 1);
    const birds =
      day *
      (1 - Math.min(1, 1.5 * (w.rain + w.snowfall))) *
      gale *
      birdClimate;
    renderer.birds.update(
      dt,
      player.position.x,
      player.position.z,
      // Flocks spawn 28–58 m above ground. A distant bird must not build a road tile.
      (x, z) => Math.max(WATER_LEVEL, wilderness.terrainHeightAt(x, z)),
      birds,
    );
  }

  dispose(): void {
    this.scenery?.steps.return({ seas: [], springs: [] });
    this.scenery = null;
    for (const r of this.release) r();
  }
}
