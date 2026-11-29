import { humanMelt, InkTransition, localInk, monsterSize, startNpcInk } from '@/systems/figures/ink-transition';
import { PlayerFigures } from '@/systems/figures/player-figure';
import { defaultLook, type Look } from '@/content/characters';
import { inkForm } from '@/world/infection';
import * as THREE from 'three';
import { ENEMIES } from '@/content/enemies';
import { TUNING } from '@/content/tuning';
import { makeInkMaterial, shared } from '@/engine/render/ink-material';
import type { GameContext, GameScene, System } from '@/game/types';
import { areaKey, inInfectionArea, type InkSite } from '@/world/infection';
import { MonsterFigures } from './monster-figure';
import { MonsterGroup } from './monsters';
import { npcBattles, type NpcEnemy } from './npc-combat';

interface AreaColour {
  site: InkSite;
  from: number;
  target: number;
  since: number;
}

function inkCoverage(area: AreaColour, time: number): number {
  const t = THREE.MathUtils.smoothstep(time - area.since, 0, 3.5);
  return THREE.MathUtils.lerp(area.from, area.target, t);
}

export class InfectionSystem implements System {
  readonly id = 'infection';
  private scene?: GameScene;
  private readonly root = new THREE.Group();
  private readonly material = makeInkMaterial();
  private group?: MonsterGroup;
  private avatar?: MonsterFigures;
  private foe?: NpcEnemy;
  private readonly spawned = new Set<string>();
  private readonly pending = new Map<string, { person: string; site: InkSite; at: number }>();
  private swing = 0;
  private attackAge = -1;
  private struck = false;
  private hitstop = 0;
  private hurt = 0;
  private readonly releaseHurt: () => void;
  private walk = 0;
  private refresh = 0;
  private readonly areaColours = new Map<string, AreaColour>();
  private visibleAreas: AreaColour[] = [];
  private colourTime = 0;
  private readonly release: () => void;

  private human?: PlayerFigures;
  private humanMaterial?: THREE.ShaderMaterial;
  private readonly transition: InkTransition;
  constructor(private readonly ctx: GameContext, private readonly getLook: () => Look = () => defaultLook('courier')) {
    this.transition = new InkTransition(!!ctx.combat.infected);
    this.releaseHurt = ctx.events.on('player:hurt', ({ amount }) => {
      if (ctx.combat.infected && amount > 0) this.hurt = 0.24;
    });
    for (const [id, site] of ctx.state.inkAreas)
      this.areaColours.set(id, { site, from: 1, target: 1, since: 0 });
    localInk.set(ctx, this.transition);
    this.release = ctx.events.on('patch:applied', ({ patch, remote }) => {
      if (patch.kind === 'infectNpc' && !this.spawned.has(patch.person)) {
        startNpcInk(ctx, patch.person);
        this.refresh = 0;
      }
      if (patch.kind === 'defeatInfected') {
        this.group?.dismiss(patch.person);
        this.spawned.delete(patch.person);
        this.refresh = 0;
      }
      if (patch.kind === 'overrun') this.refresh = 0;
      if (remote) return;
      const person = patch.kind === 'infectNpc' ? patch.person : 'player';
      const site =
        patch.kind === 'infectNpc'
          ? patch.site
          : patch.kind === 'death' && patch.inkMonster
            ? ctx.state.infectedAt
            : null;
      if (site) this.pending.set(areaKey(site), { person, site, at: ctx.state.clock + 0.55 });
      if (site || patch.kind === 'overrun') this.refresh = 0;
    });
  }

  private checkPopulation(): void {
    const { state, player, scenes } = this.ctx;
    const scene = scenes.active,
      battles = npcBattles(this.ctx);
    for (const [key, event] of this.pending) {
      if (event.at > state.clock) continue;
      this.pending.delete(key);
      const { site, person } = event;
      if (state.inkAreas.has(key) || state.infectedPeople.get(person)?.defeated) continue;
      if (!state.infectedAt && inInfectionArea(site, player.position)) continue;
      if (
        Array.from(battles.people).some(
          (p) => p.alive && p.physics === scene.physics && inInfectionArea(site, p.position),
        )
      )
        continue;
      if (Array.from(battles.census).some((hasHealthy) => hasHealthy(scene.physics, site.x, site.z)))
        continue;
      if (this.ctx.apply({ kind: 'overrun', person, site }).ok && !this.ctx.net)
        this.ctx.events.emit('toast', { text: '这一带的人都被感染了，土地正在褪色', seconds: 5 });
    }
  }

  private syncScene(): void {
    const { state, player, scenes } = this.ctx;
    const scene = scenes.active;
    const near = (p: InkSite) => Math.hypot(p.x - player.position.x, p.z - player.position.z) < 105;
    const present = new Set<string>();
    if (!this.ctx.arena?.inside)
      for (const [id, site] of state.infectedPeople) {
        if (site.defeated || !near(site)) continue;
        present.add(id);
        if (this.group?.has(id)) continue;
        this.group ??= new MonsterGroup(this.ctx, scene.physics, this.root, this.material);
        this.group.spawn(0, new THREE.Vector3(site.x, site.y, site.z), {
          tag: 'infected',
          key: id,
          onDefeat: () => this.ctx.apply({ kind: 'defeatInfected', person: id }),
        });
        this.spawned.add(id);
      }
    for (const id of this.spawned)
      if (!present.has(id)) {
        this.group?.dismiss(id);
        this.spawned.delete(id);
      }
    for (const [id, site] of state.inkAreas)
      if (!this.areaColours.has(id))
        this.areaColours.set(id, { site, from: 0, target: 1, since: this.colourTime });
    for (const [id, area] of this.areaColours) {
      const target = state.inkAreas.has(id) ? 1 : 0;
      if (target !== area.target) {
        area.from = inkCoverage(area, this.colourTime);
        area.since = this.colourTime;
        area.target = target;
      } else if (!target && inkCoverage(area, this.colourTime) === 0) this.areaColours.delete(id);
    }
    this.visibleAreas = [...this.areaColours.values()]
      .sort(
        (a, b) =>
          Math.hypot(a.site.x - player.position.x, a.site.z - player.position.z) -
          Math.hypot(b.site.x - player.position.x, b.site.z - player.position.z),
      )
      .slice(0, shared.uInkAreas.value.length);
    shared.uInkAreaCount.value = this.ctx.arena?.inside ? 0 : this.visibleAreas.length;
    this.visibleAreas.forEach(({ site }, i) => shared.uInkAreas.value[i]!.set(site.x, site.z));
  }

  private reset(): void {
    this.resetAttack();
    if (this.foe) npcBattles(this.ctx).enemies.delete(this.foe);
    this.foe = undefined;
    this.avatar?.dispose();
    this.avatar = undefined;
    this.group?.dispose();
    this.group = undefined;
    this.spawned.clear();
    shared.uInkAreaCount.value = 0;
  }

  private resetAttack(): void {
    this.swing = this.hitstop = this.hurt = 0;
    this.attackAge = -1;
    this.struck = false;
  }

  private attackEvent(stage: 'windup' | 'swing', form: (typeof ENEMIES)[number]): void {
    const { player } = this.ctx;
    this.ctx.events.emit('ink:attack', {
      at: { x: player.position.x, y: player.position.y + Math.min(1.2, form.height * 0.65), z: player.position.z },
      yaw: player.yaw, color: form.eyes, size: form.key === 'giant' ? 1.35 : 1, stage,
    });
  }

  private strike(form: (typeof ENEMIES)[number]): void {
    const { player, scenes } = this.ctx;
    const battles = npcBattles(this.ctx);
    this.attackEvent('swing', form);
    let best = 2.2;
    let victim;
    for (const p of battles.people) {
      if (!p.alive || p.physics !== scenes.active.physics) continue;
      const dx = p.position.x - player.position.x;
      const dz = p.position.z - player.position.z;
      const d = player.position.distanceTo(p.position);
      if (d < best && dx * player.forward.x + dz * player.forward.z >= 0 &&
          battles.visible(scenes.active.physics, player.position, p.position)) {
        best = d;
        victim = p;
      }
    }
    // Sending inkTouch is not confirmation of a hit. Keep the existing peer priority.
    if (this.ctx.net?.touchInkPeer(false, best) || !victim) return;
    const before = victim.hp;
    victim.damage(form.attack.damage, this.foe);
    const dealt = before - victim.hp;
    if (dealt <= 0) return;
    const result = !victim.alive ? 'down' : dealt < form.attack.damage - 0.001 ? 'blocked' : 'hit';
    this.hitstop = TUNING.combat.feel.inkAttack.hitstop;
    this.ctx.events.emit('ink:impact', {
      at: { x: victim.position.x, y: victim.position.y + 1.1, z: victim.position.z }, result,
    });
  }

  update(dt: number): void {
    const { player, combat, scenes, state } = this.ctx,
      scene = scenes.active;
    if (scene !== this.scene) {
      // Crossing a town edge shares the same physics world. Preserve HP and attacks,
      // and keep the figures under a system-owned root even if a town is unloaded.
      if (scene.physics !== this.scene?.physics) this.reset();
      (this.ctx.renderer?.scene ?? scene.root).add(this.root);
      this.scene = scene;
      this.refresh = 0;
    }
    this.checkPopulation();
    this.refresh -= dt;
    if (this.refresh <= 0) {
      this.refresh = 0.45;
      this.syncScene();
    }
    this.visibleAreas.forEach((area, i) => {
      shared.uInkAreaStrength.value[i] = inkCoverage(area, this.colourTime);
    });
    this.colourTime += dt;
    if (!this.ctx.arena?.inside) this.group?.update(dt);
    const infected = !!combat.infected;
    const morph = this.transition;
    if (this.ctx.arena?.inside) morph.amount = 0;
    else morph.step(infected, dt);
    if (state.infectedAt) morph.kills = state.infectedAt.kills ?? 0;
    const form = ENEMIES[inkForm(morph.kills)];
    const melt = humanMelt(morph.amount);
    if (morph.changing && melt < 1 && !this.human) {
      this.humanMaterial = makeInkMaterial({ cloth: true });
      this.humanMaterial.defines.LOCAL_TRANSFORM_BODY = '';
      this.human = new PlayerFigures(this.root, this.humanMaterial);
    }
    this.human?.begin();
    if (morph.changing && melt < 1)
      this.human?.draw(this.getLook(), { x: player.position.x, y: player.position.y, z: player.position.z,
        yaw: player.yaw, pitch: 0, walk: this.walk, stride: 0, glide: false, air: false,
        hurt: 0, dying: melt, t: state.clock });
    this.human?.end();
    this.avatar?.begin();
    if (combat.infected && combat.alive && !this.ctx.arena?.inside) {
      const battles = npcBattles(this.ctx);
      if (!this.foe) {
        this.foe = {
          position: player.position,
          radius: 0.45,
          physics: scene.physics,
          alive: () => !!combat.infected && combat.alive,
          damage: (amount, from) => combat.damagePlayer(amount, from, { melee: true }),
        };
        battles.enemies.add(this.foe);
      }
      const feel = TUNING.combat.feel.inkAttack;
      this.swing = Math.max(0, this.swing - dt);
      this.hurt = Math.max(0, this.hurt - dt);
      if (this.attackAge >= 0) {
        const poseDt = Math.max(0, dt - this.hitstop);
        this.hitstop = Math.max(0, this.hitstop - dt);
        this.attackAge += poseDt;
        const contact = feel.animation * (form.attack.kind === 'lunge' ? feel.lungeContact : feel.slamContact);
        if (!this.struck && this.attackAge >= contact) {
          this.struck = true;
          this.strike(form);
          if (this.hitstop > 0) this.attackAge = contact;
        }
        if (this.attackAge >= feel.animation) this.attackAge = -1;
      }
      if (this.swing === 0 && this.ctx.input.held('use')) {
        this.swing = feel.cycle;
        this.attackAge = 0;
        this.struck = false;
        this.hitstop = 0;
        this.attackEvent('windup', form);
      }
    } else {
      if (this.foe) npcBattles(this.ctx).enemies.delete(this.foe);
      this.foe = undefined;
      this.resetAttack();
    }
    const emergence = monsterSize(morph.amount);
    if (emergence > 0 && (combat.alive || morph.changing)) {
      if (!this.avatar) {
        this.avatar = new MonsterFigures(this.root, this.material);
        this.avatar.begin();
      }
      this.walk += player.speed * dt * 2.5;
      const { x, y, z } = player.position;
      this.avatar.draw(form, {
        x,
        y,
        z,
        yaw: player.yaw,
        walk: this.walk,
        stride: Math.min(1, player.speed / 3),
        t: state.clock,
        air: !player.grounded,
        attack: this.attackAge < 0 ? -1 : this.attackAge / TUNING.combat.feel.inkAttack.animation,
        hurt: this.hurt / 0.24,
        flash: this.hurt > 0.16,
        dying: -1,
        colors: [form.eyes], emergence, washing: !infected,
      });
    }
    this.avatar?.end();
  }
  dispose(): void {
    localInk.delete(this.ctx);
    this.human?.dispose();
    this.humanMaterial?.dispose();
    this.release();
    this.releaseHurt();
    this.reset();
    this.root.removeFromParent();
    this.material.dispose();
  }
}
