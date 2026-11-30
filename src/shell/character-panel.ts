// Tab opens the character panel: level, experience, and attribute points to spend with 1–4.
// While open it takes the number keys, so the tool belt does not switch.
import { ATTRIBUTES } from '@/content/progression';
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
      if (!input.consume(slot)) return;
      if (this.ctx.combat.infected) return;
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
      const html = `<h2>${form.name} · 墨怪属性</h2>
        <p>等级 ${inkLevel(ink.kills)} · 已感染 ${infectionCount(ink)} 人 · 强化 ${inkStrength(ink)} 层</p>
        <table><tr><td>生命</td><td>${Math.ceil(this.ctx.combat.hp)} / ${s.maxHp}</td></tr>
        <tr><td>攻击力</td><td>${s.damage}</td></tr>
        <tr><td>减伤</td><td>${Math.round((1 - s.damageFactor) * 100)}%</td></tr></table>
        <h3>墨怪技能</h3><p>左键 · ${kit.attack}</p>
        <p>G · ${kit.skill}：${kit.help}（冷却 ${kit.cooldown} 秒）</p>
        <p>进化击败数 ${ink.kills ?? 0}</p>
        ${INK_MOVES.map((move, i) => `<p>${i + 1} · ${move.name}（${(ink.kills ?? 0) >= move.kills ? '已学会，冷却 ' + move.cooldown + ' 秒' : '击败 ' + move.kills + ' 个目标解锁'}）</p>`).join('')}
        <p class="muted">感染村民提升生命、攻击和减伤 · Tab 关闭</p>`;
      if (this.el.innerHTML !== html) this.el.innerHTML = html;
      return;
    }
    const g = this.ctx.state.growth;
    const lp = levelProgress(g.xp);
    const s = stats(g);
    const value = { health: `${s.maxHp}`, weapon: `${s.weapon}%`, skill: `${s.skill}%`, armor: `${s.armor}` };
    const rows = ATTRIBUTES.map(
      (a, i) =>
        `<tr><td>${i + 1}</td><td>${a.name}</td><td>${value[a.key]}</td><td class="muted">+${a.per} / 点 · ${a.help}</td></tr>`,
    ).join('');
    const html = `<h2>角色</h2>
      <p>等级 ${lp.level}${lp.need ? ` · 经验 ${lp.into} / ${lp.need}` : ' · 满级'}</p>
      <p>${g.points > 0 ? `<b>有 ${g.points} 个属性点</b>：按 1–4 分配` : '没有可分配的属性点（完成里程碑获得）'}</p>
      <table>${rows}</table>
      <p class="muted">Tab 关闭</p>`;
    if (this.el.innerHTML !== html) this.el.innerHTML = html;
  }

  dispose(): void {
    this.el.remove();
  }
}
