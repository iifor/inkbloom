import { leaveInk } from '@/systems/combat/ink-painting';
import { windups } from '@/systems/tools/role-trigger';
import { TUNING } from '@/content/tuning';
import { roleMove, type MoveVariant } from '@/content/role-combat';
import { roleStroke } from '@/systems/effects/role-stroke';
import { humanCombatModel, humanPlayerModel, inkCombatModel } from '@/content/player-model-roster';
import { localInk } from '@/systems/figures/ink-transition';
// A client's part of a server world, once a frame: apply what the server sent (others' motion
// and patches, the clock, corrections), and send this player's motion 20 times a second. This
// player's own patches go out from ctx.apply as they happen (modes/open-world.ts). What is in
// hand rides along with the motion; attacks and skills go out as gestures for others to see.
import { inkLevel } from '@/world/infection';
import * as THREE from 'three';
import type { Body } from '@/engine/physics/world';
import type { GameContext, NetApi, System, FriendStatus } from '@/game/types';
import { bearing } from '@/world/objectives';
import { validTravelLeg } from '@/world/wilderness/travellers';
import type { Fix } from '@/world/net/fix';
import type { Visitor } from '@/world/npc-attention';
import type { FactionPeer } from '@/world/faction-hint';
import type { Profile } from '@/world/profile';
import type { FactionPatch, Patch, PatchResult } from '@/world/patch';
import {
  AIMING,
  type ClientMessage,
  DASHING,
  DOWNED,
  displayHealth,
  type FriendLocation,
  validFriendLocation,
  FLYING,
  GLIDING,
  GROUNDED,
  type Gesture,
  HELD_ITEMS,
  type PlayerInfo,
  SEND_HZ,
  type ServerMessage,
  SWIMMING,
} from '@/world/net/protocol';
import { deserializeSlice, putSlice } from '@/world/net/slices';
import { validPatch } from '@/world/net/validate';
import { recordFootprint } from '@/world/planet/footprints';
import type { InHand } from '@/systems/tools/tool';
import type { Connection } from './connection';
import type { RemotePlayers } from './remote-players';

/** The clock jumps to the server's when this far off; closer, it eases over. */
const CLOCK_SNAP = 0.5;

export class NetSystem implements System, NetApi {
  readonly id = 'net';
  private sendT = 0;
  private lastFactionHit = -Infinity;
  weaponMobilityBlocked(distance: number): boolean {
    if (this.down || this.ctx.arena?.inside) return false;
    return performance.now() - this.lastFactionHit < TUNING.combat.regenDelay * 1000 ||
      this.remote.inWeaponDashRange(distance);
  }
  private strikeTarget(id: number) {
    const at = this.remote.anchor(id);
    return at ? { x: at.x, y: at.y + 1.1, z: at.z } : undefined;
  }
  peerAimDistance(range: number): number | undefined {
    if (this.down || this.ctx.arena?.inside) return;
    return this.remote.inkTarget(!this.ctx.combat.infected, range, true)?.dist;
  }
  roleCharge(active: boolean) { this.send({ t: 'roleCharge', active }); }
  hitInkRole(range: number, ranged: boolean, variant?: MoveVariant): boolean {
    if (this.down || this.ctx.arena?.inside) return false;
    const { player } = this.ctx;
    const look = player.currentLook;
    const role = look && humanPlayerModel(look.character) && humanCombatModel(look);
    const move = role && roleMove(role.key, variant);
    if (!role || !move || ranged !== (move.kind === 'ranged')) return false;
    const reach = Math.min(range, move.range);
    const limit = ranged ? this.ctx.combat.aimDistance(player.eye, player.forward, reach, false) : reach;
    const target = this.remote.inkTarget(true, limit, ranged, role.key, variant);
    if (target === null) return false;
    roleStroke(this.ctx, role.key, 'release', player.eye, player.forward,
      ranged ? player.eye.clone().addScaledVector(player.forward, target.dist) : this.strikeTarget(target.id), variant);
    const extras = this.remote.roleExtras(target.id, role.key, variant);
    this.send({ t: 'roleHit', target: target.id, variant, ...(extras?.length && { extras }) });
    return true;
  }
  touchInkPeer(cure: boolean, range: number, variant?: MoveVariant): boolean {
    if (cure) return false;
    if (this.down || this.ctx.arena?.inside) return false;
    const role = inkCombatModel(localInk.get(this.ctx)?.model);
    const ranged = role && roleMove(role.key, variant)?.kind === 'ranged';
    const target = this.remote.inkTarget(cure, range, ranged, role?.key, variant);
    if (target === null) return false;
    if (role?.key === 'feiling') {
      const at = this.remote.anchor(target.id);
      if (at) leaveInk(this.ctx, 'feiling', at);
    }
    const { player } = this.ctx;
    if (role) roleStroke(this.ctx, role.key, 'release', player.eye, player.forward,
      ranged && role.key === 'rpg/Wizard' ? this.remote.anchor(target.id) :
        ranged ? player.eye.clone().addScaledVector(player.forward, target.dist) : this.strikeTarget(target.id), variant);
    const extras = role && this.remote.roleExtras(target.id, role.key, variant);
    this.send({ t: 'inkTouch', target: target.id, cure, variant, ...(extras?.length && { extras }) });
    return true;
  }
  private seq = 0;
  /** This player's patches the server has not answered yet. */
  private readonly pending = new Set<number>();
  private factionReply: { seq: number; finish: (result: PatchResult) => void } | null = null;
  private keeping = new Set<string>();
  private readonly last = new THREE.Vector3();
  private readonly vel = new THREE.Vector3();
  private told = false;
  private directory = new Map<number, FriendLocation>();
  private directoryAt = -Infinity;
  private tracked: number | null = null;
  private visitSeq = 0;
  private visitPending: { id: number; request: number; at: number } | null = null;
  private visitUntil = 0;

  constructor(
    private readonly ctx: GameContext,
    private readonly conn: Connection,
    private readonly remote: RemotePlayers,
    /** Other players' patches, for their effect on the shared world: `apply` as they come,
     * `flush` once a frame for any that had to wait; `correct` sets the server's values. */
    private readonly remotePatches: {
      apply(patch: Patch, fix: Fix | null): void;
      flush(): void;
      correct(fix: Fix | null): void;
    },
    /** What this player has in hand (the tool belt). */
    private readonly inHand: () => InHand,
    private readonly aiPlayer = false,
  ) {
    for (const p of conn.welcome.players) remote.add(p);
    this.last.copy(ctx.player.position);
    ctx.events.on('player:attack', ({role, variant}) => { if (role) this.gesture('attack', variant); });
    ctx.events.on('weapon:fired', () => this.gesture('attack'));
    ctx.events.on('weapon:skill', () => this.gesture('skill'));
    ctx.events.on('ink:pattern', signal => {
      if (signal.stage === 'mark') this.send({ t: 'inkPlace', at: signal.at });
      if (signal.stage === 'cast' && signal.remote === undefined) this.send({ t: 'inkCast' });
      if (signal.stage === 'cancel' && signal.remote === undefined) this.send({ t: 'inkCancel' });
      if (signal.stage === 'pulse') this.send({ t: 'inkPulse', targets: this.remote.inkTargets(signal.field) });
    });
    ctx.events.on('ink:attack', ({ stage, remote, variant }) => {
      if (!remote && stage === 'windup') this.gesture('attack', variant);
    });
  }

  /** An attack or skill for the players nearby to see. In the arena the server already passes
   * every attack on to the others as an `act` (systems/arena), so nothing more goes out. */
  private gesture(g: Gesture, variant?: MoveVariant): void {
    if (!this.ctx.arena?.inside) this.conn.send({ t: 'gesture', g, variant });
  }

  /** The arena's messages go here (systems/arena/arena-system.ts). */
  onArena: ((m: ServerMessage) => void) | null = null;

  get max(): number {
    return this.conn.welcome.max;
  }

  /** This player's id on the server. */
  get me(): number {
    return this.conn.welcome.id;
  }

  npcVisitors(out: Visitor[]): void {
    if (!this.ctx.arena?.inside) this.remote.npcVisitors(out);
  }

  spawnAreaClear(x: number, z: number, radius: number): boolean {
    if (this.down || performance.now() - this.directoryAt > 5000) return false;
    return this.players.every(peer => {
      const p = this.directory.get(peer.id);
      // nobody in the arena stands anywhere near
      return !!p?.arena || (!!p?.p && Math.hypot(p.p[0] - x, p.p[2] - z) >= radius);
    });
  }

  avoidPlayers(body: Body, dt: number): void {
    if (!this.down) this.remote.avoidPlayers(body, dt, this.me);
  }

  send(m: ClientMessage): void {
    this.conn.send(m);
  }

  updateProfile(profile: Profile): void {
    this.conn.send({ t: 'profile', name: profile.name, look: profile.look });
  }

  get players(): readonly PlayerInfo[] {
    return this.remote.list();
  }

  peerFactions(): readonly FactionPeer[] {
    return this.remote.peerFactions();
  }

  visiblePeers() {
    return this.remote.visiblePeers();
  }

  get down(): string | null {
    return this.conn.closed;
  }

  private friendReason(id: number): string {
    const p = this.directory.get(id);
    if (this.down) return '连接已断开';
    if (this.ctx.arena?.inside || p?.arena) return '竞技场内不可定位或传送';
    if (!this.players.some((p) => p.id === id)) return '伙伴已离线';
    if (!p?.p || performance.now() - this.directoryAt > 5000) return '等待位置更新';
    if (!p.alive) return '伙伴正在恢复';
    return '';
  }

  private friendDetail(p: FriendLocation): string {
    if (!p.p) return '';
    const { player } = this.ctx;
    let target = { x: p.p[0], z: p.p[2] };
    const offset = this.ctx.wilderness?.planet?.offset(player.position, target);
    if (offset) target = { x: player.position.x + offset.x, z: player.position.z + offset.z };
    const dir = bearing(player.position, player.yaw, target);
    const distance = dir.metres >= 1000 ? `${(dir.metres / 1000).toFixed(1)} 公里` : `${dir.metres} 米`;
    const place = p.scene?.kind === 'city' ? (this.ctx.cities.byId(p.scene.id)?.name ?? '村庄') : '野外';
    const height = p.p[1] - player.position.y;
    return `${dir.arrow} ${distance} · ${place}${Math.abs(height) > 8 ? (height > 0 ? ' · 高处' : ' · 低处') : ''}`;
  }

  get friends(): readonly FriendStatus[] {
    return this.players.map((p) => {
      const blocked = this.friendReason(p.id);
      const cooldown = Math.ceil((this.visitUntil - performance.now()) / 1000);
      const reason =
        blocked ||
        (!this.ctx.combat.alive
          ? '恢复后可传送'
          : this.visitPending
            ? '正在请求传送'
            : cooldown > 0
              ? `${cooldown} 秒后可传送`
              : '');
      return {
        id: p.id,
        name: p.name,
        detail: blocked || this.friendDetail(this.directory.get(p.id)!),
        tracking: this.tracked === p.id,
        canTrack: !blocked,
        canVisit: !reason,
        reason,
      };
    });
  }

  get friendGuide(): string {
    if (this.tracked === null || this.ctx.arena?.inside || this.down) return '';
    const friend = this.players.find((p) => p.id === this.tracked);
    if (!friend) return '';
    const blocked = this.friendReason(friend.id);
    return `${friend.name} · ${blocked || this.friendDetail(this.directory.get(friend.id)!)} · P 伙伴`;
  }

  trackFriend(id: number): void {
    if (this.tracked === id) this.tracked = null;
    else if (!this.friendReason(id)) this.tracked = id;
  }

  visitFriend(id: number): boolean {
    const status = this.friends.find((p) => p.id === id);
    if (!status?.canVisit) {
      this.ctx.events.emit('toast', { text: status?.reason || '伙伴已离线' });
      return false;
    }
    const request = ++this.visitSeq;
    this.visitPending = { id, request, at: performance.now() };
    this.conn.send({ t: 'visit', target: id, request });
    return true;
  }

  private arrive(m: Extract<ServerMessage, { t: 'visit' }>): void {
    const pending = this.visitPending;
    if (!pending || pending.request !== m.request) return;
    this.visitPending = null;
    if (!m.target) {
      this.ctx.events.emit('toast', { text: String(m.reason).slice(0, 100) });
      return;
    }
    if (!validFriendLocation(m.target) || m.target.id !== pending.id || !m.target.p) return;
    this.directory.set(m.target.id, m.target);
    this.directoryAt = performance.now();
    this.visitUntil = performance.now() + 8000;
    const accepted = this.ctx.scenes.travelNear(() => {
      if (this.friendReason(pending.id) || !this.ctx.combat.alive) return null;
      const friend = this.players.find((p) => p.id === pending.id);
      const pos = this.directory.get(pending.id)?.p;
      return friend && pos ? { pos: new THREE.Vector3(...pos), name: friend.name } : null;
    });
    if (!accepted) this.ctx.events.emit('toast', { text: '当前无法传送，请稍后再试' });
  }

  keeps(town: string): boolean {
    return this.keeping.has(town);
  }

  requestTravellerPlan(trail: string): void {
    if (this.conn.welcome.travellerAI && !this.down) this.conn.send({ t: 'traveller', trail });
  }

  sendPatch(patch: Patch): void {
    this.pending.add(++this.seq);
    this.conn.send({ t: 'patch', seq: this.seq, patch });
  }

  chooseFaction(patch: FactionPatch): Promise<PatchResult> {
    if (this.down) return Promise.resolve({ ok: false, reason: '联机已断开，请重新加入房间' });
    if (this.factionReply) return Promise.resolve({ ok: false, reason: '身份正在确认，请稍候' });
    this.sendT = 0;
    this.sendMotion(0);
    this.sendPatch(patch);
    const seq = this.seq;
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(seq);
        finish({ ok: false, reason: '服务器未确认身份，请重试' });
      }, 5000);
      const finish = (result: PatchResult) => {
        window.clearTimeout(timer);
        this.factionReply = null;
        if (result.ok) this.ctx.events.emit('patch:applied', { patch });
        resolve(result);
      };
      this.factionReply = { seq, finish };
    });
  }

  leave(): void {
    this.conn.close();
  }

  update(dt: number): void {
    if (this.visitPending && (this.down || performance.now() - this.visitPending.at > 5000)) {
      this.visitPending = null;
      this.ctx.events.emit('toast', { text: '传送请求未完成，请检查连接后重试' });
    }
    for (const m of this.conn.take()) {
      try {
        this.handle(m);
      } catch (e) {
        // whatever a server sends, the game goes on
        console.warn('ignored a message from the server', e);
      }
    }
    this.remotePatches.flush();
    this.sendMotion(dt);
  }

  private handle(m: ServerMessage): void {
    switch (m.t) {
      case 'inkWarning':
        this.remote.inkGesture(m.from, true);
        this.ctx.events.emit('ink:pattern', { stage: 'cast', field: m.field, remote: m.from });
        break;
      case 'inkInterrupted':
        this.remote.inkGesture(m.from, false);
        this.ctx.events.emit('ink:pattern', { stage: 'cancel', remote: m.from });
        break;
      case 'inkBlow': {
        this.lastFactionHit = performance.now();
        const combat = this.ctx.combat;
        const worldMaxHp = combat.maxHp;
        const lost = combat.damagePlayer(m.damage, new THREE.Vector3(...m.from), {
          melee: !m.ranged, inkMonster: !m.human, inkBlow: m.human ? undefined : m.serial, duelMaxHp: m.duelMaxHp,
        });
        const amount = Math.min(m.damage, lost / worldMaxHp * m.duelMaxHp);
        this.send({ t: 'inkReceipt', serial: m.serial, amount, absorbed: 0, hp: combat.hp / combat.maxHp });
        break;
      }
      case 'inkResult': {
        if (m.attacker === this.me) this.lastFactionHit = performance.now();
        const at = new THREE.Vector3(...m.at);
        if (m.model) {
          const source = m.attacker === this.me ? this.ctx.player.eye : this.remote.anchor(m.attacker);
          const dir = source ? at.clone().sub(source).normalize() : new THREE.Vector3(0, 0, -1);
          roleStroke(this.ctx, m.model, 'impact', at, dir, at, m.variant);
        }
        const result = m.hp === 0 ? 'down' : m.absorbed > 0 ? 'blocked' : 'hit';
        this.ctx.events.emit('ink:impact', { at, result, remote: m.attacker !== this.me });
        if (m.target !== this.me) {
          this.remote.flinch(m.target);
          if (m.hp === 0) this.remote.fall(m.target);
          this.ctx.events.emit('rival:hit', { at, id: m.target, amount: m.amount, hp: m.hp, head: false,
            overheadHealth: this.remote.hasAiHealth?.(m.target),
            anchor: this.remote.anchor(m.target) ?? at.clone().add(new THREE.Vector3(0, -1.1, 0)) });
        }
        break;
      }
      case 'inkStatus':
        if (m.kills === null) {
          this.ctx.state.infectedAt = null;
        } else if (this.ctx.state.infectedAt) {
          const level = inkLevel(m.kills);
          if (level !== inkLevel(this.ctx.state.infectedAt.kills))
            this.ctx.events.emit('toast', { text: '玄墨等级 ' + level });
          this.ctx.state.infectedAt = { ...this.ctx.state.infectedAt, kills: m.kills };
        }
        break;
      case 'traveller':
        if (typeof m.trail === 'string' && validTravelLeg(m.leg))
          this.ctx.state.travellerLegs.set(m.trail, m.leg);
        break;
      case 'friends':
        if (
          Array.isArray(m.players) &&
          m.players.length <= this.max &&
          m.players.every(validFriendLocation)
        ) {
          this.directory = new Map(m.players.map((p) => [p.id, p]));
          this.directoryAt = performance.now();
        }
        break;
      case 'visit':
        this.arrive(m);
        break;
      case 'snap': {
        const off = m.clock - this.ctx.state.clock;
        this.ctx.state.clock += Math.abs(off) > CLOCK_SNAP ? off : off * 0.1;
        for (const p of m.players) this.remote.push(p.id, p);
        this.keeping = new Set(m.keeps);
        break;
      }
      case 'applied': {
        // checked like any patch from the network: a server is not trusted to send sense
        const patch = validPatch(m.patch);
        if (patch) this.remotePatches.apply(patch, m.fix);
        break;
      }
      case 'joined':
        this.remote.add(m.player);
        this.ctx.events.emit('toast', { text: `${m.player.name} 进入了这个世界` });
        break;
      case 'profile':
        // add() replaces metadata in-place, retaining motion, rest and arena state.
        this.remote.add(m.player);
        break;
      case 'left': {
        const who = this.remote.list().find((p) => p.id === m.id)?.name;
        this.remote.remove(m.id);
        this.directory.delete(m.id);
        if (this.tracked === m.id) this.tracked = null;
        if (who) this.ctx.events.emit('toast', { text: `${who} 离开了` });
        break;
      }
      case 'ok':
        this.answered(m.seq, m.fix, m.you);
        if (this.factionReply?.seq === m.seq) this.factionReply.finish({ ok: true });
        break;
      case 'rejected':
        this.answered(m.seq, m.fix, m.you);
        if (this.factionReply?.seq === m.seq) {
          this.factionReply.finish({ ok: false, reason: m.reason });
          break;
        }
        // Counterattacks run automatically.
        if (m.kind !== 'startCounterattack' && m.kind !== 'finishCounterattack')
          this.ctx.events.emit('toast', {
            text: `服务器没有接受：${String(m.reason).slice(0, 60)}`,
            seconds: 3,
          });
        break;
      case 'gesture':
        this.remote.gesture(m.from, m.g, undefined, m.variant);
        break;
      case 'arena':
      case 'act':
      case 'hit':
      case 'down':
      case 'spawn':
        this.onArena?.(m);
        break;
      default:
        break;
    }
  }

  /** The server's answer to one of this player's patches: its values for the shared world, and
   * this player's own things as they stand there. Those are taken only once every patch sent
   * has been answered: while some are on their way, the server's copy is missing them, and
   * taking it would undo them here (a later answer brings them, as the server has them). */
  private answered(seq: number, fix: Fix | null, you: string): void {
    this.pending.delete(seq);
    this.remotePatches.correct(fix);
    if (!this.pending.size || this.factionReply?.seq === seq) {
      const slice = deserializeSlice(you);
      if (this.pending.size) {
        this.ctx.state.observing = slice.observing;
        this.ctx.state.infectedAt = slice.infectedAt;
        return;
      }
      // A reply may precede a more recent move. Visits only accumulate.
      const visited = this.ctx.state.explored;
      for (const id of slice.explored) visited.add(id);
      slice.explored = visited;
      putSlice(this.ctx.state, slice);
    }
  }

  private sendMotion(dt: number): void {
    if (this.conn.closed && !this.told) {
      this.told = true;
      this.ctx.events.emit('toast', { text: `${this.conn.closed}（之后的进度不会保存）`, seconds: 8 });
    }

    // this player's motion; velocity from how far they moved, so no physics internals are needed
    const { player, scenes } = this.ctx;
    const p = player.position;
    if (dt > 0) this.vel.subVectors(p, this.last).divideScalar(dt);
    this.last.copy(p);
    if (this.ctx.arena?.leaving) return;
    this.sendT -= dt;
    if (this.sendT > 0) return;
    this.sendT = 1 / SEND_HZ;
    const planet = this.ctx.wilderness?.planet;
    if (planet && !this.conn.closed && !this.ctx.arena?.inside) {
      recordFootprint(this.ctx.state.explored, planet, p);
    }
    const inkModel = this.ctx.combat.infected && localInk.get(this.ctx)?.model;
    const hands = this.inHand();
    const windup = windups.get(this.ctx);
    const f =
      (player.grounded ? GROUNDED : 0) |
      (player.gliding ? GLIDING : 0) |
      (player.flying ? FLYING : 0) |
      (!this.ctx.combat.alive ? DOWNED : 0) |
      (player.waterMode === 'swimming' ? SWIMMING : 0) |
      (player.dashing ? DASHING : 0) |
      (hands.aiming ? AIMING : 0);
    const ref = scenes.active.ref;
    const rest = player.restMotion;
    this.conn.send({
      t: 'move',
      ...(this.aiPlayer && { aiHealth: displayHealth(this.ctx.combat) }),
      ...(windup && { prep: { fraction: windup.fraction, variant: windup.variant } }),
      ...(inkModel ? { inkModel } : {}),
      ...(rest ? { rest } : {}),
      ...(hands.item && HELD_ITEMS.includes(hands.item) ? { h: hands.item } : {}),
      p: [p.x, p.y, p.z],
      v: [this.vel.x, this.vel.y, this.vel.z],
      yaw: player.yaw,
      pitch: player.pitch,
      f,
      scene: ref,
      town: ref.kind === 'city' ? ref.id : null,
    });
  }
}
