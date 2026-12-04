import { ROOM_CODE, type RoomRequest } from '@/world/net/protocol';
// The overlay menus: main menu at start, pause menu on Escape, and the
// character, settings and controls screens.
import './character-picker.css';
import './multiplayer-menu.css';
import { inkKit } from '@/content/ink-player';
import { ENEMIES } from '@/content/enemies';
import { infectionCount, inkForm, inkLevel } from '@/world/infection';
import {
  CHARACTERS,
  HAIR_COLORS,
  HAIR_NAMES,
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
import { RESIDENT_MODELS, residentInfo, type ResidentModel } from '@/systems/figures/resident-models';

export type Screen =
  'main' | 'pause' | 'character' | 'faction' | 'join' | 'settings' | 'planet' | 'controls' | 'arena' | 'friends' | 'ai';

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
  saveProfile(p: Profile): void;
  /** Stand `look` in the world beside the menu, or take it away with null. */
  preview(look: Look | null): void;
  previewVillager?(key: ResidentModel): void;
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
  /** The arena, or null when playing alone (there is one only on a server). */
  arena(): ArenaInfo | null;
  arenaJoin(): void;
  arenaLeave(): void;
  arenaVote(mode: 'ffa' | 'teams'): void;
}

const PHASES = { waiting: '等人', countdown: '马上开始', fighting: '对战中', results: '一局刚结束' } as const;
const MODES = { ffa: '混战', teams: '组队' } as const;

const CONTROLS = [
  ['WASD', '移动'],
  ['空格', '跳 · 二段跳 · 有纸飞机后在空中按住滑翔'],
  ['Shift', '陆地冲刺，深水加快划水'],
  ['X / Z', '平坦草地上坐下 / 躺下，按移动键起身'],
  ['E / F', '交互 / 第二个动作（画室升级笔刷、祭坛长按 E、墨迹标记长按 F 传送）'],
  ['F', '站在村庄祭坛上变更身份'],
  ['1 / 2 / 3', '笔刷 / 武器 / 墨迹标记'],
  ['左键', '还色、攻击、放标记'],
  ['右键', '切换修复/涂鸦、装弹、狙击瞄准、收回标记'],
  ['Q / R / 滚轮', '换颜色或换武器'],
  ['G', '武器技能'],
  ['Tab', '角色：分配属性点'],
  ['J', '再看一眼当前目标'],
  ['U', '释放鼠标，点击画面恢复操作'],
  ['Esc / P', '打开暂停菜单和设置'],
  ['F2', '切换飞行：人类展开纸翼，墨怪腾空。WASD 移动，空格上升，Ctrl 下降，Shift 加速'],
  ['F3', '帧率（再按：详细信息、关闭）'],
];

export class Menu {
  private screen: Screen = 'main';
  private back: Screen = 'main';
  /** The character being edited on the character screen. */
  private draft: Profile = { name: DEFAULT_NAME, look: defaultLook('courier') };
  /** The accent was picked by hand, so switching character keeps it. */
  private accentPicked = false;
  /** Choosing the first character, on the way into the game. */
  private firstRun = false;
  private stopPanel: (() => void) | null = null;
  private villagerPreview: ResidentModel | null = null;
  private residentPack = '';
  private characterPack = '';
  private factionAltar: string | undefined;
  private factionPending = false;
  private factionError = '';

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
    this.actions.preview(screen === 'character' ? this.draft.look : null);
    void this.render();
  }

  hide(): void {
    this.stopPanel?.();
    this.stopPanel = null;
    this.root.hidden = true;
    this.root.classList.remove('side');
    this.actions.preview(null);
  }

  selectFaction(altar?: string): void {
    this.factionAltar = altar;
    this.factionError = '';
    this.show('faction');
    this.root.querySelector<HTMLHeadingElement>('#faction-title')?.focus();
  }

  private async confirmFaction(faction: Faction): Promise<void> {
    if (this.factionPending) return;
    this.factionPending = true;
    this.factionError = '';
    void this.render();
    const result = await this.actions.chooseFaction(faction, this.factionAltar);
    this.factionPending = false;
    if (result.ok) this.actions.play();
    else {
      this.factionError = result.reason;
      void this.render();
      this.root.querySelector<HTMLButtonElement>(`[data-a="faction-${faction}"]:enabled`)?.focus();
    }
  }

  /** Open the character screen on the current character (or a default one). */
  editCharacter(previewKey?: Look['character']): void {
    this.villagerPreview = null;
    const p = this.actions.profile();
    const look = previewKey ? defaultLook(previewKey) : (p?.look ?? defaultLook('courier'));
    const pack = playerPack(look.character);
    this.characterPack = pack === 'classic' ? '' : pack;
    this.draft = { name: p?.name ?? DEFAULT_NAME, look: { ...look } };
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
    const role = ink ? `墨怪（${ENEMIES[inkForm(ink.kills)].name}）` : profile && characterDef(profile.look.character).name;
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
        body = `<h1>重彩</h1><p>世界本来是彩色的。墨潮抽走了颜色。</p>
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
        body = `<h2 id="faction-title" tabindex="-1">${target === 'ink' ? '墨池洗礼' : target === 'villager' ? '祭坛洗礼' : '选择出生身份'}</h2>
          <p>${target === 'ink' ? '村庄被墨怪占据，接受墨池洗礼后成为墨怪。' : target === 'villager' ? '村民守护着这里，接受祭坛洗礼后成为村民。' : '祭坛洗礼为村民，墨池洗礼为墨怪。死亡不会改变阵营。'}</p>
          ${this.factionAltar && w.infectedAt && ((w.infectedAt.kills ?? 0) > 0 || infectionCount(w.infectedAt) > 0)
            ? '<p>切回村民会清除当前墨怪的进化和感染进度。</p>' : ''}
          ${target !== 'ink' ? `<button data-a="faction-villager" ${disable('villager')}>${target ? '接受洗礼 · 成为村民' : '村民 · 用画笔恢复世界'}</button>` : ''}
          ${target !== 'villager' ? `<button data-a="faction-ink" ${disable('ink')}>${target ? '接受洗礼 · 成为墨怪' : '墨怪 · 以墨怪形态战斗'}</button>` : ''}
          <button data-a="faction-cancel" ${this.factionPending ? 'disabled' : ''}>${this.factionAltar ? '返回游戏' : '返回主菜单'}</button>
          ${this.factionPending ? '<p role="status">正在确认身份…</p>' : ''}
          ${this.factionError ? `<p role="alert">${esc(this.factionError)}</p>` : ''}`;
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
        const villager = this.villagerPreview;
        const d = this.draft;
        const accents = this.actions.accents().includes(d.look.accent)
          ? this.actions.accents()
          : [...this.actions.accents(), d.look.accent];
        const choices = villager
          ? this.filteredResidents().map((key) => ({ key, name: residentInfo(key).name }))
          : this.filteredCharacters();
        const chars = choices
          .map(({ key, name }) => {
            const selected = key === (villager ?? d.look.character);
            return `<button class="char${selected ? ' on' : ''}" aria-pressed="${selected}" data-${villager ? 'villager' : 'char'}="${key}"><b>${name}</b></button>`;
          })
          .join('');
        const current = characterDef(d.look.character);
        const row = (label: string, swatches: string): string =>
          `<div class="swatches"><span>${label}</span>${swatches}</div>`;
        const colors = `<section class="picker-colors"><h3>外观配色</h3>
          ${
            playerPack(d.look.character) === 'classic'
              ? `${row('肤色', SKIN_TONES.map((k, i) => swatch('skin', i, color(k), SKIN_NAMES[i]!, d.look.skin === i)).join(''))}
          ${row('发色', HAIR_COLORS.map((k, i) => swatch('hair', i, color(k), HAIR_NAMES[i]!, d.look.hair === i)).join(''))}`
              : ''
          }
          ${row(playerPack(d.look.character) === 'classic' ? '强调色' : '画笔色', accents.map((c) => swatch('accent', c, c, PALETTE[c]!.name, d.look.accent === c)).join(''))}
          </section>`;
        const packOptions = [
          ['', '全部素材包'],
          villager ? ['kaykit', 'KayKit 村民'] : ['classic', '原有角色'],
          ['animated', '动画角色包'],
          ['rpg', 'RPG 角色包'],
          ...(villager
            ? []
            : [
                ['space', '太空探险包'],
                ['pirate', '海盗包'],
                ['kenney', 'Kenney 迷你人物包'],
                ['outbreak', '幸存者包'],
                ['sushi', '寿司店角色包'],
              ]),
          ['cube', '方块世界包'],
          ['cyber', '赛博朋克包'],
          ['platformer', '平台冒险包'],
        ]
          .map(
            ([key, label]) =>
              `<option value="${key}" ${key === (villager ? this.residentPack : this.characterPack) ? 'selected' : ''}>${label}</option>`,
          )
          .join('');
        body = `<section class="picker" role="dialog" aria-labelledby="picker-title">
          <header><h2 id="picker-title">${villager ? '村民预览' : '选择角色'}</h2>
          ${villager ? '' : `<label>玩家昵称<input type="text" data-name maxlength="${NAME_MAX}" value="${esc(d.name)}"></label>`}</header>
          <div class="picker-main">
            <aside class="picker-list"><h3>${villager ? '村民列表' : '角色列表'}</h3>
            <select ${villager ? 'data-resident-pack' : 'data-character-pack'} aria-label="${villager ? '村民' : '玩家'}素材包">${packOptions}</select>
            <div class="chars">${chars}</div>
            ${villager ? '' : '<button class="picker-switch" data-a="villager-preview">查看村民动作 ›</button>'}</aside>
            <figure><div class="picker-stage"></div><figcaption><b>${villager ? residentInfo(villager).name : current.name}</b>
              <span>${villager ? residentInfo(villager).collection : esc(current.blurb)}</span></figcaption></figure>
            <aside class="picker-tools"><div data-motion-host></div>${villager ? '' : colors}</aside>
          </div><footer>${
            villager
              ? '<button data-a="player-preview">返回角色选择</button>'
              : `<button data-a="back">返回</button><button class="primary" data-a="char-ok">${this.firstRun ? '确认并开始' : '确认选择'}</button>`
          }
          </footer></section>`;
        break;
      }
      case 'controls': {
        const kit = inkKit(ink ? ink.kills : 0);
        const controls = ink ? [
          ['WASD / Shift', '移动 / 加速'], ['空格', '跃起'], ['左键', kit.attack],
          ['G', `${kit.skill} · ${kit.help}（冷却 ${kit.cooldown} 秒）`],
          ['Tab', '查看墨怪属性和技能'], ['F', '站在村庄祭坛上变更身份'],
          ...(!online ? [['E', '在已恢复的祭坛长按洗礼']] : []),
          ...CONTROLS.filter(([key]) => ['J', 'U', 'Esc / P', 'F3'].includes(key!)),
        ] : CONTROLS;
        body = `<h2>${ink ? '墨怪操作' : '操作说明'}</h2><table class="controls">${controls.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>
          <button data-a="back">返回</button>`;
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

  private filteredCharacters() {
    return CHARACTERS.filter((c) => !this.characterPack || playerPack(c.key) === this.characterPack);
  }

  private filteredResidents(): readonly ResidentModel[] {
    if (!this.residentPack) return RESIDENT_MODELS;
    return RESIDENT_MODELS.filter(
      (key) => (key.includes('/') ? key.split('/')[0] : 'kaykit') === this.residentPack,
    );
  }

  private bind(): void {
    const body = this.root.querySelector<HTMLElement>('.menu-body')!;
    body.querySelectorAll<HTMLFormElement>('[data-join-action]').forEach((form) => {
      form.onsubmit = (event) => {
        event.preventDefault();
        this.act(form.dataset.joinAction!);
      };
    });
    body.querySelectorAll<HTMLButtonElement>('button[data-a]').forEach((b) => {
      b.onclick = () => this.act(b.dataset.a!);
    });
    const edit = (look: Partial<Look>): void => {
      this.draft.look = { ...this.draft.look, ...look };
      this.actions.preview(this.draft.look);
      void this.render();
    };
    const selectCharacter = (key: Look['character']) => {
      const look = defaultLook(key);
      edit({ character: key, accent: this.accentPicked ? this.draft.look.accent : look.accent });
    };
    const playerFilter = body.querySelector<HTMLSelectElement>('[data-character-pack]');
    if (playerFilter)
      playerFilter.onchange = () => {
        this.characterPack = playerFilter.value;
        body.querySelector('.chars')!.scrollTop = 0;
        if (this.characterPack && playerPack(this.draft.look.character) !== this.characterPack)
          selectCharacter(this.filteredCharacters()[0]!.key);
        else void this.render();
        body.querySelector('.chars .on')?.scrollIntoView({ block: 'nearest' });
      };
    const pack = body.querySelector<HTMLSelectElement>('[data-resident-pack]');
    if (pack)
      pack.onchange = () => {
        this.residentPack = pack.value;
        this.villagerPreview = this.filteredResidents()[0]!;
        body.querySelector('.chars')!.scrollTop = 0;
        this.actions.previewVillager?.(this.villagerPreview);
        void this.render();
      };
    body.querySelectorAll<HTMLButtonElement>('[data-villager]').forEach((button) => {
      button.onclick = () => {
        this.villagerPreview = button.dataset.villager as ResidentModel;
        this.actions.previewVillager?.(this.villagerPreview);
        void this.render();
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
      case 'villager-preview':
        this.residentPack = '';
        this.villagerPreview = 'rogue';
        this.actions.previewVillager?.(this.villagerPreview);
        void this.render();
        break;
      case 'player-preview':
        this.villagerPreview = null;
        this.actions.preview(this.draft.look);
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
