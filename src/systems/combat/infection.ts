import { RecoveredTravellers } from './recovered-travellers';
import { InkPoolsView } from './ink-pools';
import { INK_FOREARM_LENGTH, inkPaw } from '@/systems/tools/viewmodels';

import { humanMelt, InkTransition, localInk, monsterSize, startNpcInk } from '@/systems/figures/ink-transition';
import { pathsOf } from '@/world/wilderness/paths';
import { PlayerFigures } from '@/systems/figures/player-figure';
import { swimPoseY } from '@/systems/figures/player-swim';
import { WATER_LEVEL } from '@/world/wilderness/water-level';
import { defaultLook, type Look } from '@/content/characters';
import { inkForm, inkLevel, INK_MOVES, INK_THROW_RANGE } from '@/world/infection';
import { inkKit, inkStats } from '@/content/ink-player';
import * as THREE from 'three';
import { ENEMIES, enemyIndex } from '@/content/enemies';
import { color } from '@/content/palette';
import type { WildModelKey } from '@/content/wild-models';
import { TUNING } from '@/content/tuning';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import { makeInkMaterial, shared, SHADOW_ONLY_LAYER } from '@/engine/render/ink-material';
import type { GameContext, GameScene, System } from '@/game/types';
import { areaKey, inInfectionArea, type InkSite } from '@/world/infection';
import { MonsterFigures } from './monster-figure';
import { MonsterGroup } from './monsters';
import { npcBattles, type NpcEnemy, type NpcFighter } from './npc-combat';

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
  private readonly recovered: RecoveredTravellers;
  private readonly pools = new InkPoolsView(this.root);
  private avatar?: MonsterFigures;
  private readonly avatarRoot = new THREE.Group();
  private paws?: THREE.Group;
  private readonly forearmDirection = new THREE.Vector3();
  private readonly forearmAxis = new THREE.Vector3(0, 0, 1);
  private foe?: NpcEnemy;
  private readonly spawned = new Set<string>();
  private readonly preparing = new Map<string, { site: InkSite; steps: Generator<void, void> | null }>();
  private readonly pending = new Map<string, { person: string; site: InkSite; at: number }>();
  private swing = 0;
  private boltCooldown = 0;
  private boltCastT = 0;
  private readonly bolts: { mesh: THREE.Mesh; dir: THREE.Vector3; remaining: number }[] = [];
  private readonly cooldowns = [0, 0, 0];
  private pellet?: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly flight = new THREE.Vector3();
  private readonly pelletOffset = new THREE.Vector3();
  private remaining = 0;
  private rolling = 0;
  private charging = 0;
  private readonly chargeStart = new THREE.Vector3();
  private attackAge = -1;
  private struck = false;
  private hitstop = 0;
  private hurt = 0;
  private readonly releaseHurt: () => void;
  private walk = 0;
  private raisedHands = 0;
  private refresh = 0;
  private readonly areaColours = new Map<string, AreaColour>();
  private visibleAreas: AreaColour[] = [];
  private colourTime = 0;
  private readonly release: () => void;

  private human?: PlayerFigures;
  private humanMaterial?: THREE.ShaderMaterial;
  private readonly transition: InkTransition;
  constructor(
    private readonly ctx: GameContext,
    private readonly getLook: () => Look = () => defaultLook('courier'),
    private readonly spectated = false,
    private readonly getInkModel: () => WildModelKey | undefined = () => undefined,
  ) {
    this.recovered = new RecoveredTravellers(ctx, this.root);
    this.root.add(this.avatarRoot);
    if (!spectated) {
      this.avatarRoot.name = 'ink-body-shadow';
      this.avatarRoot.addEventListener('childadded', ({ child }) =>
        child.traverse(part => part.layers.set(SHADOW_ONLY_LAYER)));
    }
    this.transition = new InkTransition(!!ctx.combat.infected, ctx.state.infectedAt?.kills);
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
      if (!state.observing && !state.infectedAt && inInfectionArea(site, player.position)) continue;
      if (
        Array.from(battles.people).some(
          (p) => p.alive && p.physics === scene.physics && inInfectionArea(site, p.position),
        )
      )
        continue;
      if (Array.from(battles.census).some((hasHealthy) => hasHealthy(scene.physics, site.x, site.z)))
        continue;
      if (!this.ctx.apply({ kind: 'overrun', person, site }).ok) continue;
      const town = person.startsWith('resident:') && this.ctx.wilderness?.townAt(site.x, site.z);
      if (town && this.ctx.apply({ kind: 'captureVillage', city: town.cityId, person }).ok)
        this.ctx.events.emit('toast', { text: '村庄中心失守，墨怪占领了村庄', seconds: 5 });
      else if (!this.ctx.net)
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
        // A saved infected traveller can arrive ahead of streamed terrain. Its first
        // foot/visibility query must not synchronously drain a cold road search.
        if (this.ctx.wilderness && scene.physics.ground) {
          let work = this.preparing.get(id);
          if (!work || work.site !== site) {
            work?.steps?.return();
            const reach = ENEMIES[0]!.aggro * 2.5 + TUNING.world.cellSize + 2;
            work = { site, steps: pathsOf(this.ctx.wilderness).prepareGround(
              site.x - reach, site.z - reach, site.x + reach, site.z + reach,
            ) };
            this.preparing.set(id, work);
          }
          if (work.steps) continue;
          this.preparing.delete(id);
        }
        this.group ??= new MonsterGroup(this.ctx, scene.physics, this.root, this.material);
        this.group.spawn(0, new THREE.Vector3(site.x, site.y, site.z), {
          tag: 'infected',
          key: id,
          onDefeat: (byNpc, { x, y, z }) => this.ctx.apply({ kind: 'defeatInfected', fall: { scene: site.scene, x, y, z }, ...(byNpc ? { npc: true as const } : {}), person: id, site: { scene: site.scene, x, y, z } }),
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

  /** Share preparation across frames; already present monsters keep fighting normally. */
  private prepareSpawns(): void {
    if (!this.preparing.size) return;
    const { state, player } = this.ctx;
    const until = performance.now() + 1.5;
    let remaining = 24;
    for (const [id, work] of this.preparing) {
      if (this.ctx.arena?.inside || state.infectedPeople.get(id) !== work.site ||
          state.infectedPeople.get(id)?.defeated ||
          Math.hypot(work.site.x - player.position.x, work.site.z - player.position.z) >= 105) {
        work.steps?.return();
        this.preparing.delete(id);
        continue;
      }
      while (work.steps && remaining > 0 && performance.now() < until) {
        remaining--;
        if (work.steps.next().done) {
          work.steps = null;
          this.refresh = 0;
        }
      }
    }
  }

  private reset(): void {
    this.resetAttack();
    if (this.foe) npcBattles(this.ctx).enemies.delete(this.foe);
    this.foe = undefined;
    this.avatar?.dispose();
    this.avatar = undefined;
    this.group?.dispose();
    this.group = undefined;
    this.recovered.dispose();
    this.spawned.clear();
    for (const work of this.preparing.values()) work.steps?.return();
    this.preparing.clear();
    shared.uInkAreaCount.value = 0;
  }

  private resetAttack(): void {
    this.cooldowns.fill(0);
    this.boltCooldown = 0;
    for (const b of this.bolts) {
      b.mesh.removeFromParent();
      b.mesh.geometry.dispose();
    }
    this.bolts.length = 0;
    this.rolling = this.charging = this.remaining = 0;
    if (this.pellet) this.pellet.visible = false;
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

  private updateInkBolts(dt: number): void {
    const { player, scenes, input, state } = this.ctx;
    this.boltCooldown = Math.max(0, this.boltCooldown - dt);
    this.boltCastT = Math.max(0, this.boltCastT - dt);
    const physics = scenes.active.physics;
    const battles = npcBattles(this.ctx);
    const damage = Math.max(10, Math.round(inkStats(state.infectedAt!).damage * 0.9));
    // Right-click fires rapid ranged ink bolts (55 m range, 0.34 s interval) so Ink players can duel archers & rifles.
    if (
      !player.resting &&
      !player.gettingUp &&
      this.boltCooldown === 0 &&
      input.held('alt') &&
      this.bolts.length < 6
    ) {
      this.boltCooldown = 0.34;
      this.boltCastT = 0.28;
      const g = new GeometryBuilder();
      const sphere = new THREE.SphereGeometry(0.11, 8, 6);
      g.meshSmooth(sphere, new THREE.Matrix4(), color('purple'), ALWAYS_COLOR);
      sphere.dispose();
      const mesh = new THREE.Mesh(g.build(), this.material);
      mesh.position.copy(player.eye).addScaledVector(player.forward, 0.65);
      mesh.position.y -= 0.14;
      this.root.add(mesh);
      this.bolts.push({ mesh, dir: player.forward.clone().normalize(), remaining: 55 });
      this.ctx.events.emit('player:attack', { seconds: 0.22 });
    }
    const offset = this.pelletOffset;
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const bolt = this.bolts[i]!;
      const origin = bolt.mesh.position;
      const step = Math.min(bolt.remaining, 46 * dt);
      const wall = physics.raycast(origin, bolt.dir, step);
      let nearest = wall?.dist ?? step;
      let victim: NpcFighter | undefined;
      for (const npc of battles.people) {
        if (!npc.alive || npc.physics !== physics) continue;
        offset.copy(npc.position).sub(origin).y += 0.95;
        const along = offset.dot(bolt.dir);
        const radialSq = offset.lengthSq() - along * along;
        if (radialSq > 0.55 ** 2) continue;
        const half = Math.sqrt(0.55 ** 2 - radialSq);
        const contact = Math.max(0, along - half);
        if (along + half < 0 || contact >= nearest) continue;
        nearest = contact;
        victim = npc;
      }
      origin.addScaledVector(bolt.dir, nearest);
      if (victim) {
        const before = victim.hp;
        victim.damage(damage, { ...this.foe!, thrown: true });
        if (before > victim.hp)
          this.ctx.events.emit('ink:impact', {
            at: victim.position.clone().add(new THREE.Vector3(0, 1, 0)),
            result: !victim.alive ? 'down' : before - victim.hp + 0.001 < damage ? 'blocked' : 'hit',
          });
      }
      bolt.remaining = victim || wall ? 0 : bolt.remaining - step;
      if (bolt.remaining <= 0) {
        bolt.mesh.removeFromParent();
        bolt.mesh.geometry.dispose();
        this.bolts.splice(i, 1);
      }
    }
  }

  private learnedMoves(dt: number, kills: number): void {
    this.updateInkBolts(dt);
    const { player, scenes, input, state } = this.ctx;
    if (!player.grounded || player.flying || player.gliding) {
      for (let i = 0; i < this.cooldowns.length; i++) this.cooldowns[i] = Math.max(0, this.cooldowns[i]! - dt);
      this.rolling = this.charging = this.remaining = 0;
      if (this.pellet) this.pellet.visible = false;
      return;
    }
    const physics = scenes.active.physics;
    const battles = npcBattles(this.ctx);
    const damage = inkStats(state.infectedAt!).damage;
    const impact = (target: NpcFighter, thrown: boolean) => {
      const before = target.hp;
      const amount = thrown ? damage : Math.round(damage * 1.5);
      target.damage(amount, thrown ? { ...this.foe!, thrown: true } : this.foe);
      if (before > target.hp) this.ctx.events.emit('ink:impact', { at: target.position.clone().add(new THREE.Vector3(0, 1, 0)),
        result: !target.alive ? 'down' : before - target.hp + 0.001 < amount ? 'blocked' : 'hit' });
    };
    for (const [i, move] of INK_MOVES.entries()) {
      this.cooldowns[i] = Math.max(0, this.cooldowns[i]! - dt);
      if (kills < move.kills || this.cooldowns[i] || player.resting || !input.consume(move.key)) continue;
      if (i > 0 && (!player.grounded || player.waterMode === 'swimming' || this.rolling || this.charging)) continue;
      this.cooldowns[i] = move.cooldown;
      if (i === 0) {
        if (!this.pellet) {
          const g = new GeometryBuilder();
          const sphere = new THREE.SphereGeometry(0.17, 10, 8);
          g.meshSmooth(sphere, new THREE.Matrix4(), color('ink'), ALWAYS_COLOR);
          sphere.dispose();
          this.pellet = new THREE.Mesh(g.build(), this.material);
          this.root.add(this.pellet);
        }
        this.pellet.position.copy(player.position).y += 0.95;
        this.flight.copy(player.forward).normalize();
        this.remaining = INK_THROW_RANGE;
        this.pellet.visible = true;
        this.boltCastT = 0.32;
        this.ctx.events.emit('player:attack', { seconds: TUNING.combat.feel.inkAttack.animation });
      } else if (i === 1) {
        this.rolling = 0.36;
        player.dash(player.forward, 5, this.rolling);
      } else {
        this.charging = 0.32;
        this.ctx.events.emit('player:attack', { seconds: this.charging });
        this.chargeStart.copy(player.position);
        player.dash(player.forward, 6, this.charging);
      }
    }
    this.rolling = Math.max(0, this.rolling - dt);
    if (this.charging > 0) {
      const path = new THREE.Line3(this.chargeStart, player.position);
      const point = new THREE.Vector3();
      for (const npc of battles.people) {
        if (!npc.alive || npc.physics !== physics) continue;
        if (this.chargeStart.distanceToSquared(player.position) > 0.00001)
          path.closestPointToPoint(npc.position, true, point);
        else point.copy(player.position);
        if (point.distanceTo(npc.position) > 1.45 || !battles.visible(physics, point, npc.position)) continue;
        impact(npc, false);
        this.charging = 0;
        break;
      }
      this.chargeStart.copy(player.position);
      this.charging = Math.max(0, this.charging - dt);
    }
    if (!this.pellet || this.remaining <= 0) return;
    const origin = this.pellet.position;
    const step = Math.min(this.remaining, 28 * dt);
    const wall = physics.raycast(origin, this.flight, step);
    let nearest = wall?.dist ?? step;
    let victim;
    const offset = this.pelletOffset;
    for (const npc of battles.people) {
      if (!npc.alive || npc.physics !== physics) continue;
      offset.copy(npc.position).sub(origin).y += 0.95;
      const along = offset.dot(this.flight);
      const radialSq = offset.lengthSq() - along * along;
      if (radialSq > 0.55 ** 2) continue;
      const half = Math.sqrt(0.55 ** 2 - radialSq);
      const contact = Math.max(0, along - half);
      if (along + half < 0 || contact >= nearest) continue;
      nearest = contact;
      victim = npc;
    }
    origin.addScaledVector(this.flight, nearest);
    if (victim || wall) {
      // Splash AOE (3.4 m radius) on ink-bomb impact so slot 1 feels like a true artillery burst.
      const hitPos = origin.clone();
      if (victim) impact(victim, true);
      for (const npc of battles.people) {
        if (!npc.alive || npc === victim || npc.physics !== physics) continue;
        if (npc.position.distanceTo(hitPos) <= 3.4) impact(npc, true);
      }
    }
    this.remaining = victim || wall ? 0 : this.remaining - step;
    this.pellet.visible = this.remaining > 0;
  }

  private strike(form: (typeof ENEMIES)[number]): void {
    const { player, scenes } = this.ctx;
    if (!player.grounded || player.flying || player.gliding) return;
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
    const damage = inkStats(this.ctx.state.infectedAt!).damage;
    victim.damage(damage, this.foe);
    const dealt = before - victim.hp;
    if (dealt <= 0) return;
    const result = !victim.alive ? 'down' : dealt < damage - 0.001 ? 'blocked' : 'hit';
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
    this.recovered.update(dt);
    this.pools.update(this.ctx);
    this.checkPopulation();
    this.refresh -= dt;
    if (this.refresh <= 0) {
      this.refresh = 0.45;
      this.syncScene();
      this.recovered.sync();
    }
    this.prepareSpawns();
    this.visibleAreas.forEach((area, i) => {
      shared.uInkAreaStrength.value[i] = inkCoverage(area, this.colourTime);
    });
    this.colourTime += dt;
    if (!this.ctx.arena?.inside) this.group?.update(dt);
    const infected = !!combat.infected;
    const morph = this.transition;
    if (this.ctx.arena?.inside) morph.amount = 0;
    else morph.step(infected, dt);
    if (state.infectedAt) {
      const kills = state.infectedAt.kills ?? 0;
      for (const [i, move] of INK_MOVES.entries())
        if (morph.kills < move.kills && kills >= move.kills)
          this.ctx.events.emit('toast', { text: `已学会${move.name}，按 ${i + 1} 使用`, seconds: 3 });
      morph.kills = kills;
    } else if (!morph.amount) morph.kills = 0;
    morph.grow(morph.kills, dt);
    const form = ENEMIES[inkForm(morph.kills)];
    const melt = humanMelt(morph.amount);
    const showHuman = this.spectated && (state.observing || (morph.changing && melt < 1));
    const swim = player.waterMode === 'swimming';
    if (showHuman && swim) this.walk += dt * TUNING.player.swimStrokeRate;
    else if (state.observing) this.walk += player.speed * dt * 2.5;
    if (showHuman && !this.human) {
      this.humanMaterial = makeInkMaterial({ cloth: true });
      this.humanMaterial.defines.LOCAL_TRANSFORM_BODY = '';
      this.human = new PlayerFigures(this.root, this.humanMaterial);
    }
    this.human?.begin();
    if (showHuman && this.human) {
      const rig = this.human.draw(this.getLook(), { x: player.position.x, y: swimPoseY(player.position.y, swim), z: player.position.z,
        yaw: player.walkYaw, pitch: swim ? player.pitch : 0, walk: this.walk, swim,
        stride: state.observing && !swim ? Math.min(1, player.speed / 3) : 0, glide: player.gliding, air: !player.grounded && !swim,
        hurt: 0, dying: state.observing ? -1 : melt, t: state.clock });
      if (state.observing && swim) {
        for (const [side, palm] of [rig.palmL, rig.palmR].entries()) {
          const bit = 1 << side;
          const elements = palm.matrixWorld.elements;
          if (elements[13] > WATER_LEVEL + 0.02) this.raisedHands |= bit;
          else if ((this.raisedHands & bit) && elements[13] <= WATER_LEVEL) {
            this.raisedHands &= ~bit;
            this.ctx.events.emit('player:stroke', {
              hands: [{ x: elements[12], y: WATER_LEVEL, z: elements[14] }],
              power: Math.min(1, player.speed / TUNING.player.swimSpeed),
            });
          }
        }
      }
    }
    if (!state.observing || !swim) this.raisedHands = 0;
    this.human?.end();
    this.avatar?.begin();
    if (combat.infected && combat.alive && !this.ctx.arena?.inside) {
      const battles = npcBattles(this.ctx);
      if (!this.foe) {
        this.foe = {
          localPlayer: true,
          get elite() { return inkLevel(morph.kills) === 3; },
          position: player.position,
          radius: 0.45,
          physics: scene.physics,
          alive: () => !!combat.infected && combat.alive,
          damage: (amount, from) => combat.damagePlayer(amount, from, { melee: true }),
        };
        battles.enemies.add(this.foe);
      }
      this.learnedMoves(dt, morph.kills);
      const feel = TUNING.combat.feel.inkAttack;
      this.swing = Math.max(0, this.swing - dt);
      morph.skillCooldown = Math.max(0, morph.skillCooldown - dt);
      let pounce = false;
      const canAttack = player.grounded && !player.flying && !player.gliding;
      if (canAttack && this.ctx.input.pressed('skill') && morph.skillCooldown === 0 && !player.resting &&
          (form.key === 'giant' || (player.grounded && player.waterMode !== 'swimming')) &&
          (form.key !== 'weasel' || this.swing === 0)) {
        morph.skillCooldown = inkKit(morph.kills).cooldown;
        if (form.key === 'giant') combat.shield(45, 4);
        else {
          pounce = form.key === 'weasel';
          player.dash(player.forward, pounce ? 6.5 : 5.5, pounce ? 0.28 : 0.22);
        }
      }
      this.hurt = Math.max(0, this.hurt - dt);
      if (player.resting || !canAttack) this.attackAge = -1;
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
      if (canAttack && !player.resting && !player.gettingUp && this.swing === 0 && (pounce || this.ctx.input.held('use'))) {
        this.swing = form.key === 'giant' ? form.attack.cooldown : feel.cycle;
        this.attackAge = 0;
        this.ctx.events.emit('player:attack', { seconds: feel.animation });
        this.struck = false;
        this.hitstop = 0;
        this.attackEvent('windup', form);
      }
    } else {
      morph.skillCooldown = 0;
      if (this.foe) npcBattles(this.ctx).enemies.delete(this.foe);
      this.foe = undefined;
      this.resetAttack();
    }
    const emergence = monsterSize(morph.amount);
    const camera = this.ctx.renderer?.camera;
    const showPaws = !this.spectated && !state.observing && combat.alive && emergence > 0;
    if (showPaws && camera && !this.paws) {
      this.paws = new THREE.Group();
      this.paws.name = 'first-person-ink-paws';
      const geometry = inkPaw(form.body);
      const material = makeInkMaterial({ cloth: true, viewModel: true });
      this.paws.add(new THREE.Mesh(geometry, material), new THREE.Mesh(geometry, material));
      camera.add(this.paws);
    }
    if (this.paws) {
      this.paws.visible = showPaws;
      if (showPaws) {
        const framing = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.tan(THREE.MathUtils.degToRad(32.5));
        const reach = this.attackAge < 0 ? 0 : Math.sin(Math.PI * this.attackAge / TUNING.combat.feel.inkAttack.animation);
        this.paws.scale.set(framing, framing, 1);
        this.paws.children.forEach((paw, index) => {
          const side = index * 2 - 1;
          const stride = side * Math.sin(this.walk) * Math.min(1, player.speed / 3);
          const thrust = reach * (index ? 1 : 0.35);
          const spread = Math.min(0.24, camera.aspect * 0.17);
          paw.position.set(side * (spread - thrust * 0.085),
            -0.18 + stride * 0.012 + thrust * 0.055 - (1 - emergence) * 0.15,
            -0.44 - thrust * 0.12);
          // Keep the proximal end below the frame even at full extension.
          const arm = this.forearmDirection.set(side * (spread + 0.09), -0.38, -0.12).sub(paw.position);
          paw.scale.set(emergence, emergence, arm.length() / INK_FOREARM_LENGTH);
          paw.quaternion.setFromUnitVectors(this.forearmAxis, arm.normalize());
        });
      }
    }
    if ((this.spectated || (camera && !state.observing)) && emergence > 0 && (combat.alive || morph.changing)) {
      if (!this.avatar) {
        this.avatar = new MonsterFigures(this.avatarRoot, this.material);
        this.avatar.begin();
      }
      this.walk += player.speed * dt * 2.5;
      const { x, y, z } = player.position;
      const customKey = this.getInkModel();
      const visualForm = customKey ? (ENEMIES[enemyIndex(customKey)] ?? form) : form;
      this.avatar.draw(visualForm, {
        x,
        y,
        z,
        yaw: player.restMotion?.yaw ?? (this.attackAge >= 0 || player.dashing || this.remaining > 0 ? player.yaw : player.walkYaw),
        rest: player.restMotion,
        roll: this.rolling > 0 ? (1 - this.rolling / 0.36) * Math.PI * 2 : 0,
        walk: this.walk,
        stride: Math.min(1, player.speed / 3),
        t: state.clock,
        air: !player.grounded,
        attack: this.attackAge >= 0
          ? this.attackAge / TUNING.combat.feel.inkAttack.animation
          : this.boltCastT > 0
            ? 1 - this.boltCastT / 0.32
            : -1,
        rangedAttack: this.attackAge < 0 && this.boltCastT > 0,
        hurt: this.hurt / 0.24,
        flash: this.hurt > 0.16,
        dying: -1,
        colors: [form.eyes], height: morph.height, emergence, washing: !infected,
      });
    }
    this.avatar?.end();
  }
  dispose(): void {
    if (this.paws) {
      const paw = this.paws.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
      paw.geometry.dispose();
      paw.material.dispose();
      this.paws.removeFromParent();
    }
    this.pools.dispose();
    localInk.delete(this.ctx);
    this.human?.dispose();
    this.humanMaterial?.dispose();
    this.release();
    this.releaseHurt();
    this.reset();
    this.pellet?.geometry.dispose();
    this.root.removeFromParent();
    this.material.dispose();
  }
}
