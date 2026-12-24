import { clearInk, leaveInk, updateInk } from './ink-painting';
import { RoleTrigger, windups } from '@/systems/tools/role-trigger';
import { playerAimPoint, recordReleaseSocket } from '@/systems/player/aim-point';
import { contactPhase, releasePhase, DRAW_PHASE } from '@/content/attack-motion';
import { extraHits, roleArea } from '@/content/role-area';
import { roleStroke } from '@/systems/effects/role-stroke';
import { ROLE_ATTACKS, attackBinding, canFollow, isHeavy, meleeAngle, roleMove, type MoveVariant } from '@/content/role-combat';
import { inkCombatModel } from '@/content/player-model-roster';
import { RecoveredTravellers } from './recovered-travellers';
import { InkPoolsView } from './ink-pools';
import clips from '@/content/ink-clips';

import { humanMelt, InkTransition, inkCastPose, localInk, monsterSize, startNpcInk } from '@/systems/figures/ink-transition';
import { pathsOf } from '@/world/wilderness/paths';
import { FlightMotion } from '@/systems/figures/flight-motion';
import { PlayerFigures } from '@/systems/figures/player-figure';
import { strokeEmitter, swimPoseY } from '@/systems/figures/player-swim';
import { WATER_LEVEL } from '@/world/wilderness/water-level';
import { defaultLook, type Look } from '@/content/characters';
import { inkForm, inkLevel } from '@/world/infection';
import { inkStats } from '@/content/ink-player';
import * as THREE from 'three';
import { ENEMIES, enemyIndex } from '@/content/enemies';
import { STARTING_INK_MODEL, type WildModelKey } from '@/content/wild-models';
import { TUNING } from '@/content/tuning';
import { makeInkMaterial, shared } from '@/engine/render/ink-material';
import type { GameContext, GameScene, System } from '@/game/types';
import { areaKey, inInfectionArea, NEWCOMER_REACH, NPC_REPLENISH_SECONDS, NPC_REPLENISH_DISTANCE, type InkSite } from '@/world/infection';
import { MonsterFigures } from './monster-figure';
import { MonsterGroup } from './monsters';
import { npcBattles, type NpcEnemy, type NpcFighter } from './npc-combat';
import { worded } from '@/world/wording';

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
  private localBodyRoot?: THREE.Object3D;
  private localBodyMaterial?: THREE.ShaderMaterial;
  private deathAge = 0;
  private avatarKey?: WildModelKey;
  private attackSeconds: number = TUNING.combat.feel.inkAttack.animation;
  private readonly avatarRoot = new THREE.Group();
  private foe?: NpcEnemy;
  private readonly spawned = new Set<string>();
  private readonly preparing = new Map<string, { site: InkSite; steps: Generator<void, void> | null }>();
  private readonly pending = new Map<string, { person: string; site: InkSite; at: number }>();
  private swing = 0;
  private attackAge = -1;
  private variant?: MoveVariant;
  private followWindow = 0;
  private buffered = false;
  private readonly trigger = new RoleTrigger();
  private struck = false;
  private hitstop = 0;
  private hurt = 0;
  private readonly releaseHurt: () => void;
  private walk = 0;
  private raisedHands = 0;
  private readonly onStroke: ReturnType<typeof strokeEmitter>;
  private refresh = 0;
  private readonly areaColours = new Map<string, AreaColour>();
  private visibleAreas: AreaColour[] = [];
  private colourTime = 0;
  private readonly release: () => void;

  private human?: PlayerFigures;
  private readonly flight = new FlightMotion();
  private previousFlightY?: number;
  private humanMaterial?: THREE.ShaderMaterial;
  private readonly transition: InkTransition;
  constructor(
    private readonly ctx: GameContext,
    private readonly getLook: () => Look = () => defaultLook('yanzhou'),
    private readonly spectated = false,
    private readonly getInkModel: () => WildModelKey | undefined = () => undefined,
  ) {
    this.recovered = new RecoveredTravellers(ctx, this.root);
    this.root.add(this.avatarRoot);
    this.avatarRoot.name = 'ink-body-shadow';
    this.onStroke = strokeEmitter(ctx);
    this.transition = new InkTransition(!!ctx.combat.infected, ctx.state.infectedAt?.kills);
    this.releaseHurt = ctx.events.on('player:hurt', ({ amount }) => {
      if (ctx.combat.infected && amount > 0) this.hurt = clips[this.getInkModel() ?? STARTING_INK_MODEL].Hit ?? 0;
    });
    for (const [id, site] of ctx.state.inkAreas)
      this.areaColours.set(id, { site, from: 1, target: 1, since: 0 });
    if (this.spectated) this.transition.localBody = this.avatarRoot;
    localInk.set(ctx, this.transition);
    this.release = ctx.events.on('patch:applied', ({ patch, remote }) => {
      if ((patch.kind === 'infectNpc' || patch.kind === 'defeatNpc') && !this.spawned.has(patch.person)) {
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
      const person = (patch.kind === 'infectNpc' || patch.kind === 'defeatNpc') ? patch.person : 'player';
      const site =
        (patch.kind === 'infectNpc' || patch.kind === 'defeatNpc')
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
      const fallen = state.infectedPeople.get(person);
      if (state.inkAreas.has(key) || (fallen?.defeated && !fallen.fallenHuman)) continue;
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
      // The active village announces its new owner once, from each player's perspective.
      if (town && this.ctx.apply({ kind: 'captureVillage', city: town.cityId, person }).ok) continue;
      if (!this.ctx.net)
        this.ctx.events.emit('toast', {
          text: worded(state, {
            villager: '这一带守着的人倒下了，墨正在漫开',
            ink: '这一带守着的人倒下了，这里开始有回应',
            traveller: '这一带守着的人倒下了，地面正在变黑',
          }),
          seconds: 5,
        });
    }
  }

  /** Where someone moving into a village house comes from: the edge of the village on that
   * side, so they arrive along the road rather than appearing on the doorstep. */
  private newcomerFrom(home: InkSite): { from?: InkSite } {
    const w = this.ctx.wilderness;
    const town = home.scene.kind === 'wild' ? w?.townAt(home.x, home.z, 8) : null;
    if (!w || !town) return {};
    let dx = home.x - town.x, dz = home.z - town.z;
    const len = Math.hypot(dx, dz);
    if (len < 1) [dx, dz] = [Math.cos(town.seed), Math.sin(town.seed)];
    else [dx, dz] = [dx / len, dz / len];
    const out = Math.min(town.size * 0.5 + 8, len + NEWCOMER_REACH - 10);
    const x = town.x + dx * out, z = town.z + dz * out;
    return { from: { scene: home.scene, x, y: w.heightAt(x, z), z } };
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
    if (this.areaColours.size === 0) {
      if (this.visibleAreas.length) this.visibleAreas.length = 0;
      shared.uInkAreaCount.value = 0;
      return;
    }
    this.visibleAreas.length = 0;
    for (const area of this.areaColours.values()) this.visibleAreas.push(area);
    const px = player.position.x, pz = player.position.z;
    this.visibleAreas.sort((a, b) =>
      Math.hypot(a.site.x - px, a.site.z - pz) - Math.hypot(b.site.x - px, b.site.z - pz),
    );
    const maxAreas = shared.uInkAreas.value.length;
    if (this.visibleAreas.length > maxAreas) this.visibleAreas.length = maxAreas;
    shared.uInkAreaCount.value = this.ctx.arena?.inside ? 0 : this.visibleAreas.length;
    for (let i = 0; i < this.visibleAreas.length; i++) {
      const site = this.visibleAreas[i]!.site;
      shared.uInkAreas.value[i]!.set(site.x, site.z);
    }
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
    clearInk(this.ctx, this.transition);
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
    this.trigger.cancel(this.ctx);
    this.swing = this.hitstop = this.hurt = 0;
    this.attackAge = -1;
    this.variant = undefined;
    this.followWindow = 0;
    this.buffered = false;
    this.struck = false;
  }

  private attackEvent(stage: 'windup' | 'swing', form: (typeof ENEMIES)[number]): void {
    const { player } = this.ctx;
    this.ctx.events.emit('ink:attack', {
      at: { x: player.position.x, y: player.position.y + Math.min(1.2, form.height * 0.65), z: player.position.z },
      yaw: player.yaw, color: form.eyes, size: form.key === 'giant' ? 1.35 : 1, stage,
      modelAttack: true, variant: this.variant,
    });
  }

  private strike(form: (typeof ENEMIES)[number], range = 2.2): void {
    const { player, scenes } = this.ctx;
    if (!player.grounded || player.flying || player.gliding) return;
    const battles = npcBattles(this.ctx);
    this.attackEvent('swing', form);
    const role = inkCombatModel(this.avatarKey);
    const move = role && roleMove(role.key, this.variant);
    const ranged = move?.kind === 'ranged';
    const area = role && roleArea(role.key, this.variant);
    const physics = scenes.active.physics;
    const minCos = role ? Math.cos(meleeAngle(role.key, this.variant)) : 0;
    const inFront = (p: THREE.Vector3) => {
      const delta = p.clone().sub(player.position);
      return delta.dot(player.forward) >= minCos * delta.length();
    };
    let best = range;
    let victim: NpcFighter | undefined;
    let ground: THREE.Vector3 | undefined;
    if (ranged) {
      const wall = physics.raycast(player.eye, player.forward, range);
      const hit = battles.personOnRay(physics, player.eye, player.forward, wall?.dist ?? range);
      victim = hit?.person;
      best = hit?.dist ?? range;
      if (!hit && wall && wall.normal.y > 0.35 && (area?.kind === 'field' || role?.key === 'feiling')) ground = wall.point;
    } else {
      for (const p of battles.people) {
        if (!p.alive || p.physics !== physics) continue;
        const d = player.position.distanceTo(p.position);
        if (d < best && inFront(p.position) && battles.visible(physics, player.position, p.position)) {
          best = d;
          victim = p;
        }
      }
    }
    if (role?.key === 'yongchao') leaveInk(this.ctx, 'yongchao', player.position);
    if (this.ctx.net?.touchInkPeer(false, best, this.variant)) return;
    const landing = victim?.position ?? ground;
    if (role?.key === 'feiling' && landing) leaveInk(this.ctx, 'feiling', landing);
    const body = (p: THREE.Vector3) => p.clone().setY(p.y + 1.1);
    const impact = victim ? (ranged ? player.eye.clone().addScaledVector(player.forward, best)
      : body(victim.position)) : ground;
    const center = area?.kind === 'sweep' ? player.position : victim?.position ?? ground;
    if (role) roleStroke(this.ctx, role.key, 'release', player.eye, player.forward,
      area?.kind === 'field' ? center : impact, this.variant);
    if (!victim && (!ground || area?.kind !== 'field')) return;
    const extras = area && center ? extraHits(area, center,
      [...battles.people].filter(p => p.alive && p.physics === physics &&
        // A secondary NPC defeat must still pass the world's player-to-site distance check.
        p.position.distanceToSquared(player.position) <= (range + 0.35) ** 2 &&
        (area.kind !== 'sweep' || inFront(p.position))),
      p => p.position, (a, b) => a.distanceTo(b), (a, b) => battles.visible(physics, a, b), victim) : [];
    const power = inkStats(this.ctx.state.infectedAt!, this.avatarKey).damage *
      (role && move ? move.damage / ROLE_ATTACKS[role.key].damage : 1);
    const deal = (target: NpcFighter, damage: number, at: THREE.Vector3) => {
      const before = target.hp;
      const pos = body(target.position);
      target.damage(damage, this.foe);
      const dealt = before - target.hp;
      if (dealt <= 0) return;
      if (role?.key === 'rogue-hooded') this.ctx.combat.shield(isHeavy(this.variant) ? 12 : 6, 1.5);
      if (role) roleStroke(this.ctx, role.key, 'impact', at, player.forward, at, this.variant);
      const result = !target.alive ? 'down' : dealt < damage - 0.001 ? 'blocked' : 'hit';
      this.hitstop = TUNING.combat.feel.inkAttack.hitstop;
      this.ctx.events.emit('ink:impact', { at: pos, result });
    };
    if (victim && impact) deal(victim, power, impact);
    for (const { target, factor, from } of extras) {
      const at = body(target.position);
      if (area?.kind === 'chain') this.ctx.events.emit('role:arc', { from: body(from), to: at });
      deal(target, power * factor, at);
    }
  }

  update(dt: number): void {
    const { player, combat, scenes, state } = this.ctx,
      scene = scenes.active;
    if (scene !== this.scene) {
      clearInk(this.ctx, this.transition);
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
      if (!this.ctx.arena?.inside) for (const [person, slot] of state.infectedPeople) {
        const home = slot.home ?? slot;
        const city = home.scene.kind === 'city' ? home.scene.id : this.ctx.wilderness?.townAt(home.x, home.z)?.cityId;
        const town = city && state.cities.get(city);
        if (!town || !(town.peaceful || town.completed)) continue;
        if (!slot.fallenHuman || !slot.lost || state.clock - (slot.since ?? state.clock) < NPC_REPLENISH_SECONDS ||
            Math.hypot(player.position.x - home.x, player.position.z - home.z) < NPC_REPLENISH_DISTANCE ||
            (this.ctx.net && !this.ctx.net.spawnAreaClear?.(home.x, home.z, NPC_REPLENISH_DISTANCE))) continue;
        // At most one vacant slot is refilled per check, and only in a friendly settlement.
        if (this.ctx.apply({ kind: 'replenishNpc', person, ...this.newcomerFrom(home) }).ok) break;
      }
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
      morph.kills = kills;
    } else if (!morph.amount) morph.kills = 0;
    morph.grow(morph.kills, dt);
    const form = ENEMIES[inkForm(morph.kills)];
    const customKey = this.getInkModel() ?? STARTING_INK_MODEL;
    const visualForm = ENEMIES[enemyIndex(customKey)]!;
    morph.model = customKey;
    morph.localAction = '';
    const role = inkCombatModel(customKey);
    const attack = role && ROLE_ATTACKS[role.key];
    const nativeAttack = attack?.interval ?? clips[customKey].Attack;
    if (customKey !== this.avatarKey) {
      this.resetAttack();
      clearInk(this.ctx, morph);
      this.avatarKey = customKey;
    }
    const melt = humanMelt(morph.amount);
    const showHuman = this.spectated && ((!infected && state.observing && !morph.changing) || (morph.changing && melt < 1));
    const swim = player.waterMode === 'swimming';
    if (showHuman && swim) this.walk += dt * TUNING.player.swimStrokeRate;
    else if (state.observing) this.walk += player.speed * dt * 2.5;
    if (showHuman && !this.human) {
      this.humanMaterial = makeInkMaterial({ cloth: true });
      this.humanMaterial.defines.LOCAL_TRANSFORM_BODY = '';
      this.human = new PlayerFigures(this.avatarRoot, this.humanMaterial);
    }
    const flying = showHuman && state.observing && player.flying;
    const climb = dt > 0 && this.previousFlightY !== undefined ? (player.position.y - this.previousFlightY) / dt : 0;
    this.previousFlightY = showHuman && state.observing ? player.position.y : undefined;
    this.flight.update(dt, flying, player.yaw, player.speed, climb);
    this.human?.begin();
    if (showHuman && this.human) {
      const rig = this.human.draw(this.getLook(), { x: player.position.x, y: swimPoseY(player.position.y, swim), z: player.position.z,
        flight: state.observing ? this.flight : undefined,
        verticalSpeed: climb,
        yaw: player.walkYaw, pitch: swim ? player.pitch : 0, walk: this.walk, swim,
        onStroke: state.observing ? this.onStroke : undefined,
        stride: state.observing ? Math.min(1.7, player.speed / TUNING.player.walkSpeed) : 0, glide: player.gliding, air: !player.grounded && !swim,
        hurt: 0, dying: state.observing ? -1 : melt, t: state.clock });
      if (rig && state.observing && swim) {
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
      const feel = TUNING.combat.feel.inkAttack;
      this.swing = Math.max(0, this.swing - dt);
      const canAttack = player.grounded && !player.flying && !player.gliding && !swim;
      this.hurt = Math.max(0, this.hurt - dt);
      if (player.resting || player.gettingUp || !canAttack) {
        this.trigger.cancel(this.ctx);
        this.attackAge = -1;
        this.followWindow = 0;
        this.buffered = false;
      }
      this.followWindow = Math.max(0, this.followWindow - dt);
      if (role) this.trigger.select(this.ctx, role.key);
      morph.alternate = this.trigger.alternate;
      const chain = role && canFollow(role.key) && !this.trigger.alternate;
      if (chain && !this.variant && this.attackAge >= this.attackSeconds - 0.22 &&
          (this.ctx.input.pressed('use') || (role && !roleMove(role.key, 'alternate') && attack && this.ctx.input.pressed(attackBinding(attack).action))))
        this.buffered = true;
      if (this.attackAge >= 0) {
        const poseDt = Math.max(0, dt - this.hitstop);
        this.hitstop = Math.max(0, this.hitstop - dt);
        this.attackAge += poseDt;
        const contact = this.attackSeconds * (role ? contactPhase(role.key, this.variant) : feel.slamContact);
        if (!this.struck && this.attackAge >= contact) {
          this.struck = true;
          this.strike(visualForm, (role && roleMove(role.key, this.variant)?.range) ?? 1.3 + visualForm.halfWidth);
          this.trigger.cancel(this.ctx);
          if (this.hitstop > 0) this.attackAge = contact;
        }
        if (this.attackAge >= this.attackSeconds) {
          this.attackAge = -1;
          this.followWindow = chain && !this.variant ? 0.30 : 0;
        }
      }
      if (nativeAttack && canAttack && !player.resting && !player.gettingUp && this.swing === 0 && this.attackAge < 0) {
        const fire = role ? this.trigger.read(this.ctx, role.key, dt) : this.ctx.input.held('use') ? {} : undefined;
        if (fire || (this.buffered && !windups.has(this.ctx))) {
          this.variant = fire?.variant ?? (this.followWindow > 0 && chain ? 'follow' : undefined);
          this.followWindow = 0;
          this.buffered = false;
          this.attackSeconds = nativeAttack;
          this.swing = this.attackSeconds;
          this.attackAge = 0;
          this.ctx.events.emit('player:attack', { seconds: this.attackSeconds });
          this.struck = false;
          this.hitstop = 0;
          if (role && !isHeavy(this.variant)) roleStroke(this.ctx, role.key, 'ready', player.eye, player.forward, undefined, this.variant);
          this.attackEvent('windup', visualForm);
        }
      }
      updateInk(this.ctx, morph, this.foe, canAttack && !player.resting && !player.gettingUp && !player.dashing);
    } else {
      clearInk(this.ctx, morph);
      if (this.foe) npcBattles(this.ctx).enemies.delete(this.foe);
      this.foe = undefined;
      this.resetAttack();
    }
    const emergence = monsterSize(morph.amount);
    const camera = this.ctx.renderer?.camera;
    if (!this.spectated) this.avatarRoot.visible = camera?.visible !== false;
    this.deathAge = combat.alive ? 0 : this.deathAge + dt;
    const deathDuration = clips[customKey].Death;
    if ((this.spectated || (camera && !state.observing)) && emergence > 0 && (combat.alive || morph.changing || deathDuration)) {
      if (!this.avatar) {
        if (!this.spectated && !this.localBodyMaterial) {
          this.localBodyMaterial = makeInkMaterial();
          this.localBodyMaterial.defines.INK_FIRST_PERSON = '';
          const bodyFromView = new THREE.Matrix4();
          this.localBodyMaterial.uniforms.uInkBodyFromView = { value: bodyFromView };
          this.localBodyMaterial.uniforms.uInkLimbFrame = { value: new THREE.Vector4() };
          this.localBodyMaterial.onBeforeRender = (_renderer, _scene, viewCamera) => {
            if (this.localBodyRoot) bodyFromView.copy(this.localBodyRoot.matrixWorld).invert().multiply(viewCamera.matrixWorld);
          };
          Object.assign(this.localBodyMaterial.defaultAttributeValues, { aFirstPersonWeight: [0] });
        }
        this.avatar = new MonsterFigures(this.avatarRoot, this.localBodyMaterial ?? this.material);
        this.avatar.begin();
      }
      this.walk += player.speed * dt * 2.5;
      const { x, y, z } = player.position;
      const localEyes = !this.spectated;
      const windup = windups.get(this.ctx);
      const height = visualForm.height;
      const flourish = player.grounded && !player.resting && !swim && combat.alive
        ? inkCastPose(state.clock - morph.pattern.castAt) : -1;
      const aiming = !localEyes && (windup || this.attackAge >= 0);
      const move = aiming && role ? roleMove(role.key, windup?.variant ?? this.variant) : undefined;
      if (!swim && combat.alive) {
        if (this.hurt > 0) morph.localAction = 'hurt';
        else if (this.attackAge >= 0) morph.localAction = this.variant ?? 'attack';
        else if (flourish >= 0) morph.localAction = 'cast';
      }
      const animal = this.avatar.draw(visualForm, {
        nativeOnly: true,
        flying: player.flying || player.gliding,
        swimming: swim,
        onStroke: infected ? this.onStroke : undefined,
        localEyes,
        groundSteps: localEyes ? undefined : player.groundSteps,
        aimTarget: aiming ? playerAimPoint(this.ctx, move?.kind === 'ranged' ? move.range : 45) : undefined,
        aimDraw: windup?.fraction,
        releaseSocket: role ? node => recordReleaseSocket(this.ctx, role.key, node) : undefined,
        x,
        y,
        z,
        yaw: player.restMotion?.yaw ?? (localEyes || windup || this.attackAge >= 0 || player.dashing ? player.yaw : player.walkYaw),
        rest: player.restMotion,
        walk: this.walk,
        stride: Math.min(2, player.speed / visualForm.speed),
        t: state.clock,
        air: !player.grounded,
        variant: windup ? windup.variant : this.variant,
        attack: this.attackAge >= 0 && role ? releasePhase(role.key, this.variant, this.attackAge / this.attackSeconds)
          : this.attackAge >= 0 ? this.attackAge / this.attackSeconds : windup ? windup.fraction * DRAW_PHASE : flourish,
        hurt: this.hurt / (clips[customKey].Hit || 1),
        flash: this.hurt > 0 && this.hurt > (clips[customKey].Hit || 1) - 0.08,
        dying: !combat.alive && deathDuration ? Math.min(1, this.deathAge / deathDuration) : -1,
        colors: [form.eyes], height, emergence, washing: !infected,
      });
      const anchor = localEyes && animal?.firstPersonAnchor();
      if (anchor && animal) {
        this.localBodyRoot = animal.root;
        this.localBodyMaterial!.uniforms.uInkLimbFrame!.value.copy(anchor.frame);
        morph.view ??= { height: 0, forward: 0 };
        morph.view.height = height * anchor.height;
        morph.view.forward = height * anchor.forward + camera.near;
      } else morph.view = undefined;
    } else morph.view = undefined;
    this.avatar?.end();
  }
  dispose(): void {
    this.pools.dispose();
    localInk.delete(this.ctx);
    this.human?.dispose();
    this.humanMaterial?.dispose();
    this.release();
    this.releaseHurt();
    this.reset();
    this.root.removeFromParent();
    this.material.dispose();
    this.localBodyMaterial?.dispose();
  }
}
