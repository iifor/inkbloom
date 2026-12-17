import { INK_ART, isSpirit, inkTiming } from '@/content/ink-pattern';
import { ROLE_ATTACKS, heroProfession, humanAttack, roleControlEntries, roleControls } from '@/content/role-combat';
import {
  HERO_CLASSES, NPC_MODEL_ROSTER, PLAYER_MODEL_ROSTER, combatKeyForClass, heroClass, heroCombatKey,
  humanGarmentSlots, humanPlayerModel, pairedInk,
} from '@/content/player-model-roster';
import { ROOM_CODE, type RoomRequest } from '@/world/net/protocol';
// The overlay menus: main menu at start, pause menu on Escape, and the
// character, settings and controls screens.
import './character-picker.css';
import './multiplayer-menu.css';
import { controlsGuide } from './controls-guide';
import { infectionCount, inkLevel } from '@/world/infection';
import {
  BOOTS_COLORS,
  CHARACTERS,
  COAT_COLORS,
  HAIR_COLORS,
  HAIR_NAMES,
  PANTS_COLORS,
  type Look,
  SKIN_NAMES,
  SKIN_TONES,
  characterDef,
  playerPack,
  defaultLook,
} from '@/content/characters';
import { PALETTE, color } from '@/content/palette';
import { DEFAULT_NAME, NAME_MAX, type Profile } from '@/world/profile';
import { levelOf } from '@/world/progression';
import {
  DEFAULT_SETTINGS,
  SETTING_LIMITS,
  TIME_SCALES,
  validTimeScale,
  type Settings,
} from '@/world/settings';
import { yearDuration } from '@/world/climate/calendar';
import type { WorldState } from '@/world/state';
import type { Faction, PatchResult } from '@/world/patch';
import type { FriendStatus } from '@/game/types';
import { mountRooms, type WatchRooms } from './rooms-panel';
import { mountFriends } from './friends-panel';
import { mountPlanetMap, planetMapPage } from './planet-map';
import type { PlanetSettlement } from './planet-settlements';
import type { PlanetGeography } from '@/world/planet/geography';
import type { SurfacePoint } from '@/world/planet/surface';
import { RESIDENT_MODELS, residentInfo, residentModelForCharacter, type ResidentModel } from '@/systems/figures/resident-models';
import type { TravelDestination } from '@/systems/scenes/scene-manager';
import { mountTravelPicker, travelPickerPage } from './travel-picker';
import { STARTING_INK_MODEL, INK_AVATARS, WILD_MODELS, type WildModelKey } from '@/content/wild-models';
import {
  normalizeContinents,
} from '@/content/continent-unlocks';

// NPC identity is independent of whether a model can be equipped by a player.
const npcModels = [
  ...RESIDENT_MODELS.map((key) => ({
    kind: 'resident' as const, key, faction: NPC_MODEL_ROSTER.ink.some(m => m.key === key) ? '玄墨' : '明澜', name: residentInfo(key).name,
  })),
  ...CHARACTERS.filter((model) => !residentModelForCharacter(model.key)).map(({ key, name }) => ({
    kind: 'character' as const, key, faction: '明澜', name,
  })),
  ...WILD_MODELS.map(({ key, name }) => ({ kind: 'ink' as const, key, faction: '玄墨', name })),
];
type NpcModel = (typeof npcModels)[number];

export type Screen =
  'main' | 'pause' | 'character' | 'faction' | 'travel' | 'join' | 'settings' | 'planet' | 'controls' | 'arena' | 'friends';

/** The arena as the menu shows it. */
export interface ArenaInfo {
  readonly inside: boolean;
  readonly phase: 'waiting' | 'countdown' | 'fighting' | 'results';
  readonly mode: 'ffa' | 'teams';
  /** Seconds left in this phase. */
  readonly left: number;
  readonly names: readonly string[];
  readonly votes: { readonly ffa: number; readonly teams: number };
  /** This player's vote, when inside. */
  readonly mine: 'ffa' | 'teams' | null;
}

/** The server world this game is in, for the menu. */
export interface Online {
  readonly friends: readonly FriendStatus[];
  readonly address: string;
  readonly max: number;
  /** Everyone else's names. */
  readonly others: readonly string[];
  /** Why the connection went down, if it has. */
  readonly down: string | null;
}

export interface MenuActions {
  planetMap(): {
    planet: PlanetGeography;
    position: SurfacePoint | null;
    elevation: (x: number, z: number) => number;
    debugTravel?: (point: SurfacePoint) => boolean;
    settlements?: readonly PlanetSettlement[];
    waypoints?: readonly { x: number; z: number; name: string; unlocked: boolean }[];
  };
  play(): void;
  openFaction(): void;
  chooseFaction(faction: Faction, altar?: string): Promise<PatchResult>;
  newWorld(seed?: number): void;
  settings(): Settings;
  applySettings(s: Settings): void;
  /** Download the playtest report for this world. */
  exportReport(): void;
  /** The player's character, or null before the first one is chosen. */
  profile(): Profile | null;
  /** Name of the continent the player is currently standing on, if any. */
  currentContinent?(): string | undefined;
  saveProfile(p: Profile): void;
  /** Stand `look` in the world beside the menu, or take it away with null. */
  preview(look: Look | null): void;
  previewInk?(key?: WildModelKey): void;
  previewVillager?(key: ResidentModel, look?: Look): void;
  mountPreview?(stage: HTMLElement, controls: HTMLElement): void;
  /** Accent colours available to every character from the start. */
  accents(): readonly number[];
  /** The server world this game is in, or null when playing alone. */
  online(): Online | null;
  trackFriend(id: number): void;
  visitFriend(id: number): boolean;
  /** The address used last time, to fill in the join screen. */
  lastServer(): string;
  watchRooms: WatchRooms;
  enterRoom(room: RoomRequest, password: string): void;
  joinServer(address: string): void;
  leaveServer(): void;
  inviteAi(): void;
  watchAi(): void;
  /** All discovered teleport destinations for the player's faction. */
  travelDestinations?(atGate?: boolean): readonly TravelDestination[];
  /** Teleport directly to a discovered altar, ink pool, or ink mark. */
  travelTo?(id: string): boolean;
  /** The arena, or null when playing alone (there is one only on a server). */
  arena(): ArenaInfo | null;
  arenaJoin(): void;
  arenaLeave(): void;
  arenaVote(mode: 'ffa' | 'teams'): void;
}

const PHASES = { waiting: '等人', countdown: '马上开始', fighting: '对战中', results: '一局刚结束' } as const;
const MODES = { ffa: '混战', teams: '组队' } as const;

export class Menu {
  private screen: Screen = 'main';
  private back: Screen = 'main';
  /** The character being edited on the character screen. */
  private draft: Profile = { name: DEFAULT_NAME, look: defaultLook('yanzhou') };
  /** The accent was picked by hand, so switching character keeps it. */
  /** Choosing the first character, on the way into the game. */
  private firstRun = false;
  private stopPanel: (() => void) | null = null;
  private npcPreview: NpcModel | null = null;
  private pickerSheet: 'profession' | 'look' | 'motion' = 'profession';
  private readonly draftsByCharacter = new Map<Look['character'],Look>();
  private inkPicker = false;
  private npcFaction = '';
  private factionAltar: string | undefined;
  private factionPending = false;
  private factionError = '';
  private travelAtGate = false;
  private cancelHold?: () => void;

  constructor(
    private readonly root: HTMLElement,
    private readonly world: WorldState,
    private readonly actions: MenuActions,
  ) {}

  show(screen: Screen): void {
    this.stopPanel?.();
    this.stopPanel = null;
    if (screen === 'main' || screen === 'pause') this.back = screen;
    this.screen = screen;
    this.root.hidden = false;
    this.root.classList.toggle('side', screen === 'character');
    this.root.dataset.screen = screen;
    if (screen === 'character') this.previewPlayer();
    else this.actions.preview(null);
    void this.render();
  }

  hide(): void {
    this.cancelHold?.();
    this.stopPanel?.();
    this.stopPanel = null;
    this.root.hidden = true;
    this.root.classList.remove('side');
    this.actions.preview(null);
  }

  openTravel(atGate = false): void {
    this.travelAtGate = atGate;
    this.show('travel');
  }

  selectFaction(altar?: string): void {
    this.cancelHold?.();
    this.factionAltar = altar;
    this.factionError = '';
    this.show('faction');
    const cancel = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.repeat || this.factionPending) return;
      e.preventDefault();
      this.act('faction-cancel');
    };
    window.addEventListener('keydown', cancel);
    this.stopPanel = () => window.removeEventListener('keydown', cancel);
    this.root.querySelector<HTMLHeadingElement>('#faction-title')?.focus();
  }

  private async confirmFaction(faction: Faction): Promise<void> {
    if (this.factionPending) return;
    this.cancelHold?.();
    this.factionPending = true;
    this.factionError = '';
    void this.render();
    const result = await this.actions.chooseFaction(faction, this.factionAltar);
    this.factionPending = false;
    if (result.ok) {
      // J keeps the traveller's chosen appearance and returns straight to the world.
      if (!this.factionAltar) {
        this.actions.play();
        return;
      }
      // After the baptism ritual succeeds, invite the player to pick their matching appearance
      // (outfit for 明澜, or ink beast form for 玄墨).
      this.firstRun = true;
      this.editCharacter(undefined, faction === 'ink');
    } else {
      this.factionError = result.reason;
      void this.render();
      this.root.querySelector<HTMLButtonElement>(`[data-hold-faction="${faction}"]:enabled`)?.focus();
    }
  }

  /** Open the character screen on the current character (or a default one). */
  editCharacter(previewKey?: Look['character'], startOnInk?: boolean): void {
    this.npcPreview = null;
    this.inkPicker =
      startOnInk !== undefined ? startOnInk : !previewKey && !this.firstRun && !!this.world.infectedAt;
    const p = this.actions.profile();
    this.draftsByCharacter.clear();
    this.pickerSheet = 'profession';
    if (p) this.draftsByCharacter.set(p.look.character, p.look);
    const candidate = previewKey ? this.draftsByCharacter.get(previewKey) ?? defaultLook(previewKey) : p?.look;
    const look = candidate && humanPlayerModel(candidate.character) ? candidate : defaultLook('yanzhou');
    this.draft = {
      name: p?.name ?? DEFAULT_NAME,
      look: { ...look },
      inkModel: pairedInk(look.character),
      continents: normalizeContinents(p?.continents),
    };
    this.show('character');
    this.root.querySelector('.chars .on')?.scrollIntoView({ block: 'nearest' });
  }

  get visible(): boolean {
    return !this.root.hidden;
  }

  private async render(): Promise<void> {
    const characterScroll = this.root.querySelector('.chars')?.scrollTop ?? 0;
    const toolsScroll = this.root.querySelector('.picker-tools')?.scrollTop ?? 0;
    const w = this.world;
    const profile = this.actions.profile();
    const arena = this.actions.arena();
    const ink = !arena?.inside && w.infectedAt;
    const role = ink
      ? `墨怪（${INK_AVATARS.find(m => m.key === (profile?.inkModel ?? STARTING_INK_MODEL))!.name}）`
      : profile && (humanPlayerModel(profile.look.character)?.name ?? characterDef(profile.look.character).name);
    const who = role ? `角色：${profile ? esc(profile.name) + ' · ' : ''}${role}` : '';
    const online = this.actions.online();
    const summary = `${online ? '' : `${w.name} · `}Lv ${ink ? inkLevel(ink.kills) : levelOf(w.growth.xp)}`;
    // in a server world: where, who else is here, and a way out
    const net = online
      ? `<p class="online">${
          online.down
            ? esc(online.down)
            : `联机 ${esc(online.address)} · 在线 ${online.others.length + 1} / ${online.max}${
                online.others.length ? `：${online.others.map(esc).join('、')}` : ''
              }`
        }</p>`
      : '';
    const arenaButton = arena
      ? `<button data-a="arena">竞技场副本${arena.inside ? '（在场上）' : arena.names.length ? `（${arena.names.length} 人）` : ''}</button>`
      : '<button disabled>竞技场副本<small>联机时可用</small></button>';
    let body = '';
    let atlas: ReturnType<MenuActions['planetMap']> | undefined;
    const mapButton = '<button data-a="planet">星球地图</button>';
    switch (this.screen) {
      case 'main':
        body = `<h1 class="miralan-brand">弥澜</h1><span class="menu-wordmark">MIRALAN</span>
          <p class="menu-tagline">一颗活着的星球，墨脉相连，万物生色。</p>
          <button class="primary" data-a="play">${online ? '继续游戏' : profile ? `开始：${esc(summary)}` : '开始：先选一个角色'}</button>
          ${profile ? `<button data-a="character">${who}</button>` : ''}
          ${net}
          <nav class="menu-grid" aria-label="更多玩法">
            ${online ? '<button data-a="friends">在线伙伴</button>' : '<button data-a="join">联机</button>'}
            ${mapButton}
            <button data-a="invite-ai">邀请 AI 玩家</button>
            <button data-a="watch-ai">观战 AI</button>
            ${arenaButton}
          </nav>
          <div class="menu-links">
            <button data-a="settings">设置</button>
            <button data-a="controls">操作说明</button>
            ${online ? '<button data-a="leave">离开联机</button>' : '<button class="danger" data-a="new">清除并新建世界</button>'}
            ${!online && w.circumference === undefined ? '<button class="danger" data-a="new-planet">按原种子重建为星球</button>' : ''}
          </div>`;
        break;
      case 'pause':
        body = `<h2>暂停</h2><p>${esc(summary)}</p>${net}
          <button class="primary" data-a="play">继续游戏</button>
          <nav class="menu-grid" aria-label="暂停菜单">
            ${w.observing ? '<button data-a="faction">选择身份 · J</button>' : ''}
            ${!arena?.inside && !w.observing ? '<button data-a="travel">弥澜传送阵</button>' : ''}
            ${mapButton}
            <button data-a="character" title="${who}">${profile ? '角色与外观' : '选择角色'}</button>
            ${arena?.inside ? '<button data-a="arena-leave">退出副本</button>' : ''}
            ${arenaButton}
            ${online ? '<button data-a="friends">在线伙伴</button>' : ''}
            <button data-a="invite-ai">邀请 AI 玩家</button>
            <button data-a="watch-ai">观战 AI</button>
            <button data-a="settings">设置</button>
          </nav>
          <div class="menu-links">
            <button data-a="controls">操作说明</button>
            <button data-a="report">导出试玩报告</button>
            ${online ? '<button class="danger" data-a="leave">离开联机</button>' : ''}
            <button data-a="main">回到主菜单</button>
          </div>`;
        break;
      case 'faction': {
        const current = w.observing ? null : w.infectedAt ? 'ink' : 'villager';
        const village = this.factionAltar ? w.cities.get(this.factionAltar) : undefined;
        const target = this.factionAltar ? (village?.peaceful || village?.completed ? 'villager' : 'ink') : null;
        const disable = (faction: Faction) => this.factionPending || (this.factionAltar && current === faction)
          ? 'disabled' : '';
        const villagerLabel = target ? '长按 · 接受祭坛洗礼（明澜）' : '人类 · 明澜';
        const inkLabel = target ? '长按 · 步入墨池洗礼（玄墨）' : '墨怪 · 玄墨';
        body = `<h2 id="faction-title" tabindex="-1">${target === 'ink' ? '墨池洗礼 · 玄墨' : target === 'villager' ? '祭坛洗礼 · 明澜' : '选择身份'}</h2>
          <p>${target === 'ink' ? '这里的墨脉汇入墨池。长按接受洗礼，加入玄墨后可挑选形态。' : target === 'villager' ? '这里住着明澜人。长按接受祭坛洗礼，加入明澜后可挑选装束。' : '你可以继续以旅人的身份自由探索。'}</p>
          ${this.factionAltar && w.infectedAt && ((w.infectedAt.kills ?? 0) > 0 || infectionCount(w.infectedAt) > 0)
            ? '<p>转投明澜会清除当前玄墨的进化与同化进度。</p>' : ''}
          ${target !== 'ink' ? `<button class="faction-ritual villager" data-hold-faction="villager" data-base-label="${villagerLabel}" ${disable('villager')}><span class="ritual-fill"></span><span class="ritual-label">${villagerLabel}</span>${target ? '' : '<small>守着家和灶火，把祭坛修好</small>'}</button>` : ''}
          ${target !== 'villager' ? `<button class="faction-ritual ink" data-hold-faction="ink" data-base-label="${inkLabel}" ${disable('ink')}><span class="ritual-fill"></span><span class="ritual-label">${inkLabel}</span>${target ? '' : '<small>循着墨脉，让断开的地方重新相连</small>'}</button>` : ''}
          <p class="ritual-hint">长按确认，松开取消。${target ? '' : '此后可在祭坛或墨泉改变身份。'}</p>
          <button data-a="faction-cancel" ${this.factionPending ? 'disabled' : ''}>${this.factionAltar ? '返回游戏' : '继续探索'} · Esc</button>
          ${this.factionPending ? '<p class="inkling-busy" role="status">流光已成，正在凝聚身份…</p>' : ''}
          ${this.factionError ? `<p role="alert">${esc(this.factionError)}</p>` : ''}`;
        break;
      }
      case 'travel':
        body = travelPickerPage(!!ink);
        break;
      case 'planet': {
        atlas = this.actions.planetMap();
        body = planetMapPage(atlas.position === null);
        break;
      }
      case 'join':
        body = `<header class="join-header">
          <svg class="join-emblem" viewBox="0 0 64 64" aria-hidden="true"><path d="M10 30 54 12 39 53 28 37 10 30Z M28 37 54 12 M28 37 26 49 34 44"/><path class="join-trail" d="M9 45c-9 9 8 15 12 7"/></svg>
          <div><h2>联机</h2><p>与朋友一起探索弥澜。</p></div>
          </header>
          <section class="join-lobby" aria-labelledby="join-lobby-title">
            <div class="join-section-heading"><h3 id="join-lobby-title">寻找同行的旅人</h3><span>房间列表 · 实时更新</span></div>
            <div data-rooms aria-label="房间列表"></div>
          </section>
          <div class="join-options">
            <form class="join-card join-create" data-join-action="room-create">
              <h3>创建新房间</h3><p>留一处风景，等朋友来。</p>
              <label><span>房间密码 <small>选填</small></span><input type="password" data-room-password maxlength="128" autocomplete="new-password" placeholder="留空，朋友即可直接加入"></label>
              <button class="primary" type="submit">创建房间 <span aria-hidden="true">＋</span></button>
            </form>
            <form class="join-card" data-join-action="room-join">
              <h3>加入朋友</h3><p>已经有房间号？从这里出发。</p>
              <label><span>房间号</span><input type="text" data-room maxlength="6" autocomplete="off" spellcheck="false" placeholder="输入 6 位房间号"></label>
              <button type="submit">加入房间 <span aria-hidden="true">→</span></button>
            </form>
          </div>
          <p class="join-note">临时房间 · 所有人离开 5 分钟后，房间及进度会清除。</p>
          <details class="join-server"><summary>直连已有世界服务器</summary>
            <form data-join-action="join-go"><label><span>服务器地址</span><input type="text" data-server autocomplete="off" spellcheck="false" value="${esc(this.actions.lastServer())}" placeholder="ws://服务器地址/multiplayer"></label>
            <button type="submit">连接世界</button></form>
          </details>
          <footer class="join-footer"><button data-a="back"><span aria-hidden="true">←</span> 返回</button><span>沿途的风景，一起慢慢看。</span></footer>`;
        break;
      case 'friends':
        body = `<h2>在线伙伴</h2><p class="hint">定位后，画面会持续显示方向和距离。传送会在伙伴附近寻找安全地面，竞技场内不可用。</p><div data-friends></div><button data-a="play">回到游戏</button><button data-a="back">返回</button>`;
        break;
      case 'arena': {
        if (!arena) {
          body = `<h2>竞技场副本</h2><p>联机时可用。</p><button data-a="back">返回</button>`;
          break;
        }
        const time =
          arena.phase === 'waiting'
            ? ''
            : ` · ${Math.floor(arena.left / 60)}:${String(Math.floor(arena.left % 60)).padStart(2, '0')}`;
        const who = arena.names.length ? `：${arena.names.map(esc).join('、')}` : '';
        const vote = (m: 'ffa' | 'teams'): string =>
          `<button data-a="vote-${m}"${arena.mine === m ? ' class="on"' : ''}>投${MODES[m]}（${arena.votes[m]}）</button>`;
        body = `<h2>竞技场副本</h2>
          <p>${PHASES[arena.phase]} · ${MODES[arena.mode]}${time} · ${arena.names.length} 人在场${who}</p>
          <p class="hint">独立的副本，玩家之间对打；村庄广场边的牌楼也能进，退出后回到进来时的位置。5 把武器都能用，倒下不掉墨，不影响世界进度。混战先到 10 杀、组队先到 20 杀，每局 5 分钟。</p>
          ${
            arena.inside
              ? `<p class="hint">下一局打什么：按投票多的来</p><div class="votes">${vote('ffa')}${vote('teams')}</div>
                 <button class="primary" data-a="play">回到场上</button>
                 <button data-a="arena-leave">退出副本</button>`
              : '<button class="primary" data-a="arena-join">进入副本</button>'
          }
          <button data-a="back">返回</button>`;
        break;
      }
      case 'settings': {
        const s = this.actions.settings();
        const [smin, smax] = SETTING_LIMITS.sensitivity;
        const [fmin, fmax] = SETTING_LIMITS.fov;
        const online = !!this.actions.online();
        body = `<h2>设置</h2>
          <label>鼠标灵敏度 <input type="range" data-s="sensitivity" min="${smin}" max="${smax}" step="0.1" value="${s.sensitivity}"><span>${s.sensitivity.toFixed(1)}</span></label>
          <label>视野 <input type="range" data-s="fov" min="${fmin}" max="${fmax}" step="1" value="${s.fov}"><span>${s.fov}°</span></label>
          <label>总音量 <input type="range" data-s="volume" min="0" max="1" step="0.05" value="${s.volume}"><span>${pct(s.volume)}</span></label>
          <label>音乐 <input type="range" data-s="music" min="0" max="1" step="0.05" value="${s.music}"><span>${pct(s.music)}</span></label>
          <label>音效 <input type="range" data-s="sfx" min="0" max="1" step="0.05" value="${s.sfx}"><span>${pct(s.sfx)}</span></label>
          <label>画质 <select data-s="quality"><option value="high"${s.quality === 'high' ? ' selected' : ''}>清晰</option><option value="low"${s.quality === 'low' ? ' selected' : ''}>流畅</option></select></label>
          <label>时间流速 <select data-s="timeScale"${online ? ' disabled' : ''}>${TIME_SCALES.map((rate) => `<option value="${rate}"${rate === (online ? 1 : s.timeScale) ? ' selected' : ''}>${rate}×${rate === 1 ? '（正常）' : ''} · ${yearDuration(rate)}</option>`).join('')}</select></label>
          <p class="hint">${online ? '联机时跟随服务器时间。' : '加快昼夜、天气和四季；移动、战斗与资源刷新保持原速。'}</p>
          <div class="menu-grid"><button data-a="reset">恢复默认</button><button data-a="back">返回</button></div>`;
        break;
      }
      case 'character': {
        const npc = this.npcPreview;
        const inkMode = this.inkPicker && !npc;
        const d = this.draft;
        const accents = this.actions.accents().includes(d.look.accent)
          ? this.actions.accents()
          : [...this.actions.accents(), d.look.accent];
        let chars: string;
        let packOptions = '';
        if (npc) {
          chars = this.filteredNpcs().map((model) => {
            const selected = model === npc;
            return `<button class="char${selected ? ' on' : ''}" aria-pressed="${selected}" data-npc="${model.kind}:${model.key}"><b>${esc(model.name)}</b></button>`;
          }).join('');
          packOptions = [['', '全部 NPC'], ['明澜', '明澜 NPC'], ['玄墨', '玄墨 NPC']]
            .map(
              ([key, label]) =>
                `<option value="${key}" ${key === this.npcFaction ? 'selected' : ''}>${label}</option>`,
            )
            .join('');
        } else {
          chars = PLAYER_MODEL_ROSTER.human.map(({ look, name, ink }) => {
            const selected = d.look.character === look;
            const outfit = selected ? d.look : this.draftsByCharacter.get(look) ?? defaultLook(look);
            const beast = INK_AVATARS.find(m => m.key === ink)!.name;
            const attr = inkMode ? `data-ink-model="${ink}"` : `data-char="${look}"`;
            const file = look === 'yanzhou' ? 'Yanzhou' : 'Zhutang';
            return `<button class="char hero${selected ? ' on' : ''}" aria-pressed="${selected}" ${attr}>
              <img alt="" src="${import.meta.env.BASE_URL}models/inkbloom/${file}${inkMode ? '-Ink' : ''}.webp">
              <span><b>${inkMode ? beast : name}</b><small>${inkMode ? name : heroProfession(heroCombatKey(outfit))?.name ?? ''}</small></span>
              ${selected ? '<i>✓</i>' : ''}</button>`;
          }).join('');
        }
        const current = characterDef(d.look.character);
        const garments = humanGarmentSlots(d.look.character);
        const currentInk = INK_AVATARS.find((m) => m.key === (d.inkModel ?? STARTING_INK_MODEL))!;
        const row = (label: string, swatches: string): string =>
          `<div class="swatches"><span>${label}</span>${swatches}</div>`;
        const resetSwatch = (attr: 'coat' | 'pants' | 'boots', active: boolean): string =>
          `<button type="button" class="swatch swatch-reset${active ? ' on' : ''}" data-${attr}="" aria-label="原色" title="恢复模型原色" aria-pressed="${active}">原</button>`;
        const garmentRow = (
          label: string,
          attr: 'coat' | 'pants' | 'boots',
          keys:
            | readonly (typeof COAT_COLORS)[number][]
            | readonly (typeof PANTS_COLORS)[number][]
            | readonly (typeof BOOTS_COLORS)[number][],
          selected: number | undefined,
        ): string =>
          garments.includes(attr) ? row(
            label,
            resetSwatch(attr, selected === undefined) +
              keys
                .map((k) => {
                  const idx = color(k);
                  return swatch(attr, idx, idx, PALETTE[idx]!.name, selected === idx);
                })
                .join(''),
          ) : '';
        const attack = inkMode ? ROLE_ATTACKS[currentInk.key] : humanAttack(d.look);
        const combatKey = heroCombatKey(d.look);
        const profession = inkMode || npc ? undefined : heroProfession(combatKey);
        const stats = attack ? `<dl><div><dt>生命</dt><dd>${attack.hp}</dd></div>
          <div><dt>普攻伤害</dt><dd>${attack.damage}</dd></div><div><dt>距离</dt><dd>${attack.range} 米</dd></div></dl>` : '';
        const professions = profession ? `<section class="profession">
          <div class="professions" role="group" aria-label="选择职业">${HERO_CLASSES.map(id => {
            const job = heroProfession(combatKeyForClass(id))!;
            return `<button data-profession="${id}" aria-pressed="${heroClass(d.look) === id}">
              <b>${job.name}</b><small>${job.weapon}</small></button>`;
          }).join('')}</div>
          <div class="profession-intro"><b>${profession.name}</b>${profession.specialty}</div>
          <dl class="profession-moves">${roleControlEntries(combatKey).map(([keys, name, detail]) =>
            `<dt><b>${name}</b><span>${keys}</span></dt><dd>${detail ?? ''}</dd>`,
          ).join('')}</dl>
          <div class="skill">${stats}</div>
        </section>` : '';
        const art = isSpirit(currentInk.key) && INK_ART[currentInk.key];
        const colors = inkMode
          ? `<section class="beast-info"><h3>${currentInk.name}</h3><p>${current.name}的墨兽形态</p>
              <div class="skill"><b>${attack?.name}</b><span>${attack?.kind === 'melee' ? '近战' : '远程'}</span>
              ${stats}${roleControls(currentInk.key).map(row => row.join(' · ')).join('<br>')}</div>
              ${art ? `<div class="pattern-note"><b>G　${art.name}</b>
                <p>${art.lore}</p>${art.place}${art.cast}<p>${inkTiming}</p></div>` : ''}</section>`
          : `<section class="picker-colors">
              <div class="picker-colors-head"><b>外观配色</b><button data-random-look>随机搭配</button></div>
              ${
                playerPack(d.look.character) === 'classic'
                  ? `${row('肤色', SKIN_TONES.map((k, i) => swatch('skin', i, color(k), SKIN_NAMES[i]!, d.look.skin === i)).join(''))}
              ${row('发色', HAIR_COLORS.map((k, i) => swatch('hair', i, color(k), HAIR_NAMES[i]!, d.look.hair === i)).join(''))}`
                  : ''
              }
              ${garmentRow(d.look.character === 'rpg/Ranger' ? '披风' : '上衣', 'coat', COAT_COLORS, d.look.coat)}
              ${garmentRow('裤装', 'pants', PANTS_COLORS, d.look.pants)}
              ${garmentRow('鞋靴', 'boots', BOOTS_COLORS, d.look.boots)}
              ${row('强调色', accents.map((c) => swatch('accent', c, c, PALETTE[c]!.name, d.look.accent === c)).join(''))}
            </section>`;
        const title = npc?.name ?? (inkMode ? currentInk.name : current.name);
        const role = npc ? npc.faction : inkMode ? (current.key === 'yanzhou' ? '枝角墨兽' : '三尾墨兽') : profession?.name ?? '';
        const actions = this.pickerSheet === 'motion' || !!npc;
        const showProfession = this.pickerSheet === 'profession' && !!profession;
        body = `<section class="picker${inkMode ? ' ink-theme' : ''}${npc ? ' catalogue' : ''}" role="dialog" aria-labelledby="picker-title">
          <header><h2 id="picker-title"><i></i>${npc ? 'NPC 图鉴' : '选择角色'}</h2>
            <nav aria-label="形态" class="picker-tabs">
              <button aria-pressed="${!npc && !inkMode}" data-a="player-preview">人形</button>
              <button aria-pressed="${inkMode}" data-a="ink-preview">墨兽</button>
            </nav>
            <button class="index-link" data-a="${npc ? 'player-preview' : 'npc-preview'}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 6Q7 3 2 5V19Q7 17 12 20Q17 17 22 19V5Q17 3 12 6V20M5 9L9 10M15 10L19 9"/></svg>${npc ? '返回选角' : 'NPC 图鉴'}</button>
          </header>
          <aside class="picker-list">
            <div class="hero-title"><h3>${esc(title)}</h3><em>${role}</em></div>
            ${npc ? `<select data-npc-faction aria-label="筛选">${packOptions}</select>` :
              `<p class="kin">${inkMode ? '人形' : '墨兽'}<span>${inkMode ? current.name : currentInk.name}</span></p>`}
            <div class="chars">${chars}</div>
            ${npc ? '' : `<label class="picker-name">旅人名号<input type="text" data-name maxlength="${NAME_MAX}" value="${esc(d.name)}" placeholder="输入名号"></label>`}
          </aside>
          <figure><div class="sun-disc"></div><div class="ripples"></div><div class="picker-stage"></div>
            <figcaption>${npc ? '仅供预览' : '拖动旋转　·　滚轮缩放'}</figcaption>
          </figure>
          <aside class="inspector">
            ${npc ? '<h3>动作预览</h3>' : `<div class="sheets">
              ${profession ? `<button data-sheet="profession" aria-pressed="${showProfession}">职业</button>` : ''}
              <button data-sheet="look" aria-pressed="${!actions && !showProfession}">${inkMode ? '图鉴' : '配色'}</button>
              <button data-sheet="motion" aria-pressed="${actions}">动作</button>
            </div>`}
            <div class="picker-tools">
              <div data-motion-host ${actions ? '' : 'hidden'}></div>
              <div data-profession-host ${showProfession ? '' : 'hidden'}>${professions}</div>
              <div data-colors ${actions || showProfession ? 'hidden' : ''}>${npc ? '' : colors}</div>
            </div>
          </aside>
          <footer><button class="leave" data-a="${npc ? 'player-preview' : 'back'}">←　${npc ? '返回选角' : '返回'}</button>
            ${npc ? '' : `<button class="primary" data-a="char-ok">${this.firstRun ? '确认并开始' : '确认选择'}<i></i></button>`}
          </footer></section>`;
        break;
      }
      case 'controls': {
        const key = profile && humanPlayerModel(profile.look.character) ? heroCombatKey(profile.look) : undefined;
        body = controlsGuide(ink ? profile?.inkModel ?? STARTING_INK_MODEL : null, arena?.inside ? undefined : key, !!online, w.observing);
        break;
      }
    }
    this.root.querySelector('.menu-body')!.innerHTML = body;
    if (this.screen === 'character') {
      this.actions.mountPreview?.(
        this.root.querySelector('.picker-stage')!,
        this.root.querySelector('[data-motion-host]')!,
      );
      this.root.querySelector('.picker-tools')!.scrollTop = toolsScroll;
    }
    const characterList = this.root.querySelector('.chars');
    if (characterList) characterList.scrollTop = characterScroll;
    this.bind();
    if (atlas)
      this.stopPanel = mountPlanetMap(
        this.root.querySelector('.planet-map')!,
        atlas.planet,
        atlas.position,
        this.world.explored,
        atlas.elevation,
        atlas.debugTravel && ((point) => {
          if (!atlas.debugTravel!(point)) return false;
          void this.actions.play();
          return true;
        }),
        atlas.waypoints,
        atlas.settlements,
      );
    if (this.screen === 'join') {
      this.stopPanel?.();
      this.stopPanel = mountRooms(
        this.root.querySelector('[data-rooms]')!,
        this.actions.watchRooms,
        (code, password) => this.actions.enterRoom({ action: 'join', code }, password),
      );
    }
    if (this.screen === 'friends') {
      this.stopPanel?.();
      this.stopPanel = mountFriends(
        this.root.querySelector('[data-friends]')!,
        () => this.actions.online()?.friends ?? [],
        (id) => this.actions.trackFriend(id),
        (id) => {
          if (this.actions.visitFriend(id)) this.actions.play();
        },
      );
    }
  }

  private previewPlayer(): void {
    const role = humanPlayerModel(this.draft.look.character) ?? PLAYER_MODEL_ROSTER.human[0];
    if (this.inkPicker) this.actions.previewInk?.(role.ink);
    else this.actions.previewVillager?.(role.key, this.draft.look);
  }

  private filteredNpcs() {
    return npcModels.filter((model) => !this.npcFaction || model.faction === this.npcFaction);
  }

  private showNpc(model: NpcModel): void {
    this.npcPreview = model;
    if (model.kind === 'resident') this.actions.previewVillager?.(model.key);
    else if (model.kind === 'ink') this.actions.previewInk?.(model.key);
    else this.actions.preview(defaultLook(model.key));
    void this.render();
  }

  private bind(): void {
    const tabs = this.root.querySelectorAll<HTMLButtonElement>('[data-sheet]');
    tabs.forEach(tab => tab.onclick = () => {
      const sheet = tab.dataset.sheet;
      this.pickerSheet = sheet === 'motion' || sheet === 'profession' ? sheet : 'look';
      this.root.querySelector<HTMLElement>('[data-motion-host]')!.hidden = sheet !== 'motion';
      this.root.querySelector<HTMLElement>('[data-profession-host]')!.hidden = sheet !== 'profession';
      this.root.querySelector<HTMLElement>('[data-colors]')!.hidden = sheet !== 'look';
      this.root.querySelector('.picker-tools')!.scrollTop = 0;
      tabs.forEach(t => t.setAttribute('aria-pressed', String(t === tab)));
    });
    const body = this.root.querySelector<HTMLElement>('.menu-body')!;
    body.querySelectorAll<HTMLFormElement>('[data-join-action]').forEach((form) => {
      form.onsubmit = (event) => {
        event.preventDefault();
        this.act(form.dataset.joinAction!);
      };
    });
    const travelPicker = body.querySelector<HTMLElement>('.travel-picker');
    if (travelPicker) mountTravelPicker(travelPicker, () => this.actions.travelDestinations?.(this.travelAtGate) ?? [], (id) => {
      if (!this.actions.travelTo?.(id)) return false;
      void this.actions.play();
      return true;
    });
    body.querySelectorAll<HTMLButtonElement>('button[data-a]').forEach((b) => {
      b.onclick = () => this.act(b.dataset.a!);
    });
    // Only one continuous hold may confirm an identity, even when switching buttons.
    const HOLD_MS = 1350;
    body.querySelectorAll<HTMLButtonElement>('button[data-hold-faction]').forEach((btn) => {
      const faction = btn.dataset.holdFaction as Faction;
      const baseLabel = btn.dataset.baseLabel ?? btn.textContent ?? '';
      const labelEl = btn.querySelector<HTMLElement>('.ritual-label')!;
      let frame = 0;
      let started = 0;
      const cancel = () => {
        if (this.cancelHold !== cancel) return;
        this.cancelHold = undefined;
        cancelAnimationFrame(frame);
        window.removeEventListener('blur', cancel);
        btn.style.removeProperty('--hold');
        btn.classList.remove('holding');
        labelEl.textContent = baseLabel;
      };
      const tick = (now: number) => {
        const progress = Math.max(0, now - started) / HOLD_MS;
        if (progress >= 1) {
          void this.confirmFaction(faction);
          return;
        }
        btn.style.setProperty('--hold', progress.toFixed(4));
        const verb = faction === 'villager' ? '祭坛正在回应' : '墨形正在凝聚';
        labelEl.textContent = `${verb}… ${Math.floor(progress * 100)}%`;
        frame = requestAnimationFrame(tick);
      };
      const start = () => {
        if (btn.disabled || this.factionPending || this.cancelHold === cancel) return;
        this.cancelHold?.();
        this.cancelHold = cancel;
        window.addEventListener('blur', cancel);
        btn.classList.add('holding');
        started = performance.now();
        frame = requestAnimationFrame(tick);
      };
      btn.onpointerdown = (e) => {
        if (e.button !== 0) return;
        start();
      };
      btn.onpointerup = cancel;
      btn.onpointercancel = cancel;
      btn.onpointerleave = cancel;
      btn.onblur = cancel;
      btn.onkeydown = (e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
          e.preventDefault();
          start();
        }
      };
      btn.onkeyup = (e) => {
        if (e.key === ' ' || e.key === 'Enter') cancel();
      };
    });
    const edit = (look: Partial<Look>): void => {
      this.draft.look = { ...this.draft.look, ...look };
      this.previewPlayer();
      void this.render();
    };
    for (const profession of HERO_CLASSES) {
      const selector = `button[data-profession="${profession}"]`;
      const button = body.querySelector<HTMLButtonElement>(selector);
      if (button) button.onclick = () => {
        if (heroClass(this.draft.look) === profession) return;
        edit({ profession });
        body.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
      };
    }
    const selectCharacter = (key: Look['character']) => {
      if (!humanPlayerModel(key) || key === this.draft.look.character) return;
      this.draftsByCharacter.set(this.draft.look.character, this.draft.look);
      const look = this.draftsByCharacter.get(key) ?? defaultLook(key);
      this.draft.inkModel = pairedInk(key);
      this.draft.look = look;
      this.root.querySelector<HTMLElement>('.picker-tools')!.scrollTop = 0;
      this.previewPlayer();
      void this.render();
    };
    body.querySelectorAll<HTMLButtonElement>('[data-ink-model]').forEach(button => {
      button.onclick = () => {
        const role = PLAYER_MODEL_ROSTER.human.find(m => m.ink === button.dataset.inkModel);
        if (role && role.look !== this.draft.look.character) selectCharacter(role.look);
      };
    });
    const faction = body.querySelector<HTMLSelectElement>('[data-npc-faction]');
    if (faction) faction.onchange = () => {
      this.npcFaction = faction.value;
      this.showNpc(this.filteredNpcs()[0]!);
      body.querySelector('.chars')!.scrollTop = 0;
    };
    body.querySelectorAll<HTMLButtonElement>('[data-npc]').forEach((button) => {
      button.onclick = () => {
        const model = npcModels.find((m) => `${m.kind}:${m.key}` === button.dataset.npc);
        if (model) this.showNpc(model);
      };
    });
    body.querySelectorAll<HTMLButtonElement>('button[data-char]').forEach((b) => {
      b.onclick = () => selectCharacter(b.dataset.char as Look['character']);
    });
    body.querySelectorAll<HTMLButtonElement>('button[data-skin]').forEach((b) => {
      b.onclick = () => edit({ skin: Number(b.dataset.skin) });
    });
    body.querySelectorAll<HTMLButtonElement>('button[data-hair]').forEach((b) => {
      b.onclick = () => edit({ hair: Number(b.dataset.hair) });
    });
    body.querySelectorAll<HTMLButtonElement>('button[data-accent]').forEach((b) => {
      b.onclick = () => {
        edit({ accent: Number(b.dataset.accent) });
      };
    });
    for (const part of ['coat', 'pants', 'boots'] as const) {
      body.querySelectorAll<HTMLButtonElement>(`button[data-${part}]`).forEach((b) => {
        b.onclick = () => {
          const val = b.dataset[part];
          edit({ [part]: val === '' ? undefined : Number(val) });
        };
      });
    }
    const randomBtn = body.querySelector<HTMLButtonElement>('[data-random-look]');
    if (randomBtn) {
      randomBtn.onclick = () => {
        const pick = <T>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)]!;
        const accents = this.actions.accents();
        const coat = color(pick(COAT_COLORS));
        const garments = humanGarmentSlots(this.draft.look.character);
        let pants = color(pick(PANTS_COLORS));
        if (pants === coat) pants = color(pick(PANTS_COLORS));
        edit({
          skin: Math.floor(Math.random() * SKIN_TONES.length),
          hair: Math.floor(Math.random() * HAIR_COLORS.length),
          accent: accents.length ? pick(accents) : this.draft.look.accent,
          coat: garments.includes('coat') ? coat : undefined,
          pants: garments.includes('pants') ? pants : undefined,
          boots: garments.includes('boots') ? color(pick(BOOTS_COLORS)) : undefined,
        });
      };
    }
    const name = body.querySelector<HTMLInputElement>('input[data-name]');
    if (name) name.oninput = () => (this.draft.name = name.value);
    body.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-s]').forEach((el) => {
      el.oninput = () => {
        const s = { ...this.actions.settings() };
        const key = el.dataset.s as keyof Settings;
        if (key === 'quality') s.quality = el.value === 'low' ? 'low' : 'high';
        else if (key === 'timeScale') s.timeScale = validTimeScale(Number(el.value));
        else s[key] = Number(el.value);
        this.actions.applySettings(s);
        const label = el.nextElementSibling;
        if (label && key !== 'quality')
          label.textContent =
            key === 'fov' ? `${s.fov}°` : key === 'sensitivity' ? s.sensitivity.toFixed(1) : pct(s[key]);
      };
    });
  }

  private confirmWorldReset(keepSeed: boolean): void {
    const dialog = document.createElement('dialog');
    dialog.className = 'world-reset';
    dialog.setAttribute('aria-labelledby', 'world-reset-title');
    dialog.setAttribute('aria-describedby', 'world-reset-message');
    dialog.innerHTML = `<form method="dialog">
      <h2 id="world-reset-title">${keepSeed ? '按原种子重建星球？' : '清除并新建世界？'}</h2>
      <p id="world-reset-message">「<strong>${esc(this.world.name)}</strong>」的全部游戏进度将被永久清除。</p>
      <footer><button value="cancel" autofocus>保留世界</button>
        <button value="reset">${keepSeed ? '清除并重建' : '清除并新建'}</button></footer>
    </form>`;
    dialog.onkeydown = event => event.stopPropagation();
    dialog.onclose = () => {
      dialog.remove();
      if (dialog.returnValue === 'reset' && !this.actions.online())
        this.actions.newWorld(keepSeed ? this.world.seed : undefined);
    };
    document.body.append(dialog);
    dialog.showModal();
  }

  private act(a: string): void {
    switch (a) {
      case 'faction':
        if (this.world.observing) this.actions.openFaction();
        break;
      case 'faction-cancel':
        if (!this.factionPending) this.actions.play();
        break;
      case 'ink-preview':
        this.npcPreview = null;
        this.inkPicker = true;
        this.previewPlayer();
        void this.render();
        break;
      case 'npc-preview':
        this.inkPicker = false;
        this.npcFaction = '';
        this.showNpc(npcModels[0]!);
        break;
      case 'player-preview':
        this.npcPreview = null;
        this.inkPicker = false;
        this.previewPlayer();
        void this.render();
        break;
      case 'play':
        // the first game starts by choosing a character
        if (!this.actions.profile()) {
          this.firstRun = true;
          this.editCharacter();
        } else this.actions.play();
        break;
      case 'character':
        this.editCharacter();
        break;
      case 'char-ok':
        this.draft.look = { ...this.draft.look, profession: heroClass(this.draft.look) };
        this.actions.saveProfile(this.draft);
        if (this.firstRun) {
          this.firstRun = false;
          this.hide();
          this.actions.play();
        } else this.show(this.back);
        break;
      case 'new':
      case 'new-planet':
        if (!this.actions.online()) this.confirmWorldReset(a === 'new-planet');
        break;
      case 'travel':
        this.openTravel(false);
        break;
      case 'planet':
      case 'settings':
      case 'controls':
      case 'join':
      case 'arena':
      case 'friends':
        this.show(a);
        break;
      case 'arena-join':
        this.actions.arenaJoin();
        this.actions.play();
        break;
      case 'arena-leave':
        this.actions.arenaLeave();
        this.actions.play();
        break;
      case 'vote-ffa':
      case 'vote-teams':
        this.actions.arenaVote(a === 'vote-ffa' ? 'ffa' : 'teams');
        // the server's answer comes back in a moment; show it then
        setTimeout(() => this.screen === 'arena' && this.show('arena'), 150);
        break;
      case 'room-create':
      case 'room-join': {
        const input = this.root.querySelector<HTMLInputElement>('[data-room]')!;
        const code = input.value.trim().toUpperCase();
        if (a === 'room-join' && !ROOM_CODE.test(code)) {
          input.setCustomValidity('请输入 6 位房间号（数字或 A–F）');
          input.reportValidity();
          input.oninput = () => input.setCustomValidity('');
          break;
        }
        const password = this.root.querySelector<HTMLInputElement>('[data-room-password]')!.value;
        this.actions.enterRoom(
          a === 'room-create' ? { action: 'create' } : { action: 'join', code },
          a === 'room-create' ? password : '',
        );
        break;
      }
      case 'join-go': {
        const addr = this.root.querySelector<HTMLInputElement>('input[data-server]')?.value.trim();
        if (addr) this.actions.joinServer(addr);
        break;
      }
      case 'invite-ai':
        this.actions.inviteAi();
        break;
      case 'watch-ai':
        this.actions.watchAi();
        break;
      case 'leave':
        this.actions.leaveServer();
        break;
      case 'main':
        this.show('main');
        break;
      case 'back':
        this.firstRun = false;
        this.show(this.back);
        break;
      case 'reset':
        this.actions.applySettings({ ...DEFAULT_SETTINGS });
        this.show('settings');
        break;
      case 'report':
        this.actions.exportReport();
        break;
    }
  }
}

const pct = (v: number): string => `${Math.round(v * 100)}%`;

/** A round colour button; `value` is what it sets, `paint` the palette colour it shows. */
function swatch(kind: string, value: number, paint: number, title: string, on: boolean): string {
  const rgb = PALETTE[paint]!.rgb.map((v) => Math.round(v * 255)).join(',');
  return `<button class="swatch${on ? ' on' : ''}" aria-label="${esc(title)}" aria-pressed="${on}" data-${kind}="${value}" title="${esc(title)}" style="background:rgb(${rgb})"></button>`;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
