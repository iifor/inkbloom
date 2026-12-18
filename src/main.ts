// Page entry: load or create the world save, start the open world, and drive the menus and
// pointer lock. URL options: ?seed=<n> seeds the first local world,
// ?server=<host:port> joins a world server instead (multiplayer; see server/main.ts).
import { CHARACTER_KEYS, defaultLook, type Look } from './content/characters';
import { ACCENT_COLORS } from './content/palette';
import { startOpenWorld, type OpenWorld } from './modes/open-world';
import { prepareOffline } from './shell/offline';
import { Menu } from './shell/menu';
import { knownSettlements } from './shell/planet-settlements';
import { aiRequest, type AiRun } from './shell/ai-session';
import { aiEntryUrl, claimAiPage, gatherAiParty } from './shell/ai-party';
import { installDevTools } from './shell/dev-tools';
import { CharacterPreview } from './systems/figures/preview';
import { StartupScreen } from './shell/startup';
import { LoadingProgress, loadingFrame } from './game/loading';
import {
  type Connection,
  JoinRefused,
  NetStore,
  connect,
  playerToken,
  serverUrl,
  roomServerUrl,
  watchRooms,
} from './systems/net/connection';
import { ROOM_CODE, type RoomRequest } from './world/net/protocol';
import { PlanetGeography } from './world/planet/geography';
import { planetWaypoints, waypointVisited } from './world/planet/waypoints';
import type { SurfacePoint } from './world/planet/surface';
import { hashAt, hashString } from './world/math/hash';
import { deserializeSlice, putSlice } from './world/net/slices';
import { cleanName, DEFAULT_NAME, loadProfile, saveProfile } from './world/profile';
import { normalizeContinents, type ContinentName } from './content/continent-unlocks';
import { loadSettings, saveSettings, type Settings } from './world/settings';
import { deserializeWorld, type WorldState } from './world/state';
import { type KeyValue, LocalWorldStore, type WorldStore, browserKeyValue } from './world/store';
import { canChangeFactionAtAltar } from './systems/city/travel-altar';
import { travelAltar } from './world/city/travel-altar';
import type { Faction, FactionPatch, PatchResult } from './world/patch';

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const hudRoot = document.querySelector<HTMLElement>('#hud')!;
const overlay = document.querySelector<HTMLElement>('#overlay')!;
const errorText = document.querySelector<HTMLElement>('#overlay-error')!;
const startup = document.querySelector<HTMLElement>('#startup')!;
const startupScreen = new StartupScreen(startup);

const loading = new LoadingProgress((fraction, label) => startupScreen.update(fraction, label));

/** Once the game has failed, the only way forward is a fresh page. */
function showFatal(e: unknown): void {
  console.error(e);
  reportAiStatus(e instanceof Error ? e.message : String(e), 'error');
  if (document.pointerLockElement) document.exitPointerLock();
  startupScreen.hide();
  overlay.hidden = false;
  delete overlay.dataset.screen;
  overlay.querySelector('.menu-body')!.innerHTML = '<h2>出错了</h2><button id="reload">重新加载</button>';
  overlay.querySelector<HTMLButtonElement>('#reload')!.onclick = () => location.reload();
  errorText.textContent = e instanceof Error ? e.message : String(e);
}

function reportAiStatus(status: string, phase?: 'error' | 'waiting' | 'ready'): void {
  if (window.parent !== window && new URLSearchParams(location.search).get('embedded') === '1')
    window.parent.postMessage({ type: 'miralan:ai-status', status, phase }, location.origin);
}

/** Reload into a server world, or (null) back to playing alone. */
function openServer(address: string | null): void {
  const url = new URL(location.href);
  url.searchParams.delete('room');
  url.searchParams.delete('server');
  url.searchParams.delete('ai');
  history.replaceState(address ? { address } : null, '', url);
  location.reload();
}

/** A server's password, as the player last typed it for that server. */
const passwordKey = (url: string): string => `inkbloom:pw:${url}`;
const aiRoomPasswordKey = (code: string): string => `inkbloom:ai-room-pw:${code}`;

function openAiPage(mode: 'invite' | 'watch' = 'watch'): void {
  const url = aiEntryUrl(location.href, mode);
  const back = { url: location.pathname + location.search, state: history.state };
  history.replaceState(mode === 'watch' ? { watchReturn: back } : null, '', url);
  location.reload();
}

/** Reload the existing AI session only when its game page is reachable. */
function scheduleAiReconnect(label: HTMLElement, signal: AbortSignal): void {
  let attempt = Number(history.state?.aiReconnect ?? 0);
  const retry = async () => {
    if (signal.aborted) return;
    const seconds = Math.min(15, 2 ** Math.min(4, attempt++));
    label.textContent = `联机已断开 · ${seconds} 秒后第 ${attempt} 次重连`;
    const timer = window.setTimeout(async () => {
      signal.removeEventListener('abort', cancel);
      if (signal.aborted) return;
      try {
        const page = await fetch(location.pathname, {
          method: 'HEAD', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
        });
        if (!page.ok) throw Error();
      } catch {
        if (!signal.aborted) void retry();
        return;
      }
      if (signal.aborted) return;
      history.replaceState({ ...history.state, aiReconnect: attempt }, '');
      location.reload();
    }, seconds * 1000);
    function cancel() { clearTimeout(timer); }
    signal.addEventListener('abort', cancel, { once: true });
  };
  void retry();
}
/** Could not join: say why, offer to try again (with a password, if it wants one) or play alone. */
function showJoinFailed(kv: KeyValue, url: string, e: unknown, room?: RoomRequest, aiRun?: AiRun): void {
  const wantsPassword = e instanceof JoinRefused && (e.password || e.roomPassword);
  const label = e instanceof JoinRefused && e.roomPassword ? '房间密码' : '服务器密码';
  startupScreen.hide();
  overlay.hidden = false;
  overlay.querySelector('.menu-body')!.innerHTML = `<h2>没能加入联机</h2><p></p>
    ${wantsPassword ? `<label>${label} <input type="password" id="pw" maxlength="128" autocomplete="off"></label>` : ''}
    <button class="primary" id="retry">${wantsPassword ? '加入' : '再试一次'}</button><button id="alone">${aiRun ? '返回 AI 玩家名单' : '单人游戏'}</button>`;
  overlay.querySelector('.menu-body p')!.textContent = e instanceof Error ? e.message : String(e);
  const pending = new AbortController();
  if (aiRun && history.state?.aiReconnect && !(e instanceof JoinRefused)) {
    scheduleAiReconnect(overlay.querySelector('.menu-body p')!, pending.signal);
    window.addEventListener('pagehide', () => pending.abort(), { once: true });
  }
  overlay.querySelector<HTMLButtonElement>('#retry')!.onclick = () => {
    pending.abort();
    const pw = overlay.querySelector<HTMLInputElement>('#pw');
    if (pw && e instanceof JoinRefused && e.roomPassword && room?.action === 'join')
      sessionStorage.setItem(
        aiRun ? aiRoomPasswordKey(room.code) : `inkbloom:room-pw:${room.code}`,
        pw.value,
      );
    else if (pw) kv.setItem(passwordKey(url), pw.value);
    location.reload();
  };
  overlay.querySelector<HTMLButtonElement>('#alone')!.onclick = () => {
    pending.abort();
    if (aiRun) openAiPage();
    else openServer(null);
  };
}

async function boot(): Promise<void> {
  loading.focus('world');
  const params = new URLSearchParams(location.search);
  const { kv, persistent } = browserKeyValue();
  let settings = loadSettings(kv);
  let profile = loadProfile(kv);
  const aiEntry = location.pathname === '/ai' || params.has('ai');
  const aiEmbedded = aiEntry && params.get('embedded') === '1' && window.parent !== window;
  const inviteOnStart = !aiEmbedded && params.has('inviteAi');
  const aiRoomFilter = params.get('room')?.trim().toUpperCase();
  const aiId = aiEmbedded ? params.get('profile') : undefined;
  if (aiEntry && !aiEmbedded && !inviteOnStart) {
    startupScreen.hide();
    document.querySelector<HTMLElement>('#app')!.hidden = true;
    const { mountAiWatchPage } = await import('./shell/ai-watch-page');
    mountAiWatchPage(kv, aiRoomFilter, () => {
      const back = history.state?.watchReturn;
      const url = new URL(back?.url ?? '/', location.origin);
      // Only return to the local human game, never to another AI controller.
      if (url.origin !== location.origin || url.pathname !== '/') { url.href = new URL('/', location.origin).href; }
      history.replaceState(back?.state ?? null, '', url);
      location.reload();
    });
    return;
  }
  // Public invitation links enter the human's game. Only hosted clients run as AI.
  if (inviteOnStart) {
    const url = new URL(location.href);
    url.pathname = '/';
    for (const key of ['ai', 'profile', 'embedded', 'partyLeader']) url.searchParams.delete(key);
    if (!url.searchParams.get('room')) url.searchParams.delete('room');
    url.searchParams.set('inviteAi', '1');
    history.replaceState({ address: history.state?.address }, '', url);
  }
  let embeddedGame: OpenWorld | undefined;
  let aiViewActive = false;
  if (aiEmbedded) window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.source !== window.parent || event.data?.type !== 'miralan:ai-view' || typeof event.data.active !== 'boolean') return;
    aiViewActive = event.data.active;
    embeddedGame?.loop.setSimulationOnly(!aiViewActive);
  });
  let aiRun: AiRun | undefined;
  let aiNotice: string | undefined;
  if (typeof aiId === 'string') {
    try {
      const profiles = await aiRequest<AiRun[]>('profiles', AbortSignal.timeout(6000));
      aiRun = profiles.find((entry) => entry.id === aiId);
      if (aiRun && aiRoomFilter !== undefined) aiRun = { ...aiRun, room: aiRoomFilter };
      if (!aiRun) aiNotice = '上次选择的 AI 玩家已不可用，请重新选择。';
    } catch (error) {
      aiNotice = error instanceof Error ? error.message : '暂时无法读取 AI 玩家';
    }
    if (!aiRun) throw Error(aiNotice ?? '该 AI 不可用');
    aiRun.invitation = new URLSearchParams(location.hash.slice(1)).get('invitation') ?? undefined;
    await claimAiPage(aiRun.id);
  }
  const aiName = aiRun?.nickname ?? (!inviteOnStart && !aiEmbedded && params.has('aiPlayer') ? cleanName(params.get('aiPlayer')) : null);
  if (aiEmbedded) {
    settings = { ...settings, quality: 'low', volume: 0, music: 0 };
    document.documentElement.classList.add('ai-embedded');
    await import('./shell/ai-lobby.css');
  }
  if (aiName) profile = { name: aiName, look: defaultLook('yanzhou') };
  const local = new LocalWorldStore(kv);
  let store: WorldStore = local;
  const notices: string[] = [];
  if (!persistent) notices.push('浏览器不允许本地存储：这次的进度不会保存');
  let state: WorldState;
  // a server world: the server sends the world and this player's own things
  const address: string | null = aiEmbedded
    ? aiRun && !aiRun.room
      ? roomServerUrl()
      : null
    : params.get('server') || history.state?.address || (inviteOnStart && !aiRoomFilter ? roomServerUrl() : null);
  const code = aiEmbedded ? aiRun?.room || undefined : aiRoomFilter || undefined;
  const room: RoomRequest | undefined = address
    ? undefined
    : code !== undefined
      ? { action: 'join', code }
      : !aiEmbedded && history.state?.createRoom
        ? { action: 'create' }
        : undefined;
  const roomKey = aiRun
    ? aiRoomPasswordKey(aiRun.room)
    : `inkbloom:room-pw:${room?.action === 'join' ? room.code : 'create'}`;
  let net: Connection | undefined;
  let token: string;
  let aiToken = '';
  if (address || room) {
    const url = address ? serverUrl(address) : roomServerUrl();
    if (room?.action === 'join' && !ROOM_CODE.test(room.code)) {
      showJoinFailed(kv, url, new Error('房间号格式无效'), room, aiRun);
      return;
    }
    overlay.hidden = true;
    startup.hidden = false;
    loading.focus('world');
    // Remember the destination for retries and the direct-connect form.
    if (address && !aiRun) {
      kv.setItem('inkbloom:server', address);
      const clean = new URL(location.href);
      clean.searchParams.delete('server');
      clean.searchParams.delete('room');
      history.replaceState({ address }, '', clean);
    }
    const p = profile ?? { name: DEFAULT_NAME, look: defaultLook('yanzhou') };
    token = playerToken(kv, aiRun ? `${url}:ai-profile:${aiRun.id}` : aiName ? `${url}:ai:${aiName}` : url);
    if (aiRun) aiToken = token;
    try {
      net = await connect(url, {
        room,
        roomPassword: room?.action === 'join' && aiRun
          ? (sessionStorage.getItem(roomKey) ?? sessionStorage.getItem(`inkbloom:room-pw:${room.code}`) ?? '')
          : room ? (sessionStorage.getItem(roomKey) ?? '') : undefined,
        token,
        name: p.name,
        look: p.look,
        password: kv.getItem(passwordKey(url)) ?? '',
      });
    } catch (e) {
      showJoinFailed(kv, url, e, room, aiRun);
      return;
    }
    if (aiRun && history.state?.aiReconnect) history.replaceState({ ...history.state, aiReconnect: 0 }, '');
    if (room && net.welcome.room && !aiRun) {
      const clean = new URL(location.href);
      clean.searchParams.set('room', net.welcome.room);
      history.replaceState(null, '', clean);
      if (room.action === 'create') {
        const password = sessionStorage.getItem(roomKey);
        if (password) sessionStorage.setItem(`inkbloom:room-pw:${net.welcome.room}`, password);
        sessionStorage.removeItem(roomKey);
      }
    }
    state = deserializeWorld(net.welcome.world);
    putSlice(state, deserializeSlice(net.welcome.you));
    store = new NetStore();
  } else {
    const seedParam = params.get('seed');
    const requestedSeed = seedParam !== null && /^-?\d+$/.test(seedParam) ? Number(seedParam) : NaN;
    const seed = Number.isSafeInteger(requestedSeed) ? requestedSeed : crypto.getRandomValues(new Uint32Array(1))[0]!;
    state = await local.open(seed, notices);
    token = playerToken(kv, 'local');
    if (params.has('world') || params.has('seed')) {
      const url = new URL(location.href);
      url.searchParams.delete('world');
      url.searchParams.delete('seed');
      history.replaceState(history.state, '', url);
    }
  }

  if (net && !profile) {
    profile = { name: DEFAULT_NAME, look: defaultLook('yanzhou') };
    saveProfile(kv, profile);
  }
  loading.report('world', 1, 2);
  const look = profile?.look ?? defaultLook('yanzhou');
  const game: OpenWorld = await startOpenWorld({
    canvas,
    hudRoot,
    state,
    store,
    spawnSeed: hashAt(state.seed, 'player-birth', hashString(state.id), hashString(token)),
    kv,
    net,
    spectate: !!aiRun,
    aiPlayer: !!aiName,
    onError: showFatal,
    loading,
    look,
    onHeroReady(source) {
      if (source && !aiEmbedded) startupScreen.showHero(source, look, !!state.infectedAt);
      startupScreen.startMusic(settings);
    },
    quality: settings.quality,
  });
  installDevTools(game);
  if (aiEmbedded) {
    embeddedGame = game;
    game.loop.setSimulationOnly(!aiViewActive);
  }
  for (const text of notices) game.ctx.events.emit('toast', { text, seconds: 8 });

  const apply = (s: Settings): void => {
    settings = s;
    if (!aiName) saveSettings(kv, s);
    game.ctx.input.sensitivity = 0.0022 * s.sensitivity;
    game.ctx.renderer.setFov(s.fov);
    game.ctx.renderer.setQuality(s.quality);
    game.clock.timeScale = s.timeScale;
    game.audio.synth.setVolumes({ master: s.volume, sfx: s.sfx, music: s.music });
  };
  apply(settings);

  // the hands holding the weapons, and swimming, are this character's
  const dress = (look: Look): void => {
    game.weapons.setLook(look);
    game.player.setLook(look);
  };
  if (profile) {
    dress(profile.look);
    game.setInkModel(profile.inkModel);
  }
  /** Records the first arrival on a continent. Nothing is gated by it yet. */
  const visitContinent = (region: { name: string; landscape: string } | undefined): void => {
    const name = region?.name;
    if (!name || !profile) return;
    const known = normalizeContinents(profile.continents);
    if (known.includes(name as ContinentName)) return;
    const next = normalizeContinents([...known, name]);
    if (next.length === known.length) return;
    profile = { ...profile, continents: next };
    if (!aiName) saveProfile(kv, profile);
    game.ctx.events.emit('toast', {
      text: `踏足【${name}】· ${region.landscape}`,
      seconds: 6,
    });
  };
  game.ctx.events.on('title', () => {
    if (game.scenes.active.ref.kind === 'arena') return;
    const pos = game.player.position;
    visitContinent(game.ctx.wilderness.planet?.region(pos.x, pos.z));
  });
  loading.focus('frame');
  await loadingFrame();
  await game.prepareFirstFrame();
  loading.report('frame', 1, 3);
  await game.ctx.renderer.waitForFrame(loadingFrame);
  loading.report('frame', 2, 3);
  const preview = new CharacterPreview(game.ctx);
  const world = state;
  let previewPlanet: PlanetGeography | undefined;
  const input = game.ctx.input;
  const openFaction = (altar?: string): void => {
    if (!net) game.loop.setPaused(true);
    input.suspended = true;
    input.clear();
    input.exitLock();
    menu.selectFaction(altar);
  };
  // Reloading into a room loses the browser's click activation. Enter immediately;
  // the first click on the world starts audio and captures the mouse, without firing.
  const activateOnlineControls = (event: MouseEvent): void => {
    if (!overlay.hidden || event.button !== 0) return;
    canvas.removeEventListener('mousedown', activateOnlineControls, true);
    event.stopImmediatePropagation();
    input.clear();
    game.audio.start();
    void input.requestLock();
  };
  const applyFactionChoice = async (faction: Faction, altar?: string): Promise<PatchResult> => {
    if (altar !== undefined) {
      const layout = game.ctx.cities.byId(altar);
      const site = layout && travelAltar(layout);
      if (!site || !canChangeFactionAtAltar(game.ctx, altar, site))
        return { ok: false, reason: '请站到祭坛上变更身份' };
    } else if (!state.observing && faction === (state.infectedAt ? 'ink' : 'villager')) {
      // A delayed server reply may have confirmed the first choice after the menu timed out.
      return { ok: true };
    }
    const patch: FactionPatch = { kind: 'chooseFaction', faction, ...(altar === undefined ? {} : { altar }) };
    const result = game.net ? await game.net.chooseFaction(patch) : game.ctx.apply(patch);
    if (result.ok) {
      if (!game.net) void game.save.flush();
      game.ctx.events.emit('toast', { text: faction === 'ink' ? '你已归入【玄墨】阵营' : '你已归入【明澜】阵营' });
    }
    return result;
  };
  let aiLobby: ReturnType<typeof import('./shell/ai-lobby').mountAiLobby> | undefined;
  const inviteAi = async () => {
    if (!net) {
      await game.save.flush();
      openAiPage('invite');
      return;
    }
    if (address && serverUrl(address) !== roomServerUrl()) {
      errorText.textContent = '请在当前服务器的游戏页面邀请 AI';
      return;
    }
    if (!aiLobby) {
      const { mountAiLobby } = await import('./shell/ai-lobby');
      // A second click while loading may already have opened it.
      if (!aiLobby) {
        const root = document.createElement('section');
        document.body.append(root);
        aiLobby = mountAiLobby(root, net.welcome.room ?? '', {
          host: { id: 'inviting-human', nickname: profile?.name ?? DEFAULT_NAME, room: net.welcome.room ?? '' },
          token,
          notify: text => game.ctx.events.emit('toast', { text, seconds: 5 }),
          onMode: mode => {
            const own = mode === 'player';
            input.clear(); input.suspended = !own; input.exitLock();
            document.querySelector<HTMLElement>('#app')!.inert = !own;
            menu.hide();
            game.loop.setPaused(false);
            game.loop.setSimulationOnly(!own);
            if (own) {
              canvas.focus();
              canvas.addEventListener('mousedown', activateOnlineControls, true);
            } else if (mode === 'ai') {
              document.querySelector<HTMLSelectElement>('.ai-game-switcher select')?.focus();
            }
          },
        });
      }
    }
    aiLobby.show();
  };
  const menu = new Menu(overlay, state, {
    planetMap: () => {
      const { planet, terrainHeightAt } = game.ctx.wilderness;
      // The local Docker test server serves built assets, where Vite's DEV is false.
      const localTest = location.port === '5190' && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
      return {
        planet: planet ?? (previewPlanet ??= new PlanetGeography(world.seed)),
        position: !planet ? null : game.arena?.inside ? state.player : game.player.position,
        elevation: terrainHeightAt,
        settlements: planet ? knownSettlements(planet, state, game.ctx.cities) : [],
        waypoints: planetWaypoints(game.ctx.wilderness).map(point => ({
          ...point,
          unlocked: waypointVisited(game.ctx.wilderness, state.explored, point),
        })),
        debugTravel: (import.meta.env.DEV || localTest) && !net && planet
          ? (point: SurfacePoint) => game.scenes.travelToPoint(point, '开发测试传送')
          : undefined,
      };
    },
    async play() {
      game.loop.setPaused(false);
      input.suspended = false;
      input.clear();
      game.save.beginExploring();
      canvas.removeEventListener('mousedown', activateOnlineControls, true);
      errorText.textContent = '';
      // audio may only start from a click; the play button is one
      game.audio.start();
      apply(settings);
      menu.hide();
      canvas.focus();
      if (!(await input.requestLock()))
        game.ctx.events.emit('toast', {
          text: '浏览器拒绝了鼠标捕获：按住鼠标拖动来转视角',
          seconds: 5,
          once: 'pointer-lock',
        });
    },
    openFaction,
    chooseFaction: applyFactionChoice,
    async newWorld(seed) {
      if (net) return;
      try {
        await local.replace(state.id, seed ?? crypto.getRandomValues(new Uint32Array(1))[0]!);
        location.reload();
      } catch (error) {
        errorText.textContent = `无法重建世界：${(error as Error).message}`;
      }
    },
    settings: () => settings,
    applySettings: apply,
    exportReport() {
      // a Markdown file the player can send back; nothing is uploaded anywhere
      const blob = new Blob([game.playtest.report()], { type: 'text/markdown' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `miralan-playtest-${state.id}-${new Date().toISOString().slice(0, 10)}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    },
    profile: () => profile,
    currentContinent: () =>
      game.ctx.wilderness.planet?.region(game.player.position.x, game.player.position.z)?.name,
    saveProfile(p) {
      const merged = { ...p, continents: normalizeContinents(p.continents ?? profile?.continents) };
      saveProfile(kv, merged);
      profile = loadProfile(kv);
      if (profile) {
        dress(profile.look);
        game.setInkModel(profile.inkModel);
        game.net?.updateProfile(profile);
      }
    },
    preview: (look) => preview.show(look),
    previewInk: (key) => preview.showInk(key),
    previewVillager: (key, look) => preview.showVillager(key, look),
    mountPreview: (stage, controls) => preview.mount(stage, controls),
    accents: () => ACCENT_COLORS,
    online() {
      const n = game.net;
      if (!n) return null;
      return {
        address: net?.welcome.room ? `房间 ${net.welcome.room}` : (address ?? ''),
        max: n.max,
        others: n.players.map((p) => p.name),
        down: n.down,
        friends: n.friends,
      };
    },
    trackFriend: (id) => game.net?.trackFriend(id),
    visitFriend: (id) => game.net?.visitFriend(id) ?? false,
    lastServer() {
      const last = kv.getItem('inkbloom:server');
      return last && last !== location.hostname ? last : roomServerUrl();
    },
    watchRooms(password, update, failed) {
      const url = roomServerUrl();
      return watchRooms(
        url,
        password ?? kv.getItem(passwordKey(url)) ?? '',
        (rooms) => {
          if (password !== null) kv.setItem(passwordKey(url), password);
          update(rooms);
        },
        failed,
      );
    },
    enterRoom(request, password) {
      void game.save.flush().then(() => {
        const url = new URL(location.href);
        url.searchParams.delete('server');
        url.searchParams.delete('ai');
        const key = `inkbloom:room-pw:${request.action === 'join' ? request.code : 'create'}`;
        if (password) sessionStorage.setItem(key, password);
        else sessionStorage.removeItem(key);
        if (request.action === 'join') url.searchParams.set('room', request.code);
        else url.searchParams.delete('room');
        history.replaceState({ createRoom: request.action === 'create' }, '', url);
        location.reload();
      });
    },
    joinServer(addr) {
      // chosen in this game's own menu: no need to ask again
      kv.setItem('inkbloom:server', addr);
      void game.save.flush().then(() => openServer(addr));
    },
    leaveServer() {
      game.net?.leave();
      openServer(null);
    },
    inviteAi,
    async watchAi() {
      if (aiLobby?.watch()) return;
      await game.save.flush();
      openAiPage('watch');
    },
    arena() {
      const a = game.arena;
      if (!a) return null;
      const s = a.state;
      const members = s?.members ?? [];
      return {
        inside: a.inside,
        phase: s?.phase ?? 'waiting',
        mode: s?.mode ?? 'ffa',
        left: a.secondsLeft(),
        names: members.map((m) => a.nameOf(m.id)),
        votes: {
          ffa: members.filter((m) => m.vote === 'ffa').length,
          teams: members.filter((m) => m.vote === 'teams').length,
        },
        mine: members.find((m) => m.id === a.me)?.vote ?? null,
      };
    },
    arenaJoin: () => game.arena?.join(),
    arenaLeave: () => game.arena?.leave(),
    arenaVote: (mode) => game.arena?.vote(mode),
    travelDestinations: (atGate?: boolean) => game.scenes.travelDestinations(undefined, atGate),
    travelTo: (id) => game.scenes.travelTo(id),
  });
  game.ctx.events.on('faction:altar', ({ city }) => {
    if (!aiName && !menu.visible) openFaction(city);
  });
  game.ctx.events.on('travel:picker', ({ atGate }) => {
    if (!aiName && !menu.visible) {
      input.clear();
      input.exitLock();
      menu.openTravel(!!atGate);
    }
  });
  if (!aiName) game.hud.traveller = {
    active: () => !menu.visible,
    choose: () => openFaction(),
  };
  const previewKey = CHARACTER_KEYS.find((key) => key === params.get('preview'));
  if (aiRun) {
    menu.hide();
    canvas.parentElement!.classList.add('ai-spectating');
  } else if (previewKey) menu.editCharacter(previewKey);
  else if (net) {
    menu.hide();
    canvas.addEventListener('mousedown', activateOnlineControls, true);
  } else menu.show('main');
  input.onLockChange = (locked) => {
    if (!locked) void game.save.flush();
  };
  input.onPause = () => {
    if (aiName) return;
    if (!overlay.hidden) return;
    if (!net) game.loop.setPaused(true);
    input.clear();
    input.exitLock();
    menu.show('pause');
    void game.save.flush();
  };
  window.addEventListener('pagehide', () => void game.save.flush());
  loading.report('frame', 3, 3);
  if (!loading.ready) throw new Error('启动内容尚未准备完成，请重新加载');
  await startupScreen.finish();
  // Caching the whole release would compete with the first screen for the same connection.
  prepareOffline(persistent);
  canvas.inert = false;
  if (!aiEmbedded && net && !previewKey && !menu.visible) canvas.focus();
  game.loop.start();
  if (net) {
    const { mountAiConversation } = await import('./shell/ai-conversation');
    mountAiConversation(game, canvas, aiEmbedded);
  }
  if (inviteOnStart) {
    await inviteAi();
    const url = new URL(location.href);
    url.searchParams.delete('inviteAi');
    history.replaceState(history.state, '', url);
  }
  if (aiName && net) {
    const { playerControls, watchAiPlayer } = await import('./shell/ai-player');
    if (aiRun) {
      if (game.ctx.state.observing) {
        const result = await applyFactionChoice('villager');
        if (!result.ok) throw Error(result.reason ?? 'AI 无法加入明澜');
      }
      let gathered = true;
      const leader = aiEmbedded ? params.get('partyLeader') : null;
      if (leader && game.ctx.net) {
        reportAiStatus('正在与伙伴集合');
        gathered = await gatherAiParty(game.ctx.net, leader);
      }
      reportAiStatus(gathered ? '正在游玩' : '正在游玩 · 暂未能与伙伴集合');
      watchAiPlayer(game, canvas, overlay, aiRun, aiToken, net.disconnected.signal, scheduleAiReconnect, () => {
        game.net?.leave();
        if (aiEmbedded) { reportAiStatus('stopped'); return; }
        openAiPage();
      }, reportAiStatus);
    } else window.inkPlayer = playerControls(game, canvas, overlay);
  }
}

boot().catch(showFatal);
