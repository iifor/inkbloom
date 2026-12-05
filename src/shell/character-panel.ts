// Tab opens the character panel: level, experience, and attribute points to spend with 1–4.
// While open it takes the number keys, so the tool belt does not switch.
import { ATTRIBUTES } from '@/content/progression';
import { BRUSH_TIERS } from '@/content/brush-tiers';
import { PAINTABLE } from '@/content/palette';
import { wildernessPlaceAt } from '@/world/wilderness/place-names';
import { inkKit, inkStats } from '@/content/ink-player';
import { ENEMIES } from '@/content/enemies';
import { INK_MOVES, inkLevel, inkForm, infectionCount, inkStrength } from '@/world/infection';
import type { GameContext, System } from '@/game/types';
import { levelProgress, stats } from '@/world/progression';

const SLOTS = ['slot1', 'slot2', 'slot3', 'slot4'] as const;

export class CharacterPanel implements System {
  readonly id = 'character-panel';
  open = false;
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
    if (this.ctx.arena?.inside) this.open = false;
    else if (input.consume('character')) this.open = !this.open;
    this.el.hidden = !this.open;
    if (!this.open) return;
    SLOTS.forEach((slot, i) => {
      if (this.ctx.combat.infected || !input.consume(slot)) return;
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
      const form = ENEMIES[inkForm(ink.kills)];
      const kit = inkKit(ink.kills);
      const s = inkStats(ink);
      const html = `<h2>${form.name} · 玄墨属性</h2>
        <p>等级 ${inkLevel(ink.kills)} · 已浸染 ${infectionCount(ink)} 人 · 强化 ${inkStrength(ink)} 层</p>
        <table><tr><td>体魄</td><td>${Math.ceil(this.ctx.combat.hp)} / ${s.maxHp}</td></tr>
        <tr><td>锋芒</td><td>${s.damage}</td></tr>
        <tr><td>护心减伤</td><td>${Math.round((1 - s.damageFactor) * 100)}%</td></tr></table>
        <h3>玄墨技能</h3><p>左键 · ${kit.attack}</p>
        <p>G · ${kit.skill}：${kit.help}（冷却 ${kit.cooldown} 秒）</p>
        <p>进化击败数 ${ink.kills ?? 0}</p>
        ${INK_MOVES.map((move, i) => `<p>${i + 1} · ${move.name}（${(ink.kills ?? 0) >= move.kills ? '已学会，冷却 ' + move.cooldown + ' 秒' : '击败 ' + move.kills + ' 个目标解锁'}）</p>`).join('')}
        <p class="muted">感染村民提升生命、攻击和减伤 · Tab 关闭</p>`;
      if (this.el.innerHTML !== html) this.el.innerHTML = html;
      return;
    }
    const state = this.ctx.state;
    const g = state.growth;
    const lp = levelProgress(g.xp);
    const s = stats(g);
    const value = { health: `${s.maxHp}`, weapon: `${s.weapon}%`, skill: `${s.skill}%`, armor: `${s.armor}` };
    const rows = ATTRIBUTES.map(
      (a, i) =>
        `<tr><td>${i + 1}</td><td>${a.name}</td><td>${value[a.key]}</td><td class="muted">+${a.per} / 点 · ${a.help}</td></tr>`,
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
    const brushName = (BRUSH_TIERS[state.inventory.brushTier] ?? BRUSH_TIERS[0]).name;
    const wildPlace = wildernessPlaceAt(this.ctx.wilderness, pos.x, pos.z);
    const where = region
      ? `${wildPlace.name}（${region.landscape}）`
      : wildPlace.name;
    const html = `<h2>旅人 · 弥澜行记</h2>
      <p>等级 ${lp.level}${lp.need ? ` · 经验 ${lp.into} / ${lp.need}` : ' · 满级'} · 画笔：${brushName}</p>
      <p>${g.points > 0 ? `<b>有 ${g.points} 个属性点</b>：按 1–4 分配` : '暂无可分配属性点（探索与唤醒城池获得）'}</p>
      <table>${rows}</table>
      <h3>弥澜风物志</h3>
      <table>
        <tr><td>所在之地</td><td>${where}</td></tr>
        ${region ? `<tr><td>大洲风物</td><td class="muted">${specialty[region.name] ?? ''}</td></tr>` : ''}
        <tr><td>已唤回色彩</td><td>${state.unlocked.length} / ${PAINTABLE.length}</td></tr>
        <tr><td>唤醒城池</td><td>${restoredCities} 座</td></tr>
        <tr><td>净化墨井</td><td>${state.cleansed.size} 处</td></tr>
        <tr><td>踏访遗迹</td><td>${state.discovered.length} 处</td></tr>
        <tr><td>采集色源</td><td>${state.harvested.size} 处</td></tr>
      </table>
      <p class="muted">Tab 关闭</p>`;
    if (this.el.innerHTML !== html) this.el.innerHTML = html;
  }

  dispose(): void {
    this.el.remove();
  }
}
