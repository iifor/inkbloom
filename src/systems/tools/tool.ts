// Tools replace fixed classes: the player carries a belt of tools and switches freely.
// To add a tool (weapon, glider, marker...), implement Tool and add it to the belt in the mode.
import type { Action } from '@/content/bindings';
import { localInk } from '@/systems/figures/ink-transition';
import type { GameContext, System } from '@/game/types';
import type { HeldItem } from '@/world/net/protocol';

export interface ToolHud {
  /** Short lines shown under the slot bar. */
  readonly lines: readonly string[];
  /** 0..1 progress of the current action, or null for none. */
  readonly progress: number | null;
}

/** What the player has in hand, as other players see it (systems/net sends it on). */
export interface InHand {
  readonly item: HeldItem | null;
  /** Sighting down a gun. */
  readonly aiming: boolean;
}

const EMPTY: InHand = { item: null, aiming: false };

export interface Tool {
  readonly id: string;
  readonly name: string;
  readonly shortcut?: Action;
  readonly secondShortcut?: Action;
  /** Runs every frame while the tool is held. */
  update(dt: number): void;
  /** Runs every frame for every tool, held or not (projectiles, cooldowns). */
  tick?(dt: number): void;
  hud(): ToolHud;
  onEquip?(): void;
  onUnequip?(): void;
  /** What it shows in hand; absent for a tool that shows nothing (the ink marker). */
  inHand?(): InHand;
  dispose?(): void;
}

const SLOT_ACTIONS = ['slot1', 'slot2', 'slot3', 'slot4'] as const;

export class ToolBelt implements System {
  readonly id = 'tools';
  index = 0;
  private stowed = false;
  /** The slot in hand on going into the arena, to come back to; null outside it. */
  private outside: number | null = null;

  constructor(
    private readonly ctx: GameContext,
    readonly tools: Tool[],
  ) {
    this.tools[0]?.onEquip?.();
  }

  get active(): Tool | undefined {
    return this.tools[this.index];
  }

  /** Movement modes and resting can put the tool away and free both hands. */
  inHand(): InHand {
    return (!this.stowed && this.active?.inHand?.()) || EMPTY;
  }

  select(i: number): void {
    if (i === this.index || !this.tools[i]) return;
    if (!this.stowed) this.active?.onUnequip?.();
    this.index = i;
    if (!this.stowed) this.active?.onEquip?.();
    if (this.active) this.ctx.events.emit('equip', { key: this.active.id });
  }

  /** Only the weapons count in the arena: have them in hand going in, and put back what was. */
  private followArena(): void {
    const inside = this.ctx.arena?.inside ?? false;
    if (inside === (this.outside !== null)) return;
    const was = this.outside;
    this.outside = inside ? this.index : null;
    this.select(was ?? this.tools.findIndex((t) => t.id === 'weapons'));
  }

  update(dt: number): void {
    const { player } = this.ctx;
    this.followArena();
    const stowed = this.ctx.state.observing ||
      this.ctx.combat.infected || localInk.get(this.ctx)?.changing ||
      player.waterMode === 'swimming' ||
      player.gliding ||
      player.flying || !!player.pilotBoat ||
      player.falling ||
      !!player.resting ||
      player.gettingUp === true;
    if (stowed !== this.stowed) {
      this.stowed = stowed;
      if (stowed) this.active?.onUnequip?.();
      else this.active?.onEquip?.();
    }
    SLOT_ACTIONS.forEach((a, i) => {
      if (!this.ctx.state.observing && !this.ctx.combat.infected && this.ctx.input.pressed(a)) this.select(i);
    });
    if (!this.stowed && this.ctx.combat.alive && player.grounded && !this.ctx.arena?.inside) {
      const index = this.tools.findIndex(tool => (tool.shortcut && this.ctx.input.pressed(tool.shortcut)) || (tool.secondShortcut && this.ctx.input.pressed(tool.secondShortcut)));
      if (index >= 0) this.select(index);
    }
    for (const t of this.tools) t.tick?.(dt);
    if (!this.stowed) this.active?.update(dt);
  }

  dispose(): void {
    for (const tool of this.tools) tool.dispose?.();
  }
}
