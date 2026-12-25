import { heroCombatKey, humanPlayerModel } from '@/content/player-model-roster';
import { ROLE_ATTACKS, heroProfession, roleControlEntries, roleMove } from '@/content/role-combat';
// Tab opens the character panel: level, experience, and attribute points to spend with 1–4.
// While open it takes the number keys, so the tool belt does not switch.
import { ATTRIBUTES } from '@/content/progression';
import { wildernessPlaceAt } from '@/world/wilderness/place-names';
import { INK_ART, inkMultiplier, INK_WINDUP, INK_GAP, isSpirit } from '@/content/ink-pattern';
import { inkStats } from '@/content/ink-player';
import { inkControls } from '@/content/ink-controls';
import { localInk } from '@/systems/figures/ink-transition';
import { STARTING_INK_MODEL, INK_AVATARS } from '@/content/wild-models';
import { inkLevel, infectionCount, inkStrength } from '@/world/infection';
import type { GameContext, System } from '@/game/types';
import { levelProgress, stats } from '@/world/progression';
import { TUNING } from '@/content/tuning';
import { CONTINENTS } from '@/world/planet/geography';
import { REALMS } from '@/systems/dungeon/dungeons';
import { loadInkCaptures, loadRealmProgress } from './hints';

const SLOTS = ['slot1', 'slot2', 'slot3', 'slot4'] as const;
const CONTINENT_GOAL = 3;

/** Render concise continent & realm progress tables for the Tab character panel. */
export function journeySections(ctx: GameContext): string {
  const { state, player, wilderness } = ctx;
  const ink = !!state.infectedAt;
  const planet = wilderness.planet;
  const currentRegion = planet?.region(player.position.x, player.position.z)?.name;
  const worldKey = `${state.id}:${state.seed}`;
  const counts = new Map<string, number>();
  if (planet) {
    const cellSize = TUNING.world.chunkSize;
    if (ink) {
      for (const id of loadInkCaptures(worldKey)) {
        const saved = state.cities.get(id);
        if (saved && (saved.completed || saved.peaceful)) continue;
        const m = /^c(-?\d+)_(-?\d+)$/.exec(id);
        if (!m) continue;
        const name = planet.region((Number(m[1]) + 0.5) * cellSize, (Number(m[2]) + 0.5) * cellSize)?.name;
        if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    } else {
      for (const [id, saved] of state.cities) {
        if (!saved.completed) continue;
        const m = /^c(-?\d+)_(-?\d+)$/.exec(id);
        if (!m) continue;
        const name = planet.region((Number(m[1]) + 0.5) * cellSize, (Number(m[2]) + 0.5) * cellSize)?.name;
        if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
  }
  const contRows = CONTINENTS.map((c) => {
    const owned = counts.get(c.name) ?? 0;
    const here = c.name === currentRegion ? ' · 当前' : '';
    const status = owned >= CONTINENT_GOAL ? '已立稳' : owned > 0 ? '推进中' : '未立稳';
    return `<tr><td><b>${c.name}</b><span class="muted">${here}</span></td><td class="n">${owned} / ${CONTINENT_GOAL}</td><td class="muted">${status}</td></tr>`;
  }).join('');

  const realms = loadRealmProgress(worldKey);
  const realmRows = REALMS.map((r, i) => {
    const rec = realms[i];
    const relics = rec?.relics ?? 0;
    const rewarded = state.growth.milestones.includes(`realm:${i}:relics`);
    const status = rec?.cleared ? (rewarded ? '已通关 · 已领赏' : '已通关') : '未通关';
    return `<tr><td><b>${r.name}</b></td><td class="n">残忆 ${relics} / 3</td><td class="muted">${status}</td></tr>`;
  }).join('');

  const contTitle = ink ? '连通四洲 · 墨脉' : '连通四洲 · 祭坛';
  return `<section><h3>${contTitle}</h3><table aria-label="四洲进度">${contRows}</table></section>` +
    `<section><h3>访三境 <small>集齐残忆通关可领赏</small></h3><table aria-label="三境残忆">${realmRows}</table></section>`;
}

export class CharacterPanel implements System {
  readonly id = 'character-panel';
  open = false;
  private html = '';
  private readonly el: HTMLElement;

  constructor(
    private readonly ctx: GameContext,
    parent: HTMLElement,
  ) {
    this.el = document.createElement('div');
    this.el.className = 'character-panel';
    this.el.hidden = true;
    parent.append(this.el);
  }

  update(): void {
    const { input } = this.ctx;
    // in the arena Tab holds up the scoreboard instead (shell/arena-hud.ts)
    if (this.ctx.arena?.inside || (this.ctx.state.observing && input.pressed('goal'))) this.open = false;
    else if (input.consume('character')) this.open = !this.open;
    this.el.hidden = !this.open;
    if (!this.open) return;
    SLOTS.forEach((slot, i) => {
      if (this.ctx.state.observing || this.ctx.combat.infected || !input.consume(slot)) return;
      const attr = ATTRIBUTES[i];
      if (!attr) return;
      const r = this.ctx.apply({ kind: 'assign', attr: attr.key });
      if (!r.ok) this.ctx.events.emit('toast', { text: r.reason, seconds: 1.5 });
    });
    this.render();
  }

  private render(): void {
    const ink = this.ctx.state.infectedAt;
    if (this.ctx.combat.infected && ink) {
      const key = localInk.get(this.ctx)?.model ?? STARTING_INK_MODEL;
      const form = INK_AVATARS.find(m => m.key === key)!;
      const s = inkStats(ink, key);
      const attack = ROLE_ATTACKS[form.key];
      const pattern = localInk.get(this.ctx)?.pattern;
      const count = pattern?.pending?.field.marks.length ?? pattern?.marks.length ?? 0;
      const art = isSpirit(key) && INK_ART[key];
      const html = `<header><h2>${form.name} · 玄墨属性</h2>
          <p class="level"><b>Lv ${inkLevel(ink.kills)}</b><span>进化击败数 ${ink.kills ?? 0} · 已同化 ${infectionCount(ink)} 人 · 同化加成 ${inkStrength(ink)} 层</span></p></header>
        <div class="sheet"><section>
          <dl><div><dt>体魄</dt><dd>${Math.ceil(this.ctx.combat.hp)} / ${s.maxHp}</dd></div>
            <div><dt>普攻伤害</dt><dd>${s.damage}</dd></div>
            <div><dt>护心减伤</dt><dd>${Math.round((1 - s.damageFactor) * 100)}%</dd></div></dl>
          <h3>形态动作 <small>${attack.name} · ${attack.range} 米 · ${attack.interval} 秒</small></h3>
          <table>${inkControls(key).map(([button, act]) => `<tr><td><kbd>${button}</kbd></td><td>${act}</td></tr>`).join('')}</table>
          <p class="muted">同化村民可提升生命、攻击和减伤</p>
        </section><section>
        ${art ? `<h3><kbd>G</kbd> ${art.name} <small>${art.mark} ${count}/3</small></h3>
          <p>${art.tip}</p><p>标记间距小于 ${INK_GAP} 米时会替换旧标记。按 G 后 ${INK_WINDUP} 秒生效，离地会中断。</p>
          <p>一至三处标记的伤害 ${[1,2,3].map(n => Math.round(s.damage * inkMultiplier(n) * 10) / 10).join(' / ')} · 同一目标只结算一次</p>` : ''}
        </section>${journeySections(this.ctx)}</div><footer><kbd>Tab</kbd> 关闭</footer>`;
      this.show(html, true);
      return;
    }
    const state = this.ctx.state;
    const g = state.growth;
    const lp = levelProgress(g.xp);
    const s = stats(g);
    const value = { health: `${this.ctx.combat.maxHp}`, weapon: `${s.weapon}%`, skill: `${s.skill}%`, armor: `${s.armor}` };
    const look = this.ctx.player.currentLook;
    const role = look && humanPlayerModel(look.character);
    const key = look && role && heroCombatKey(look);
    const profession = key && heroProfession(key);
    const moves = key && ([undefined, 'follow', 'heavy'] as const).map((variant, i) => {
      const move = roleMove(key, variant);
      return move ? `<tr><td class="muted">${['起手', '连击', '蓄力'][i]}</td><td><b>${move.name}</b></td>
        <td class="n">${Math.round(move.damage * s.weapon / 100)} 伤害</td><td>${move.range} 米</td><td>${move.interval} 秒</td></tr>` : '';
    }).join('');
    const rows = ATTRIBUTES.map(
      (a, i) =>
        `<tr><td><kbd>${i + 1}</kbd></td><td><b>${a.name}</b></td><td class="n">${value[a.key]}</td><td class="muted">每点 +${a.per} · ${a.help}</td></tr>`,
    ).join('');
    const pos = this.ctx.player.position;
    const region = this.ctx.wilderness.planet?.region(pos.x, pos.z);
    const specialty: Readonly<Record<string, string>> = {
      洄禾: '花田 · 芦苇丛 · 河谷淡水鱼',
      枕岚: '高山雪莲 · 矿脉 · 云端温泉',
      落灯: '珊瑚滩 · 扇贝滩 · 远海海鱼',
      赭泉: '赭石岩 · 绿洲芦苇 · 荒漠遗迹',
    };
    const restoredCities = Array.from(state.cities.values()).filter((c) => c.completed).length;
    const wildPlace = wildernessPlaceAt(this.ctx.wilderness, pos.x, pos.z);
    const where = region
      ? `${wildPlace.name}（${region.landscape}）`
      : wildPlace.name;
    const level = state.observing ? '' : `<p class="level" style="--xp:${lp.need ? Math.round(lp.into / lp.need * 100) : 100}%">
      <b>Lv ${lp.level}</b><i></i><span>${lp.need ? `经验 ${lp.into} / ${lp.need}` : '满级'}</span></p>`;
    const growth = state.observing
      ? '<h3>旅人</h3><p>按 J 选择身份，也可前往村庄祭坛或野外墨泉接受洗礼。</p>'
      : `<h3>属性</h3>
        ${g.points > 0 ? `<p class="points"><b>有 ${g.points} 个属性点</b>：按 1–4 分配</p>` : ''}
        <table>${rows}</table>
        ${g.points > 0 ? '' : '<p class="muted">探索和修好祭坛可获得属性点</p>'}`;
    const job = state.observing ? '' : `${role && profession
      ? `<h3>${role.name} · ${profession.name} <small>${profession.weapon} · ${profession.specialty}</small></h3>
        <table aria-label="职业招式">${moves}</table>` : ''}
      ${key ? roleControlEntries(key).map(([keys, name, detail]) => `<p><b>${keys}</b> · ${detail ?? name}</p>`).join('') : ''}`;
    const html = `<header><h2>旅人 · 弥澜行记</h2>${level}</header>
      <div class="sheet"><section>${growth}</section><section>${job}</section>
      <section>
        <h3>弥澜风物志</h3>
        <table>
          <tr><td class="muted">所在之地</td><td>${where}</td></tr>
          ${region ? `<tr><td class="muted">大洲风物</td><td>${specialty[region.name] ?? ''}</td></tr>` : ''}
        </table>
      </section><section>
        <h3>走过的路</h3>
        <dl>
          <div><dt>重修祭坛的村庄</dt><dd>${restoredCities}</dd></div>
          <div><dt>变清的墨泉</dt><dd>${state.cleansed.size}</dd></div>
          <div><dt>踏访遗迹</dt><dd>${state.discovered.length}</dd></div>
        </dl>
      </section>${journeySections(this.ctx)}</div>
      <footer><kbd>Tab</kbd> 关闭</footer>`;
    this.show(html, false);
  }

  /** Compare with what was written: the browser gives markup back in its own spelling. */
  private show(html: string, inked: boolean): void {
    if (this.html === html) return;
    this.html = html;
    this.el.innerHTML = html;
    this.el.classList.toggle('inked', inked);
  }

  dispose(): void {
    this.el.remove();
  }
}
