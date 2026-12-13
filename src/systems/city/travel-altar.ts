import * as THREE from 'three';
import { color } from '@/content/palette';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import { makeInkMaterial } from '@/engine/render/ink-material';
import { disposeTree } from '@/engine/resources';
import type { GameContext } from '@/game/types';
import { ALTAR_RADIUS, ALTAR_SURFACE, atTravelAltar, travelAltar, type AltarSite } from '@/world/city/travel-altar';
import type { CityLayout } from '@/world/city/layout';
import { cityGroup } from './build-city';
import type { PhysicsWorld } from '@/engine/physics/world';
import { ALTAR_REPAIR_SECONDS, liberation } from '@/world/city/liberation';
import { inkLevel } from '@/world/infection';
import { LandmarkBeacon } from '@/systems/landmark-beacon';
import { isGrandHubCity } from '@/world/planet/continent-gates';
import { strongholdThreats } from '@/systems/combat/stronghold-threats';
import { defenceLabel } from '@/world/stronghold-status';

export function canChangeFactionAtAltar(ctx: GameContext, city: string, altar: AltarSite): boolean {
  const { player, combat, scenes, arena } = ctx;
  const ref = scenes.active.ref;
  return ref.kind === 'city' && ref.id === city && combat.alive && !arena?.inside && !arena?.leaving &&
    player.grounded && !player.flying && !player.gliding && !player.resting && !player.gettingUp &&
    player.waterMode !== 'swimming' && atTravelAltar(altar, player.position);
}

/** A low, walkable stone seal with three weathered tablets and a painted blossom compass. */
export class TravelAltar {
  readonly root = new THREE.Group();
  private readonly beacon = new LandmarkBeacon();
  private readonly release: (() => void)[] = [];
  private readonly glyph: THREE.Mesh;
  private readonly motes: THREE.Mesh;
  private readonly inkPool: THREE.Mesh;
  private charge = 0;
  private time = 0;
  private repair = 0;
  private baptism = 0;
  private readonly corruption = new THREE.Group();
  private readonly sealColors: Float32Array;
  private occupied = false;

  constructor(
    private readonly ctx: GameContext,
    private readonly layout: CityLayout,
    physics: PhysicsWorld,
    parent: THREE.Object3D,
  ) {
    const at = travelAltar(layout)!;
    this.root.name = 'travel-altar';
    this.root.position.set(at.x, at.y, at.z);
    this.root.add(this.beacon.root);
    const material = makeInkMaterial();
    const g = new GeometryBuilder();
    const m = new THREE.Matrix4();
    const mesh = (geometry: THREE.BufferGeometry, x: number, y: number, z: number, tint: number) => {
      g.meshSmooth(geometry, m.makeTranslation(x, y, z), tint, ALWAYS_COLOR);
      geometry.dispose();
    };
    // Low concentric steps meet sloping paving without a single tall collision ledge.
    for (let tier = 3; tier >= 0; tier--) {
      const radius = ALTAR_RADIUS + tier * 0.25;
      const top = 0.11 - tier * 0.25;
      mesh(new THREE.CylinderGeometry(radius, radius + 0.04, 0.26, 32), 0, top - 0.13, 0, color('rock'));
      for (let i = -4; i <= 4; i++) {
        const z = (i * radius) / 5;
        const halfZ = radius / 10;
        const halfX = Math.sqrt(radius ** 2 - (Math.abs(z) + halfZ) ** 2);
        physics.addBox(
          cityGroup(layout.id),
          { x: at.x - halfX, y: at.y + top - 0.3, z: at.z + z - halfZ },
          { x: at.x + halfX, y: at.y + top, z: at.z + z + halfZ },
        );
      }
    }
    mesh(new THREE.CylinderGeometry(2.12, 2.22, 0.12, 32), 0, 0.15, 0, color('stone'));
    // Boxes stay inside the round plinth; every route onto it is a small step.
    for (let i = -3; i <= 3; i++) {
      const z = i * 0.6;
      const half = Math.sqrt(ALTAR_RADIUS ** 2 - (Math.abs(z) + 0.3) ** 2);
      physics.addBox(
        cityGroup(layout.id),
        { x: at.x - half, y: at.y - 0.5, z: at.z + z - 0.3 },
        { x: at.x + half, y: at.y + 0.21, z: at.z + z + 0.3 },
      );
    }
    for (let i = -1; i <= 1; i++) {
      const a = at.yaw + i * 0.65;
      const x = Math.sin(a) * 2.65,
        z = Math.cos(a) * 2.65;
      const h = i === 0 ? 1.65 : 1.12;
      mesh(new THREE.CylinderGeometry(0.22, 0.34, h, 7), x, h / 2 - 0.12, z, color('rock'));
      mesh(new THREE.SphereGeometry(0.24, 10, 6), x, h - 0.1, z, color('teal'));
      physics.addBox(
        cityGroup(layout.id),
        { x: at.x + x - 0.34, y: at.y - 0.5, z: at.z + z - 0.34 },
        { x: at.x + x + 0.34, y: at.y + h + 0.15, z: at.z + z + 0.34 },
      );
    }
    this.root.add(new THREE.Mesh(g.build(), material));
    const pool = new GeometryBuilder();
    const surface = new THREE.CircleGeometry(2.05, 48).rotateX(-Math.PI / 2);
    pool.mesh(surface, new THREE.Matrix4().makeTranslation(0, 0.225, 0), color('ink'), ALWAYS_COLOR);
    surface.dispose();
    this.inkPool = new THREE.Mesh(pool.build(), makeInkMaterial());
    this.inkPool.name = 'altar:ink-pool';
    this.root.add(this.inkPool);
    const seal = new GeometryBuilder();
    const ring = (r: number, tube: number, x = 0, z = 0, sx = 1, sz = 1, angle = 0) => {
      const geo = new THREE.TorusGeometry(r, tube, 4, 48).rotateX(-Math.PI / 2);
      m.makeRotationY(angle)
        .scale(new THREE.Vector3(sx, 1, sz))
        .setPosition(x, 0.23, z);
      seal.meshSmooth(geo, m, color('cream'), ALWAYS_COLOR);
      geo.dispose();
    };
    ring(1.86, 0.035);
    ring(1.65, 0.018);
    ring(0.25, 0.035);
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      ring(0.45, 0.03, Math.sin(a) * 0.65, Math.cos(a) * 0.65, 0.48, 1, a);
      const geo = new THREE.OctahedronGeometry(0.09);
      seal.mesh(
        geo,
        m.makeTranslation(Math.sin(a) * 1.75, 0.25, Math.cos(a) * 1.75),
        color('sky'),
        ALWAYS_COLOR,
      );
      geo.dispose();
    }
    this.glyph = new THREE.Mesh(seal.build(), makeInkMaterial({ shadeBias: 0.45 }));
    this.glyph.name = 'altar:seal';
    this.sealColors = new Float32Array(this.glyph.geometry.getAttribute('aColor').array);
    this.corruption.name = 'altar:ink-stronghold';
    const ink = new GeometryBuilder();
    const shard = new THREE.OctahedronGeometry(0.5, 0);
    ink.mesh(shard, new THREE.Matrix4().makeTranslation(0, 3.6, 0), color('ink'), ALWAYS_COLOR);
    for (let i = 0; i < 6; i++) {
      const angle = (i * Math.PI) / 3;
      const matrix = new THREE.Matrix4().compose(
        new THREE.Vector3(Math.sin(angle) * 1.85, 0.55, Math.cos(angle) * 1.85),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, angle, 0.3)),
        new THREE.Vector3(0.25, 0.8, 0.25),
      );
      ink.mesh(shard, matrix, color(i % 2 ? 'ink' : 'purple'), ALWAYS_COLOR);
    }
    shard.dispose();
    this.corruption.add(new THREE.Mesh(ink.build(), makeInkMaterial()));
    this.root.add(this.corruption);
    const dust = new GeometryBuilder();
    const particle = new THREE.OctahedronGeometry(0.065);
    for (let i = 0; i < 24; i++) {
      const a = i * 2.39996;
      dust.mesh(
        particle,
        m.makeTranslation(Math.sin(a) * 1.7, (i % 7) * 0.23, Math.cos(a) * 1.7),
        color(i % 3 ? 'cream' : 'sky'),
        ALWAYS_COLOR,
      );
    }
    particle.dispose();
    this.motes = new THREE.Mesh(dust.build(), this.glyph.material);
    this.motes.name = 'altar:charging-motes';
    this.motes.visible = false;
    this.root.add(this.glyph, this.motes);
    if (isGrandHubCity(layout.chunks)) {
      // Grand cities house an inter-continent teleport gate with 4 standing monolith pillars & a taller beacon.
      this.beacon.root.scale.set(1.35, 1.5, 1.35);
      const monoliths = new GeometryBuilder();
      const shaft = new THREE.BoxGeometry(0.62, 3.6, 0.62);
      const cap = new THREE.BoxGeometry(0.76, 0.32, 0.76);
      const slate = color('charcoal');
      const gold = color('yellow');
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2 + Math.PI / 4;
        const px = Math.cos(a) * 3.15;
        const pz = Math.sin(a) * 3.15;
        monoliths.mesh(shaft, new THREE.Matrix4().makeRotationY(-a).setPosition(px, 1.8, pz), slate);
        monoliths.mesh(cap, new THREE.Matrix4().makeRotationY(-a).setPosition(px, 3.72, pz), gold);
      }
      shaft.dispose();
      cap.dispose();
      const pillarsMesh = new THREE.Mesh(monoliths.build(), material);
      pillarsMesh.castShadow = true;
      pillarsMesh.receiveShadow = true;
      this.root.add(pillarsMesh);
    }
    parent.add(this.root);
    const action = ctx.scenes.travelAction(layout.id, 'E');
    const recovered = () => {
      const saved = ctx.state.cities.get(layout.id);
      return !!(saved?.completed || saved?.peaceful);
    };
    const progress = () => {
      const saved = ctx.state.cities.get(layout.id);
      return saved ? liberation(layout, saved) : null;
    };
    const offersBaptism = () => (ctx.state.observing || ctx.combat.infected === true) && recovered();
    const baptismSeconds = () => 3 * inkLevel(ctx.state.infectedAt?.kills);
    const canBaptize = () => offersBaptism() && ctx.combat.alive && ctx.player.grounded &&
      !ctx.player.flying && !ctx.player.gliding && !ctx.player.resting && !ctx.player.gettingUp &&
      ctx.player.waterMode !== 'swimming';
    const altarPosition = new THREE.Vector3(at.x, at.y + ALTAR_SURFACE, at.z);
    const needsBaptism = () => ctx.state.observing || !!ctx.state.infectedAt === recovered();
    const changeFaction = {
      label: () => needsBaptism() && canChangeFactionAtAltar(ctx, layout.id, at)
        ? recovered() ? 'F · 祭坛洗礼为村民' : 'F · 墨池洗礼为墨怪' : null,
      activate: () => {
        if (needsBaptism() && canChangeFactionAtAltar(ctx, layout.id, at)) ctx.events.emit('faction:altar', { city: layout.id });
      },
    };
    this.release.push(
      ctx.interactions.add({
        scene: `city:${layout.id}`,
        pos: altarPosition,
        radius: ALTAR_RADIUS,
        availableToObserver: true,
        alt: changeFaction,
        get holdSeconds() { return baptismSeconds(); },
        label: () => offersBaptism()
          ? `${ctx.state.infectedAt ? '人类祭坛 · 村民守护着这里；' : ''}长按 E 洗礼为村民（${baptismSeconds()} 秒）${this.baptism > 0 ? ` · ${Math.floor(this.baptism * 100)}%` : ''}`
          : null,
        canHold: canBaptize,
        onHold: (value) => { this.baptism = value; },
        activate: () => {
          if (canBaptize() && ctx.apply({ kind: 'baptize', city: layout.id }).ok)
            ctx.events.emit('toast', { text: '洗礼完成，你已加入村民阵营' });
        },
      }),
      ctx.interactions.add({
        scene: `city:${layout.id}`,
        pos: altarPosition,
        radius: 2.7,
        availableToObserver: true,
        alt: changeFaction,
        get holdSeconds() {
          return recovered() || ctx.state.infectedAt ? (action.holdSeconds ?? 2) : ALTAR_REPAIR_SECONDS;
        },
        label: () => {
          if (offersBaptism()) return null;
          if (ctx.state.observing) return recovered() ? '村庄祭坛' : '村庄墨池';
          if (recovered() || ctx.state.infectedAt) {
            const label = defenceLabel(recovered() ? '祭坛' : '墨池', strongholdThreats(ctx, physics, at, !!ctx.state.infectedAt));
            return `${label}${action.label() ? ` · ${action.label()}` : ''}`;
          }
          const p = progress();
          if (!p?.unlocked)
            return `玄墨大本营 · 先清剿全村 50% 墨怪（${p?.defeated ?? 0}/${p?.required ?? 0}）`;
          if (!p.captured) return `玄墨大本营 · 击败驻守墨巨和护卫（剩 ${p.remaining} 只）`;
          return `长按 E 修复祭坛 · 全村恢复${this.repair > 0 ? ` · ${Math.floor(this.repair * 100)}%` : ''}`;
        },
        canHold: () =>
          !ctx.state.observing && (recovered() || !!ctx.state.infectedAt
            ? !!action.label() && (action.canHold?.() ?? true)
            : !!(
                progress()?.captured &&
                progress()?.unlocked &&
                ctx.combat.alive &&
                !ctx.combat.infected &&
                ctx.player.grounded &&
                !ctx.player.flying &&
                !ctx.player.gliding &&
                !ctx.player.resting &&
                !ctx.player.gettingUp &&
                ctx.player.waterMode !== 'swimming'
              )),
        onHold: (value) => {
          if (recovered() || ctx.state.infectedAt) {
            this.repair = 0;
            action.onHold?.(value);
          } else this.repair = value;
        },
        activate: () => {
          if (recovered() || ctx.state.infectedAt) action.activate();
          else {
            const result = ctx.apply({ kind: 'restoreAltar', city: layout.id });
            if (!result.ok) ctx.events.emit('toast', { text: result.reason });
            this.repair = 0;
          }
        },
      }),
    );
    this.release.push(
      ctx.events.on('travel:charge', (e) => {
        if (e.from === layout.id) this.charge = e.progress;
      }),
    );
    this.update(0);
  }

  update(dt: number): void {
    this.time += dt;
    const saved = this.ctx.state.cities.get(this.layout.id);
    const occupied = !!saved && !saved.completed && !saved.peaceful;
    this.beacon.setInk(occupied);
    if (occupied !== this.occupied) {
      this.occupied = occupied;
      const colors = this.glyph.geometry.getAttribute('aColor') as THREE.BufferAttribute;
      colors.copyArray(occupied ? new Float32Array(colors.count).fill(color('purple')) : this.sealColors);
      colors.needsUpdate = true;
    }
    this.inkPool.visible = occupied;
    this.corruption.visible = occupied;
    this.corruption.rotation.y = this.time * 0.18;
    this.corruption.position.y = Math.sin(this.time * 2) * 0.08;
    const charge = Math.max(this.charge, this.repair, this.baptism);
    this.motes.visible = charge > 0;
    this.motes.rotation.y = this.time * (0.6 + charge * 1.8);
    this.motes.position.y = 0.3 + charge * 1.2;
    this.motes.scale.setScalar(1 - charge * 0.45);
    this.glyph.scale.setScalar(1 + Math.sin(this.time * 5) * charge * 0.025);
    (this.glyph.material as THREE.ShaderMaterial).uniforms.uShadeBias!.value = 0.05 + charge * 0.7;
  }

  dispose(): void {
    this.beacon.dispose();
    for (const off of this.release) off();
    disposeTree(this.root);
  }
}
