import { RoleAttackTool } from '@/systems/tools/role-attack';
import { localInk } from '@/systems/figures/ink-transition';
// Composition root for the open world. This is the only file that knows every system; to add
// a feature, write a system and add one line in the list below.
import { Input } from '@/engine/input/input';
import { ModelStreaming } from '@/engine/render/model-streaming';
import { InkRenderer } from '@/engine/render/renderer';
import { warmShaders } from '@/engine/render/warm-up';
import { EventBus, type GameEvents } from '@/game/events';
import { Loop } from '@/game/loop';
import type { GameContext, System } from '@/game/types';
import { worldRef } from '@/game/types';
import { Hud } from '@/shell/hud';
import { ObjectiveSystem } from '@/shell/objectives';
import { CharacterPanel } from '@/shell/character-panel';
import { AtmosphereSystem } from '@/systems/atmosphere/atmosphere';
import { AudioSystem } from '@/systems/audio/audio-system';
import { EffectsSystem } from '@/systems/effects/effects';
import { loadCourier } from '@/systems/figures/quaternius-courier';
import { loadResident, residentModelForCharacter } from '@/systems/figures/resident-models';
import type { GLTF } from '@/engine/render/gltf-loader';
import { modelLoading, prepareModelFrame } from '@/engine/render/model-loading';
import { animalModelUrl, preloadAnimal } from '@/systems/combat/ink-animal';
import { type WildModelKey } from '@/content/wild-models';
import { pairedInk } from '@/content/player-model-roster';
import { CombatOverlay } from '@/shell/combat-overlay';
import { PlaytestSystem } from '@/systems/playtest/playtest-system';
import { CityRegistry } from '@/systems/city/city-registry';
import { CityScene } from '@/systems/city/city-scene';
import { ClockSystem } from '@/systems/clock/clock';
import { DebugPanel } from '@/systems/debug/debug-panel';
import { InteractionSystem } from '@/systems/interaction/interaction';
import { PlayerSystem } from '@/systems/player/player';
import { PlayerFollowView } from '@/systems/player/spectator';
import { SaveSystem } from '@/systems/save/save-system';
import { SceneManager } from '@/systems/scenes/scene-manager';
import { Dungeons } from '@/systems/dungeon/dungeons';
import { WeaponSlot } from '@/systems/tools/weapons';
import { Marker } from '@/systems/tools/marker';
import { InfectionSystem } from '@/systems/combat/infection';
import { CombatSystem } from '@/systems/combat/combat';
import { npcBattles } from '@/systems/combat/npc-combat';
import { InkDropSystem } from '@/systems/combat/ink-drop';
import { ToolBelt } from '@/systems/tools/tool';
import { WildScene } from '@/systems/wilderness/wild-scene';
import type { Connection } from '@/systems/net/connection';
import { ArenaSystem } from '@/systems/arena/arena-system';
import { ArenaHud } from '@/shell/arena-hud';
import { NetSystem } from '@/systems/net/net-system';
import { RemotePlayers } from '@/systems/net/remote-players';
import { type Fix, applyFix } from '@/world/net/fix';
import { worldPatchContext } from '@/world/net/patch-context';
import { standInSlice, withSlice } from '@/world/net/slices';
import { type Patch, applyPatch } from '@/world/patch';
import { levelOf } from '@/world/progression';
import type { WorldState } from '@/world/state';
import type { KeyValue, WorldStore } from '@/world/store';
import { Homecomings } from '@/world/city/homecoming';
import { createWilderness } from '@/world/wilderness/generator';
import { LoadingProgress, loadingFrame } from '@/game/loading';
import { characterModel, type Look } from '@/content/characters';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export interface OpenWorld {
  readonly ctx: GameContext;
  readonly scenes: SceneManager;
  readonly belt: ToolBelt;
  /** The weapons in hand (drawn with the player's own hands). */
  readonly weapons: WeaponSlot;
  /** The player: its swimming arms are drawn in the player's own colours too. */
  readonly player: PlayerSystem;
  readonly save: SaveSystem;
  readonly loop: Loop;
  readonly clock: ClockSystem;
  readonly audio: AudioSystem;
  readonly hud: Hud;
  readonly playtest: PlaytestSystem;
  /** The server world this client is in; null when playing alone. */
  readonly net: NetSystem | null;
  /** The arena of that server world; null when playing alone. */
  readonly arena: ArenaSystem | null;
  /** Set the player's chosen 3D Ink Monster appearance (undefined = default evolution form). */
  setInkModel(key?: WildModelKey): void;
  prepareFirstFrame(): Promise<void>;
  dispose(): void;
}

export async function startOpenWorld(opts: {
  canvas: HTMLCanvasElement;
  hudRoot: HTMLElement;
  state: WorldState;
  store: WorldStore;
  spawnSeed: number;
  /** Where the playtest log is kept; null keeps it in memory only. */
  kv?: KeyValue | null;
  /** Joined to a world server (multiplayer); absent when playing alone. */
  net?: Connection;
  /** AI controls the actor instead of physical input; both use a third-person camera. */
  spectate?: boolean;
  /** Includes external AI clients that can also accept local input. */
  aiPlayer?: boolean;
  onError: (e: unknown) => void;
  loading: LoadingProgress;
  onHeroReady: (source: GLTF | undefined) => void;
  look: Look;
  quality: 'high' | 'low';
}): Promise<OpenWorld> {
  const loading = opts.loading;
  // The player's model is by far the largest download, so it runs alongside the world build
  // rather than ahead of it. Both loaders cache the template for gameplay, while the loading
  // portrait owns a separate skeleton and appears as soon as the saved form is parsed.
  const nativeCharacter = residentModelForCharacter(opts.look.character);
  const ink = pairedInk(opts.look.character);
  // An infected player needs the creature first and the person they can return to after it.
  const inkShare = opts.state.infectedAt ? 0.3 : 0;
  const humanProgress = (fraction: number): void =>
    loading.report('character', inkShare + (1 - inkShare) * 0.95 * fraction);
  const downloaded = (report: (fraction: number) => void) => (event: ProgressEvent): void => {
    if (event.total > 0) report(Math.min(1, event.loaded / event.total));
  };
  const loadHuman = async () => {
    if (characterModel(opts.look.character)) await loadCourier(opts.look.character, humanProgress);
    return nativeCharacter ? loadResident(nativeCharacter, downloaded(humanProgress)) : undefined;
  };
  const character = (async () => {
    if (opts.state.infectedAt) {
      opts.onHeroReady(await preloadAnimal(ink, downloaded((f) => loading.report('character', inkShare * f))));
      await loadHuman();
    } else opts.onHeroReady(await loadHuman());
    loading.report('character', 1);
  })();
  // Awaited once the world is ready; a failure before then must not count as unhandled.
  character.catch(() => {});
  loading.focus('world');
  await loadingFrame();
  const lifetime = new AbortController();
  const ctx = {} as Mutable<GameContext>;
  ctx.state = opts.state;
  ctx.events = new EventBus<GameEvents>();
  ctx.renderer = new InkRenderer(opts.canvas, loading.track('textures'));
  ctx.renderer.setQuality(opts.quality);
  ctx.input = new Input(opts.canvas, lifetime.signal, !opts.spectate);
  ctx.wilderness = createWilderness(opts.state.seed, opts.state.legacyTowns, opts.state.terrainVersion, opts.state.circumference);
  ctx.renderer.planet = ctx.wilderness.planet;
  ctx.renderer.sandTerrain = ctx.wilderness;
  ctx.renderer.cruiseHeightAt = ctx.wilderness.rawHeightAt;
  const cities = new CityRegistry(ctx);
  ctx.cities = cities;
  // a town nobody here has walked to yet still has a layout: work it out when a patch needs it
  const patchContext = {
    ...worldPatchContext(
      ctx.wilderness,
      (id) => {
        const known = ctx.cities.byId(id);
        if (known) return known;
        const e = ctx.cities.entranceOf(id);
        return e ? ctx.cities.layout(e) : null;
      },
      (id) => ctx.cities.progress(id),
      (id) => [...ctx.state.wildOccupations.values()].some(a => a.members.includes(id)),
    ),
    playerSite: () => {
      const { x, y, z } = ctx.player.position;
      return { scene: worldRef(ctx.scenes.active.ref), x, y, z };
    },
  };
  ctx.apply = (patch) => {
    // Only the host can see every nearby player, including spectators outside the render budget.
    if ((patch.kind === 'overrun' || patch.kind === 'startCounterattack' || patch.kind === 'finishCounterattack') && ctx.net) {
      ctx.net.sendPatch(patch);
      return { ok: true };
    }
    const levelBefore = levelOf(ctx.state.growth.xp);
    const pointsBefore = ctx.state.growth.points;
    const weaponsBefore = ctx.state.inventory.weapons.length;
    const result = applyPatch(ctx.state, patch, patchContext);
    if (result.ok) {
      // in a server world the server judges it too, and tells the others
      ctx.net?.sendPatch(patch);
      ctx.events.emit('patch:applied', { patch });
      const g = ctx.state.growth;
      const level = levelOf(g.xp);
      if (level > levelBefore) ctx.events.emit('growth:level', { level });
      for (const key of ctx.state.inventory.weapons.slice(weaponsBefore))
        ctx.events.emit('weapon:unlocked', { key });
      if (g.points > pointsBefore)
        ctx.events.emit('growth:points', { gained: g.points - pointsBefore, total: g.points });
    } else ctx.events.emit('patch:rejected', { patch, reason: result.reason });
    return result;
  };

  // the held rifle hangs off the camera, so the camera has to be in the scene graph
  ctx.renderer.scene.add(ctx.renderer.camera);
  let inkModel: WildModelKey = ink;
  const combat = new CombatSystem(ctx, () => inkModel, () => ctx.player?.currentLook ?? opts.look);
  ctx.combat = combat;
  const interactions = new InteractionSystem(ctx);
  ctx.interactions = interactions;
  const player = new PlayerSystem(ctx, opts.spectate, true);
  ctx.player = player;
  if (!opts.aiPlayer && !opts.spectate) ctx.dungeons = new Dungeons(ctx, opts.hudRoot);
  const homecomings = new Homecomings(ctx.wilderness, ctx.state);
  const wild = new WildScene(ctx, homecomings, opts.spawnSeed);
  const scenes = new SceneManager(
    ctx,
    wild,
    (entrance, layout, physics) => new CityScene(ctx, entrance, layout, physics, homecomings),
  );
  ctx.scenes = scenes;
  const weapons = new WeaponSlot(ctx);
  weapons.setLook(opts.look);
  player.setLook(opts.look);
  const belt = new ToolBelt(ctx, [new RoleAttackTool(ctx, () => player.currentLook), weapons, new Marker(ctx)]);
  const inkDrop = new InkDropSystem(ctx);
  const save = new SaveSystem(ctx, opts.store);
  const clock = new ClockSystem(ctx);
  const objectives = new ObjectiveSystem(ctx, scenes);
  const panel = new CharacterPanel(ctx, opts.hudRoot.parentElement ?? opts.hudRoot);
  const audio = new AudioSystem(ctx);
  const effects = new EffectsSystem(ctx);
  const atmosphere = new AtmosphereSystem(ctx);
  const hud = new Hud(ctx, opts.hudRoot, belt, scenes, objectives);
  // after the HUD, which rewrites its root when built
  const overlay = new CombatOverlay(ctx, opts.hudRoot);
  const playtest = new PlaytestSystem(ctx, opts.kv ?? null);
  const debug = new DebugPanel(ctx, opts.hudRoot.parentElement ?? opts.hudRoot);
  // a server world: other players, and the line to the server
  let net: NetSystem | null = null;
  let remote: RemotePlayers | null = null;
  let arena: ArenaSystem | null = null;
  let arenaHud: ArenaHud | null = null;
  if (opts.net) {
    remote = new RemotePlayers(ctx, opts.hudRoot);
    // another player's patch, already judged by the server: only its effect on the shared world
    // lands here; what it pays goes to a stand-in and is thrown away
    const standIn = standInSlice();
    // set the server's values, and tell the town on screen what that changed (as others' doing:
    // it updates what is shown, with none of this player's own sounds or rewards)
    const correct = (fix: Fix | null): void => {
      const c = applyFix(ctx.state, fix);
      if (!c.city) return;
      const city = c.city;
      for (const monster of c.defeated)
        ctx.events.emit('patch:applied', { patch: { kind: 'defeat', city, monster }, remote: true });
    };
    const run = (patch: Patch, fix: Fix | null): void => {
      // the patch creates the town's save if this client has none yet; the fix then sets its values
      const r = withSlice(ctx.state, standIn, () => applyPatch(ctx.state, patch, patchContext));
      if (r.ok) ctx.events.emit('patch:applied', { patch, remote: true });
      correct(fix);
    };
    // a patch in a town this client has not worked out yet waits while the worker lays it out,
    // rather than stalling the frame (in order; after a few seconds it is worked out here)
    const waiting: { patch: Patch; fix: Fix | null; since: number }[] = [];
    const remotePatches = {
      apply(patch: Patch, fix: Fix | null): void {
        if ('city' in patch && !ctx.cities.byId(patch.city)) {
          const e = ctx.cities.entranceOf(patch.city);
          if (!e) return;
          ctx.cities.prefetch(e);
          waiting.push({ patch, fix, since: performance.now() });
        } else if (waiting.length) waiting.push({ patch, fix, since: performance.now() });
        else run(patch, fix);
      },
      flush(): void {
        while (waiting.length) {
          const w = waiting[0]!;
          const ready = !('city' in w.patch) || ctx.cities.byId(w.patch.city);
          if (!ready && performance.now() - w.since < 3000) break;
          waiting.shift();
          run(w.patch, w.fix);
        }
      },
      correct,
    };
    net = new NetSystem(ctx, opts.net, remote, remotePatches, () => belt.inHand(), opts.aiPlayer);
    ctx.net = net;
    arena = new ArenaSystem(ctx, net, remote, weapons, !!opts.aiPlayer);
    ctx.arena = arena;
    arenaHud = new ArenaHud(ctx, arena, opts.hudRoot);
  }

  // Order matters: movement, then the scene streams around the new position, then
  // interaction/tools read the settled camera, then HUD and save observe the result.

  const followView = new PlayerFollowView(ctx, player, belt);
  const battles = npcBattles(ctx);
  const systems: System[] = [
    clock,
    ...(net ? [net] : []),
    player,
    combat,
    scenes,
    battles,
    { id: 'npc-outings', update: () => battles.paths.updateOutings() },
    panel,
    new InfectionSystem(ctx, () => player.currentLook, true, () => inkModel),
    ...(remote ? [remote] : []),
    ...(arena ? [arena] : []),
    interactions,
    belt,
    followView,
    inkDrop,
    objectives,
    hud,
    audio,
    effects,
    atmosphere,
    overlay,
    ...(arenaHud ? [arenaHud] : []),
    playtest,
    save,
    debug,
  ];

  const nextFrame = loadingFrame;
  // Every asset reports immediately, including while terrain is being generated.
  const assets = Promise.all([
    ctx.renderer.texturesReady,
    audio.preloadEffects(loading.track('sounds')).catch((e) => {
      console.warn('使用备用音效：', e);
      loading.report('sounds', 1);
    }),
  ]);
  loading.report('world', 1);
  loading.focus('terrain');
  await nextFrame();
  scenes.restore(opts.state.player);
  // Warm the nearest town(s) in the background city-worker while the main thread builds terrain/grass.
  {
    const p = ctx.player.position;
    const nearbyTowns = [...ctx.wilderness.entrancesNear(p.x, p.z, 1)].sort(
      (a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z),
    );
    for (const town of nearbyTowns.slice(0, 2)) cities.prefetch(town);
  }
  let terrainReady = false;
  await wild.prepareStartup(nextFrame, (stage, done, total) => {
    if (stage === 'terrain') terrainReady = done === total;
    if (stage !== 'landscape' || terrainReady) loading.focus(stage);
    loading.report(stage, done, total);
  });
  loading.waitingFor(['textures', 'sounds']);
  await assets;
  loading.focus('shaders');
  await nextFrame();
  // Compile the variants a city or effect will need before they are drawn.
  await warmShaders(ctx.renderer, loading.track('shaders'), loadingFrame);
  // Nothing above needs the player's model. prepareFirstFrame compiles its own materials.
  loading.waitingFor(['character']);
  await character;

  const resize = (): void => ctx.renderer.resize();
  window.addEventListener('resize', resize, { signal: lifetime.signal });

  // Turning into ink is one hit or one menu choice away: have that form ready first.
  const streaming = new ModelStreaming([animalModelUrl(ink)]);
  // Keep the connection alive at the entrance. Instance coordinates and
  // interaction state must never reach the world save or motion packets.
  const local = ctx.dungeons;
  const instanceSystems = local && (net ? [net, local] : [local]);
  // In the arena the open world stands still: nothing of it may read coordinates that are not its.
  const worldOnly = new Set(['npc-battles', 'npc-outings', 'ink-drop', 'objectives', 'save']);
  const arenaSystems = systems.filter((s) => !worldOnly.has(s.id));
  const loop = new Loop(
    systems,
    (first, simulationOnly) => {
      scenes.setFrameMode(first, simulationOnly);
      battles.paths.setFrameMode(first);
      ctx.input.update();
      if (first && !simulationOnly && !local?.active && scenes.active.ref.kind === 'city')
        local?.updateOverworld();
    },
    () => {
      if (local?.active) {
        local.render();
        return;
      }
      const p = ctx.player.position;
      ctx.renderer.flightAltitude = ctx.player.flying
        ? Math.max(0, p.y - Math.max(0, ctx.wilderness.heightAt(p.x, p.z)))
        : 0;
      if (ctx.renderer.camera.visible) followView.render();
      else ctx.renderer.renderFrame(p);
      remote?.renderTags(
        ctx.renderer.camera.visible ? followView.camera : ctx.renderer.camera,
        opts.aiPlayer && ctx.renderer.camera.visible && !ctx.state.observing ? followView.head : undefined,
      );
      streaming.frame();
    },
    opts.onError,
    () => local?.active ? instanceSystems : scenes.active.ref.kind === 'arena' ? arenaSystems : undefined,
  );
  return {
    clock,
    ctx,
    scenes,
    belt,
    weapons,
    player,
    save,
    playtest,
    loop,
    audio,
    hud,
    net,
    arena,
    setInkModel(key?: WildModelKey) {
      inkModel = pairedInk(player.currentLook.character);
      const morph = localInk.get(ctx);
      if (morph) morph.model = inkModel;
    },
    async prepareFirstFrame() {
      // The saved faction/model has been applied by main before this point.
      if (ctx.state.infectedAt) await preloadAnimal(inkModel);
      loading.focus('frame');
      await prepareModelFrame(modelLoading, () => {
        // Zero elapsed time: build/draw actors without advancing the world clock.
        loop.step(0);
        return scenes.startupCharactersReady;
      }, loadingFrame);
      // All cached actors and animation poses are now installed; compile their actual materials.
      await ctx.renderer.prepareShaders(() => {}, loadingFrame);
      loop.step(0);
      await ctx.renderer.waitForFrame(loadingFrame);
      streaming.enabled = true;
    },
    dispose() {
      streaming.dispose();
      net?.leave();
      loop.stop();
      void save.flush();
      lifetime.abort();
      local?.dispose();
      for (const s of [...systems].reverse()) s.dispose?.();
      ctx.events.clear();
      cities.dispose();
      ctx.renderer.dispose();
    },
  };
}
