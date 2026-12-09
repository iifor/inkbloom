import { ROLE_ATTACKS, humanAttack, roleControls } from '@/content/role-combat';
import { PLAYER_MODEL_ROSTER, humanGarmentSlots, humanPlayerModel, inkPlayerModel } from '@/content/player-model-roster';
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
import type { PlanetGeography } from '@/world/planet/geography';
import type { SurfacePoint } from '@/world/planet/surface';
import { RESIDENT_MODELS, residentInfo, residentModelForCharacter, type ResidentModel } from '@/systems/figures/resident-models';
import type { TravelDestination } from '@/systems/scenes/scene-manager';
import { STARTING_INK_MODEL, INK_AVATARS, WILD_MODELS, type WildModelKey } from '@/content/wild-models';
import {
  CONTINENT_ORDER,
  characterContinent,
  inkModelContinent,
  isCharacterUnlocked,
  isInkModelUnlocked,
  isPlayableInkModel,
  normalizeContinents,
} from '@/content/continent-unlocks';

// NPC identity is independent of whether a model can be equipped by a player.
const npcModels = [
  ...RESIDENT_MODELS.map((key) => ({
    kind: 'resident' as const, key, faction: inkPlayerModel(key) ? '玄墨' : '明澜', name: residentInfo(key).name,
  })),
  ...CHARACTERS.filter((model) => !residentModelForCharacter(model.key)).map(({ key, name }) => ({
    kind: 'character' as const, key, faction: '明澜', name,
  })),
  ...WILD_MODELS.map(({ key, name }) => ({ kind: 'ink' as const, key, faction: '玄墨', name })),
];
type NpcModel = (typeof npcModels)[number];

export type Screen =
  'main' | 'pause' | 'character' | 'faction' | 'travel' | 'join' | 'settings' | 'planet' | 'controls' | 'arena' | 'friends' | 'ai';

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
  };
  play(): void;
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
  /** Colours offered as the accent: the crayons found in this world. */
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
  mountAi(root: HTMLElement): () => void;
  /** All discovered teleport destinations for the player's faction. */
  travelDestinations?(atGate?: boolean): readonly TravelDestination[];
  /** Teleport directly to a discovered altar, ink pool, or ink mark. */
  travelTo?(id: string): void;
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
  private draft: Profile = { name: DEFAULT_NAME, look: defaultLook('boatman') };
  /** The accent was picked by hand, so switching character keeps it. */
  private accentPicked = false;
  /** Choosing the first character, on the way into the game. */
  private firstRun = false;
  private stopPanel: (() => void) | null = null;
  private npcPreview: NpcModel | null = null;
  private inkPicker = false;
  private inkContinent = '';
  private npcFaction = '';
  private characterPack = '';
  private factionAltar: string | undefined;
  private factionPending = false;
  private factionError = '';
  private travelAtGate = false;
  private holdRaf = 0;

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
    if (screen === 'character') this.previewPlayer();
    else this.actions.preview(null);
    void this.render();
  }

  private stopHold(): void {
    if (this.holdRaf) {
      cancelAnimationFrame(this.holdRaf);
      this.holdRaf = 0;
    }
  }

  hide(): void {
    this.stopHold();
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
    this.stopHold();
    this.factionAltar = altar;
    this.factionError = '';
    this.show('faction');
    this.root.querySelector<HTMLHeadingElement>('#faction-title')?.focus();
  }

  private async confirmFaction(faction: Faction): Promise<void> {
    if (this.factionPending) return;
    this.stopHold();
    this.factionPending = true;
    this.factionError = '';
    void this.render();
    const result = await this.actions.chooseFaction(faction, this.factionAltar);
    this.factionPending = false;
    if (result.ok) {
      // After the baptism ritual succeeds, invite the player to pick their matching appearance
      // (human outfit for Villager/绘色者, or 3D ink beast form for Ink Monster).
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
    const candidate = previewKey ? defaultLook(previewKey) : p?.look;
    const look = candidate && humanPlayerModel(candidate.character) ? candidate : defaultLook('boatman');
    const pack = playerPack(look.character);
    this.characterPack = pack === 'classic' ? '' : pack;
    this.draft = {
      name: p?.name ?? DEFAULT_NAME,
      look: { ...look },
      inkModel: inkPlayerModel(p?.inkModel)?.key ?? STARTING_INK_MODEL,
      continents: normalizeContinents(p?.continents),
    };
    this.accentPicked = !previewKey && p !== null;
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
      ? `<button data-a="arena">竞技场${arena.inside ? '（在场上）' : arena.names.length ? `（${arena.names.length} 人）` : ''}</button>`
      : '<button disabled title="联机时可用">竞技场（联机时可用）</button>';
    let body = '';
    let atlas: ReturnType<MenuActions['planetMap']> | undefined;
    const mapButton = '<button data-a="planet">星球地图</button>';
    switch (this.screen) {
      case 'main':
        body = `<h1>弥澜</h1><p>MIRALAN · 一颗活着的星球，墨脉相连，万物生色。</p>
          <button class="primary" data-a="play">${online ? '继续游戏' : profile ? `开始：${esc(summary)}` : '开始：先选一个角色'}</button>
          ${profile ? `<button data-a="character">${who}</button>` : ''}
          ${net}
          ${online ? '<button data-a="leave">离开联机</button>' : '<button data-a="join">联机</button>'}
          ${online ? '<button data-a="invite-ai">邀请 AI 玩家</button>' : '<button data-a="ai">AI 玩家 · 观战</button>'}
          ${arenaButton}
          ${online ? '<button data-a="friends">在线伙伴 · 定位 / 传送</button>' : ''}
          ${online ? '' : '<button data-a="new">清除并新建世界</button>'}
          ${!online && w.circumference === undefined ? '<button data-a="new-planet">按原种子重建为星球</button>' : ''}
          ${mapButton}
          <button data-a="settings">设置</button>
          <button data-a="controls">操作说明</button>`;
        break;
      case 'pause':
        body = `<h2>暂停</h2><p>${esc(summary)}</p>${net}
          <button class="primary" data-a="play">继续游戏</button>
          ${!arena?.inside && !w.observing ? '<button data-a="travel">弥澜传送阵</button>' : ''}
          ${mapButton}
          ${arena?.inside ? '<button data-a="arena-leave">退出竞技场</button>' : ''}
          <button data-a="character">${who || '选择角色'}</button>
          ${arenaButton}
          ${online ? '<button data-a="friends">在线伙伴 · 定位 / 传送</button>' : ''}
          ${online ? '<button data-a="leave">离开联机</button>' : ''}
          ${online ? '<button data-a="invite-ai">邀请 AI 玩家</button>' : '<button data-a="ai">AI 玩家 · 观战</button>'}
          <button data-a="settings">设置</button>
          <button data-a="controls">操作说明</button>
          <button data-a="report">导出试玩报告</button>
          <button data-a="main">回到主菜单</button>`;
        break;
      case 'faction': {
        const current = w.observing ? null : w.infectedAt ? 'ink' : 'villager';
        const village = this.factionAltar ? w.cities.get(this.factionAltar) : undefined;
        const target = this.factionAltar ? (village?.peaceful || village?.completed ? 'villager' : 'ink') : null;
        const disable = (faction: Faction) => this.factionPending || (this.factionAltar && current === faction)
          ? 'disabled' : '';
        const villagerLabel = target ? '长按 · 接受祭坛洗礼（明澜）' : '长按 · 归入明澜（执笔绘世）';
        const inkLabel = target ? '长按 · 步入墨池洗礼（玄墨）' : '长按 · 归入玄墨（化墨而行）';
        body = `<h2 id="faction-title" tabindex="-1">${target === 'ink' ? '墨池洗礼 · 玄墨' : target === 'villager' ? '祭坛洗礼 · 明澜' : '弥澜洗礼 · 择阵营'}</h2>
          <p>${target === 'ink' ? '此地已沉入墨潮，长按接受墨池洗礼后归入玄墨，随后可挑选你的玄墨形态。' : target === 'villager' ? '此地灯火长明，长按接受祭坛洗礼后归入明澜，随后可挑选你的明澜装束。' : '祭坛洗礼归入「明澜」，墨池洗礼归入「玄墨」。长按完成洗礼后，即可挑选你的专属外观。'}</p>
          <p class="ritual-hint">按住按钮蓄满流光即可完成洗礼，松手可随时取消。</p>
          ${this.factionAltar && w.infectedAt && ((w.infectedAt.kills ?? 0) > 0 || infectionCount(w.infectedAt) > 0)
            ? '<p>转投明澜会清除当前玄墨的进化与浸染进度。</p>' : ''}
          ${target !== 'ink' ? `<button class="faction-ritual villager" data-hold-faction="villager" data-base-label="${villagerLabel}" ${disable('villager')}><span class="ritual-fill"></span><span class="ritual-label">${villagerLabel}</span></button>` : ''}
          ${target !== 'villager' ? `<button class="faction-ritual ink" data-hold-faction="ink" data-base-label="${inkLabel}" ${disable('ink')}><span class="ritual-fill"></span><span class="ritual-label">${inkLabel}</span></button>` : ''}
          <button data-a="faction-cancel" ${this.factionPending ? 'disabled' : ''}>${this.factionAltar ? '返回游戏' : '返回主菜单'}</button>
          ${this.factionPending ? '<p role="status">流光已成，正在凝聚身份…</p>' : ''}
          ${this.factionError ? `<p role="alert">${esc(this.factionError)}</p>` : ''}`;
        break;
      }
      case 'travel': {
        const list = this.actions.travelDestinations?.(this.travelAtGate) ?? [];
        const fmtDist = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} 公里` : `${Math.round(m)} 米`);
        const gates = list.filter((d) => d.kind === 'gate');
        const others = list.filter((d) => d.kind !== 'gate');
        const gateSection = gates.length
          ? `<h3>四大洲 · 跨洲大传送阵</h3>${gates
              .map(
                (d) =>
                  `<button data-travel-to="${d.id}"${d.here || d.lockedReason ? ' disabled' : ''}>${esc(d.name)} · ${
                    d.here ? '当前所在' : d.lockedReason ? `🔒 ${d.lockedReason}` : fmtDist(d.distance)
                  }</button>`,
              )
              .join('')}`
          : '';
        const groups = new Map<string, TravelDestination[]>();
        for (const item of others) {
          const key = item.kind === 'mark' ? '野外墨迹标记' : `${item.continent} · 已点亮村镇`;
          const bucket = groups.get(key) ?? [];
          bucket.push(item);
          groups.set(key, bucket);
        }
        const order = [...CONTINENT_ORDER.map((c) => `${c} · 已点亮村镇`), '弥澜 · 已点亮村镇', '野外墨迹标记'];
        const sections = order
          .filter((k) => groups.has(k))
          .map((k) => {
            const items = groups.get(k)!.sort((a, b) => a.distance - b.distance);
            const btns = items
              .map(
                (d) =>
                  `<button data-travel-to="${d.id}"${d.here ? ' disabled' : ''}>${esc(d.name)} · ${
                    d.here ? '当前所在' : fmtDist(d.distance)
                  }</button>`,
              )
              .join('');
            return `<h3>${esc(k)}（${items.length}）</h3>${btns}`;
          })
          .join('');
        body = `<h2>${ink ? '玄墨传送阵' : '明澜传送阵'}</h2>
          <p class="hint">仅大城（主城）内置「跨洲大传送阵」，抵达任意大城即可免任务跨洲直达其他大洲主城；在各洲点亮小村祭坛后，便可随时跨洲直传具体村子。</p>
          ${gateSection}
          ${sections}
          <button data-a="back">返回</button>`;
        break;
      }
      case 'planet': {
        atlas = this.actions.planetMap();
        body = planetMapPage(atlas.position === null);
        break;
      }
      case 'join':
        body = `<header class="join-header">
          <svg class="join-emblem" viewBox="0 0 64 64" aria-hidden="true"><path d="M10 30 54 12 39 53 28 37 10 30Z M28 37 54 12 M28 37 26 49 34 44"/><path class="join-trail" d="M9 45c-9 9 8 15 12 7"/></svg>
          <div><h2>联机</h2><p>与朋友一起，把颜色还给世界。</p></div>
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
      case 'ai':
        body = `<h2>AI 玩家</h2><p>选择一位 AI 玩家，从它的第一人称视角观战。</p>
          <div data-ai-setup></div><button data-a="back">返回</button>`;
        break;
      case 'friends':
        body = `<h2>在线伙伴</h2><p class="hint">定位后，画面会持续显示方向和距离。传送会在伙伴附近寻找安全地面，竞技场内不可用。</p><div data-friends></div><button data-a="play">回到游戏</button><button data-a="back">返回</button>`;
        break;
      case 'arena': {
        if (!arena) {
          body = `<h2>竞技场</h2><p>联机时可用。</p><button data-a="back">返回</button>`;
          break;
        }
        const time =
          arena.phase === 'waiting'
            ? ''
            : ` · ${Math.floor(arena.left / 60)}:${String(Math.floor(arena.left % 60)).padStart(2, '0')}`;
        const who = arena.names.length ? `：${arena.names.map(esc).join('、')}` : '';
        const vote = (m: 'ffa' | 'teams'): string =>
          `<button data-a="vote-${m}"${arena.mine === m ? ' class="on"' : ''}>投${MODES[m]}（${arena.votes[m]}）</button>`;
        body = `<h2>竞技场</h2>
          <p>${PHASES[arena.phase]} · ${MODES[arena.mode]}${time} · ${arena.names.length} 人在场${who}</p>
          <p class="hint">野外围起来的一片地方，玩家之间对打。5 把武器都能用，倒下不掉墨，不影响世界进度。混战先到 10 杀、组队先到 20 杀，每局 5 分钟。</p>
          ${
            arena.inside
              ? `<p class="hint">下一局打什么：按投票多的来</p><div class="votes">${vote('ffa')}${vote('teams')}</div>
                 <button class="primary" data-a="play">回到场上</button>
                 <button data-a="arena-leave">退出竞技场</button>`
              : '<button class="primary" data-a="arena-join">进入竞技场</button>'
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
          <button data-a="reset">恢复默认</button>
          <button data-a="back">返回</button>`;
        break;
      }
      case 'character': {
        const npc = this.npcPreview;
        const inkMode = this.inkPicker && !npc;
        const d = this.draft;
        const here = this.actions.currentContinent?.();
        const visited = normalizeContinents([
          ...(this.actions.profile()?.continents ?? d.continents ?? []),
          ...(here ? [here] : []),
        ]);
        const accents = this.actions.accents().includes(d.look.accent)
          ? this.actions.accents()
          : [...this.actions.accents(), d.look.accent];
        let chars: string;
        let packOptions: string;
        if (inkMode) {
          const models = INK_AVATARS.filter(
            (m) => isPlayableInkModel(m.key) && (!this.inkContinent || inkModelContinent(m.key) === this.inkContinent),
          ).sort(
            (a, b) =>
              Number(isInkModelUnlocked(b.key, visited)) - Number(isInkModelUnlocked(a.key, visited)),
          );
          chars = models
              .map((m) => {
                const need = inkModelContinent(m.key);
                const unlocked = isInkModelUnlocked(m.key, visited);
                const selected = d.inkModel === m.key;
                return `<button class="char${selected ? ' on' : ''}" aria-pressed="${selected}" data-ink-model="${m.key}"${unlocked ? '' : ' disabled'}><b>${esc(m.name)}</b><small>${unlocked ? need : `🔒 踏足${need}解锁`}</small></button>`;
              })
              .join('');
          packOptions = [
            ['', '全部大洲玄墨'],
            ...CONTINENT_ORDER.map((c) => [c, `${c}${visited.includes(c) ? '' : '（未解锁）'}`] as const),
          ]
            .map(
              ([key, label]) =>
                `<option value="${key}" ${key === this.inkContinent ? 'selected' : ''}>${label}</option>`,
            )
            .join('');
        } else if (npc) {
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
          const choices = [...this.filteredCharacters()].sort(
            (a, b) =>
              Number(isCharacterUnlocked(b.key, visited)) - Number(isCharacterUnlocked(a.key, visited)),
          );
          chars = choices
            .map(({ key, name }) => {
              const need = characterContinent(key);
              const unlocked = isCharacterUnlocked(key, visited);
              const selected = key === d.look.character;
              return `<button class="char${selected ? ' on' : ''}" aria-pressed="${selected}" data-char="${key}"${unlocked ? '' : ' disabled'}><b>${name}</b><small>${unlocked ? need : `🔒 踏足${need}解锁`}</small></button>`;
            })
            .join('');
          packOptions = [
            ['', '全部素材包'],
            ['classic', '原有角色'],
            ['animated', '动画角色包'],
            ['rpg', 'RPG 角色包'],
          ]
            .map(
              ([key, label]) =>
                `<option value="${key}" ${key === this.characterPack ? 'selected' : ''}>${label}</option>`,
            )
            .join('');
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
        const attack = inkMode ? ROLE_ATTACKS[currentInk.key] : humanAttack(d.look.character);
        const controlsKey = inkMode ? currentInk.key : humanPlayerModel(d.look.character)?.key;
        const bindings = controlsKey ? roleControls(controlsKey).map(row => row.join(' · ')).join('<br>') : '';
        const attackInfo = attack ? `<p class="hint">${bindings}<br>基础生命 ${attack.hp} · 伤害 ${attack.damage} · ${attack.range} 米 · ${attack.interval} 秒/次</p>` : '';
        const colors = inkMode
          ? `<section class="picker-colors"><h3>玄墨形态</h3>${attackInfo}
              <p class="hint">动作取自当前模型，可在右侧逐项预览。踏足枕岚、落灯、赭泉后，将永久解锁对应大洲的玄墨形态。</p>
            </section>`
          : `<section class="picker-colors">
              ${attackInfo}<div class="picker-colors-head"><h3>外观配色</h3><button type="button" class="picker-random-btn" data-random-look>随机搭配</button></div>
              ${
                playerPack(d.look.character) === 'classic'
                  ? `${row('肤色', SKIN_TONES.map((k, i) => swatch('skin', i, color(k), SKIN_NAMES[i]!, d.look.skin === i)).join(''))}
              ${row('发色', HAIR_COLORS.map((k, i) => swatch('hair', i, color(k), HAIR_NAMES[i]!, d.look.hair === i)).join(''))}`
                  : ''
              }
              ${garmentRow(d.look.character === 'rpg/Ranger' ? '披风' : '上衣', 'coat', COAT_COLORS, d.look.coat)}
              ${garmentRow('裤装', 'pants', PANTS_COLORS, d.look.pants)}
              ${garmentRow('鞋靴', 'boots', BOOTS_COLORS, d.look.boots)}
              ${row(playerPack(d.look.character) === 'classic' ? '强调色' : '画笔色', accents.map((c) => swatch('accent', c, c, PALETTE[c]!.name, d.look.accent === c)).join(''))}
            </section>`;
        const captionTitle = npc
          ? npc.name
          : inkMode
            ? currentInk.name
            : humanPlayerModel(current.key)?.name ?? current.name;
        const captionSub = npc
          ? `${npc.faction} NPC`
          : inkMode
            ? `玄墨阵营 · ${inkModelContinent(currentInk.key)}玄墨形态`
            : esc(current.blurb);
        const continentPills = CONTINENT_ORDER.map((c) => {
          const on = visited.includes(c);
          return `<span class="continent-pill${on ? ' unlocked' : ''}" title="${on ? `${c}已解锁` : `踏足${c}后解锁`}">${c}${on ? ' ✓' : ''}</span>`;
        }).join('');
        const modeTabs = `<nav class="picker-tabs" aria-label="外观模式">
          <button class="${!npc && !inkMode ? 'on' : ''}" data-a="player-preview">明澜装束</button>
          <button class="${inkMode ? 'on' : ''}" data-a="ink-preview">玄墨形态</button>
          <button class="${npc ? 'on' : ''}" data-a="npc-preview">NPC 预览</button>
        </nav>`;
        body = `<section class="picker${inkMode ? ' ink-theme' : ''}" role="dialog" aria-labelledby="picker-title">
          <header>
            <div class="picker-title-group">
              <h2 id="picker-title">${npc ? 'NPC 预览' : inkMode ? '玄墨形态' : '明澜装束'}</h2>
              ${modeTabs}
            </div>
            ${npc ? '' : `<label class="picker-name"><span>旅人名号</span><input type="text" data-name maxlength="${NAME_MAX}" value="${esc(d.name)}" placeholder="输入名号"></label>`}
          </header>
          <div class="picker-main">
            <aside class="picker-list">
              ${npc ? '' : `<div class="continent-strip" aria-label="已解锁大洲">${continentPills}</div>`}
              <select ${npc ? 'data-npc-faction' : inkMode ? 'data-ink-continent' : 'data-character-pack'} aria-label="筛选">${packOptions}</select>
              <div class="chars">${chars}</div>
            </aside>
            <figure><div class="picker-stage"></div><figcaption><b>${captionTitle}</b>
              <span>${captionSub}</span></figcaption></figure>
            <aside class="picker-tools"><div data-motion-host></div>${npc ? '' : colors}</aside>
          </div><footer>
            <span class="picker-foot-hint">${npc ? '预览明澜与玄墨 NPC' : `已解锁 ${visited.length} / ${CONTINENT_ORDER.length} 座大洲外观 · 远行新大洲自动解锁`}</span>
            <div class="picker-foot-actions">${
              npc
                ? '<button class="primary" data-a="player-preview">返回明澜装束</button>'
                : `<button data-a="back">返回</button><button class="primary" data-a="char-ok">${this.firstRun ? '确认并开始' : '确认选择'}</button>`
            }</div>
          </footer></section>`;
        break;
      }
      case 'controls': {
        const role = humanPlayerModel(profile?.look.character ?? '');
        body = controlsGuide(ink ? profile?.inkModel ?? STARTING_INK_MODEL : null, arena?.inside ? undefined : role?.key, !!online);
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
      );
    if (this.screen === 'ai') this.stopPanel = this.actions.mountAi(this.root.querySelector('[data-ai-setup]')!);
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
    const key = this.inkPicker ? inkPlayerModel(this.draft.inkModel)?.key : humanPlayerModel(this.draft.look.character)?.key;
    this.actions.previewVillager?.(key ?? (this.inkPicker ? STARTING_INK_MODEL : 'rogue'), this.inkPicker ? undefined : this.draft.look);
  }

  private filteredCharacters() {
    return PLAYER_MODEL_ROSTER.human.map(m => ({ key: m.look, name: m.name })).filter(c => !this.characterPack || playerPack(c.key) === this.characterPack);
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
    const body = this.root.querySelector<HTMLElement>('.menu-body')!;
    body.querySelectorAll<HTMLFormElement>('[data-join-action]').forEach((form) => {
      form.onsubmit = (event) => {
        event.preventDefault();
        this.act(form.dataset.joinAction!);
      };
    });
    body.querySelectorAll<HTMLButtonElement>('button[data-travel-to]').forEach((b) => {
      b.onclick = () => {
        const id = b.dataset.travelTo;
        if (!id) return;
        this.actions.travelTo?.(id);
        this.actions.play();
      };
    });
    body.querySelectorAll<HTMLButtonElement>('button[data-a]').forEach((b) => {
      b.onclick = () => this.act(b.dataset.a!);
    });
    // Hold-to-confirm baptism ritual buttons (~1.35s smooth charge & decay on release).
    const HOLD_MS = 1350;
    body.querySelectorAll<HTMLButtonElement>('button[data-hold-faction]').forEach((btn) => {
      const faction = btn.dataset.holdFaction as Faction;
      const baseLabel = btn.dataset.baseLabel ?? btn.textContent ?? '';
      const labelEl = btn.querySelector<HTMLElement>('.ritual-label')!;
      let holding = false;
      let progress = 0;
      let last = 0;
      const paint = () => {
        btn.style.setProperty('--hold', progress.toFixed(4));
        btn.classList.toggle('holding', holding || progress > 0.02);
        if (progress <= 0.01) {
          labelEl.textContent = baseLabel;
        } else {
          const pctVal = Math.min(100, Math.round(progress * 100));
          labelEl.textContent =
            faction === 'villager'
              ? progress < 0.6
                ? `祭坛流光汇聚中… ${pctVal}%`
                : `色彩正在苏醒… ${pctVal}%`
              : progress < 0.6
                ? `墨潮正在浸染… ${pctVal}%`
                : `墨形正在凝聚… ${pctVal}%`;
        }
      };
      const tick = (now: number) => {
        const dt = Math.min(60, Math.max(0, now - last));
        last = now;
        progress = holding ? Math.min(1, progress + dt / HOLD_MS) : Math.max(0, progress - (dt / HOLD_MS) * 2.2);
        paint();
        if (progress >= 1 && holding) {
          holding = false;
          this.stopHold();
          void this.confirmFaction(faction);
          return;
        }
        if (holding || progress > 0) this.holdRaf = requestAnimationFrame(tick);
        else this.holdRaf = 0;
      };
      const start = () => {
        if (btn.disabled || this.factionPending || holding) return;
        this.stopHold();
        holding = true;
        last = performance.now();
        this.holdRaf = requestAnimationFrame(tick);
      };
      const cancel = () => {
        holding = false;
      };
      btn.onpointerdown = (e) => {
        if (e.button !== 0) return;
        btn.setPointerCapture?.(e.pointerId);
        start();
      };
      btn.onpointerup = cancel;
      btn.onpointercancel = cancel;
      btn.onpointerleave = cancel;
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
    const selectCharacter = (key: Look['character']) => {
      const look = defaultLook(key);
      edit({ character: key, accent: this.accentPicked ? this.draft.look.accent : look.accent });
    };
    const inkFilter = body.querySelector<HTMLSelectElement>('[data-ink-continent]');
    if (inkFilter)
      inkFilter.onchange = () => {
        this.inkContinent = inkFilter.value;
        body.querySelector('.chars')!.scrollTop = 0;
        void this.render();
      };
    body.querySelectorAll<HTMLButtonElement>('[data-ink-model]').forEach((button) => {
      button.onclick = () => {
        const val = button.dataset.inkModel;
        this.draft.inkModel = val ? (val as WildModelKey) : undefined;
        this.previewPlayer();
        void this.render();
      };
    });
    const playerFilter = body.querySelector<HTMLSelectElement>('[data-character-pack]');
    if (playerFilter)
      playerFilter.onchange = () => {
        this.characterPack = playerFilter.value;
        body.querySelector('.chars')!.scrollTop = 0;
        const here = this.actions.currentContinent?.();
        const visited = normalizeContinents([
          ...(this.actions.profile()?.continents ?? this.draft.continents ?? []),
          ...(here ? [here] : []),
        ]);
        const firstUnlocked = this.filteredCharacters().find((c) => isCharacterUnlocked(c.key, visited));
        if (this.characterPack && playerPack(this.draft.look.character) !== this.characterPack && firstUnlocked)
          selectCharacter(firstUnlocked.key);
        else void this.render();
        body.querySelector('.chars .on')?.scrollIntoView({ block: 'nearest' });
      };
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
        this.accentPicked = true;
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
        this.accentPicked = true;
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
      case 'faction-villager':
      case 'faction-ink':
        void this.confirmFaction(a === 'faction-ink' ? 'ink' : 'villager');
        break;
      case 'faction-cancel':
        if (this.factionAltar) this.actions.play();
        else this.show('main');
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
      case 'ai':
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
