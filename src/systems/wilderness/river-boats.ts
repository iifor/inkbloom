import * as THREE from 'three';
import { OBB } from 'three/examples/jsm/math/OBB.js';
import { CHARACTER_KEYS, defaultLook, type Look } from '@/content/characters';
import { hashAt } from '@/world/math/hash';
import { TUNING } from '@/content/tuning';
import { PhysicsWorld, type Box } from '@/engine/physics/world';
import { sceneKey, type GameContext } from '@/game/types';
import { CourierFigures } from '@/systems/figures/quaternius-courier';
import type { WildChunk } from '@/world/wilderness/chunk';
import type { CountrySite } from '@/world/wilderness/countryside';
import { WATER_LEVEL } from '@/world/wilderness/generator';
import { hasHumanPresence, isDesert, rareException } from '@/world/wilderness/ecology-rules';
import { pathsOf } from '@/world/wilderness/paths';
import { RIVER_LANE, RIVER_ORIGIN } from '@/world/wilderness/river-corridors';
import { countryTemplate } from './countryside';
import { oarGrip, oarPin, type RowingStroke } from '@/systems/figures/rowing';
import { GeometryBuilder } from '@/engine/render/geometry-builder';
import { makeInkMaterial } from '@/engine/render/ink-material';
import { color } from '@/content/palette';

interface Boat {
  crewLook: Look;
  root: THREE.Group;
  site: CountrySite;
  group: string;
  lane?: number;
  direction: number;
  backoffTime: number;
  scanDelay: number;
  bypass?: { offset: number; untilZ: number; direction: number };
  speed: number;
  wake: number;
  visited: boolean;
  off: () => void;
  stroke: RowingStroke;
  submerged: [boolean, boolean];
  oars?: THREE.Group;
  stowed?: THREE.Object3D;
  sail?: THREE.Box3;
  mooring?: { line: THREE.Mesh; cleat: THREE.Mesh; post: THREE.Vector3 };
}

const min = new THREE.Vector3(),
  max = new THREE.Vector3();
const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
const handle = new THREE.Vector3(),
  bladeTip = new THREE.Vector3();
const seat = 0.45;
// Finished deck sections on the four-metre sailboat, from the raised cabin roof to the bow.
// [aft, forward, half beam, walking height]; each riser is within the player's step height.
const sailDeck = [
  [-1.48, 0.24, 0.69, 1.80], [0.24, 0.51, 0.66, 1.58],
  [0.51, 0.78, 0.61, 1.36], [0.78, 1.05, 0.54, 1.14], [1.05, 1.65, 0.42, 0.92],
] as const;
const helmZ = 1.44;
const deckPoint = new THREE.Vector3();
const starterBoatGroup = 'boat:starting-bank';
const seatPosition = new THREE.Vector3();
const bow = new THREE.Vector3(), lineDirection = new THREE.Vector3();
function updateMooring(boat: Boat) {
  if (!boat.mooring?.line.visible) return;
  const { line, post, cleat } = boat.mooring;
  bow.copy(cleat.position);
  bow.y += 0.095 * cleat.scale.y;
  bow.applyQuaternion(boat.root.quaternion).add(boat.root.position);
  lineDirection.subVectors(post, bow);
  line.position.copy(bow);
  line.rotation.set(-Math.atan2(lineDirection.y, Math.hypot(lineDirection.x, lineDirection.z)),
    Math.atan2(lineDirection.x, lineDirection.z), 0, 'YXZ');
  line.scale.z = lineDirection.length();
}
function locateSeat(boat: Boat, out: THREE.Vector3) {
  return out.set(0, seat, 0).applyQuaternion(boat.root.quaternion).add(boat.root.position);
}
function rockHull(boat: Boat, time: number) {
  // The sailboat's walkable planks and its rendered deck share a level frame.
  if (boat.sail) return;
  boat.root.position.y = boat.site.y + 0.035 * Math.sin(time * 1.5 + boat.site.x);
  boat.root.rotation.z = 0.018 * Math.sin(time + boat.site.z);
}
// Half-widths measured on the hull mesh at its 4 m display length, excluding oars and sail.
// Each section is [longitudinal centre, half-length, half-width] in hull space.
const rowHull = [[-0.25, 1.75, 1.002], [1.75, 0.25, 0.653]] as const;
const sailHull = [[-0.25, 1.75, 0.947], [1.75, 0.25, 0.585]] as const;
// Underside sampled from each 4 m hull: longitudinal position, lateral offset,
// keel height and side height above the hull origin at that cross-section.
const rowBottom = [
  [-1.8, 0.73, 0.23, 0.26], [-1.45, 0.83, 0, 0.13], [0, 0.83, 0, 0.13],
  [1, 0.65, 0, 0.15], [1.48, 0.22, 0.07, 0.16], [1.8, 0.15, 0.30, 0.36],
] as const;
const sailBottom = [
  [-1.8, 0.65, 0.03, 0.16], [-1, 0.65, 0, 0.16], [0, 0.65, 0, 0.16],
  [1, 0.37, 0.10, 0.17], [1.65, 0.23, 0.37, 0.47],
] as const;
const hullBounds = new OBB(), obstacleBounds = new OBB();
const nearby: Box[] = [];

export class RiverBoats {
  private readonly underway: THREE.Vector3[] = [];

  /** Positions of moving hulls near the player, refreshed by update. */
  get movingHulls(): readonly THREE.Vector3[] {
    return this.underway;
  }
  private readonly fleet = new Map<string, Boat>();
  private crew?: CourierFigures;
  private sailDeckGeometry?: THREE.BufferGeometry;
  private readonly boatMaterial = makeInkMaterial({ boat: true });
  private aboard?: Boat;
  private oarGeometry?: THREE.BufferGeometry;
  private oarlockGeometry?: THREE.BufferGeometry;
  private ropeGeometry?: THREE.BufferGeometry;
  private cleatGeometry?: THREE.BufferGeometry;
  private readonly drive = (dt: number) => {
    const boat = this.aboard!;
    const { input, player } = this.ctx;
    const throttle = Number(input.held('forward')) - Number(input.held('back'));
    const steering = Number(input.held('left')) - Number(input.held('right'));
    const yaw = boat.root.rotation.y;
    this.move(boat, throttle * (throttle < 0 ? 2 : 5), yaw + steering * 1.3 * dt, dt);
    player.yaw += wrap(boat.root.rotation.y - yaw);
    rockHull(boat, this.ctx.state.clock);
    this.row(boat, dt, boat.speed, wrap(boat.root.rotation.y - yaw) / Math.max(dt, 0.001), true);
    player.rowing = boat.oars ? boat.stroke : undefined;
    if (boat.sail) {
      player.position.set(0, 0.92, helmZ).multiplyScalar(boat.site.width / 4);
      boat.root.localToWorld(player.position);
    } else locateSeat(boat, player.position);
    return { yaw: boat.root.rotation.y + Math.PI, roll: -boat.root.rotation.z, standing: !!boat.sail };
  };

  constructor(
    private ctx: GameContext,
    private parent: THREE.Group,
    private material: THREE.Material,
    private physics: PhysicsWorld,
  ) {}

  addChunk(chunk: WildChunk, sites: readonly CountrySite[]): () => void {
    const releases = sites.map((site) => this.add(site));
    // One river worker per stretch, anchored to the river rather than random land cells.
    if (chunk.hasWater && chunk.cz % 4 === 0) {
      const size = chunk.cell * chunk.n;
      const z = chunk.z0 + size / 2;
      const lane = Math.round((chunk.x0 + size / 2 - RIVER_ORIGIN) / RIVER_LANE);
      const w = this.ctx.wilderness;
      const river = w.riverAt(lane, z);
      const riverOk =
        !w.planet ||
        (chunk.cz === 0 && lane === 0) ||
        (!isDesert(w, river.x, z, 0.5) &&
          hasHumanPresence(w, river.x, z, {
            pathDist: pathsOf(w).edgeDistance(river.x, z),
            townRange: 380,
            roadRange: 95,
          })) ||
        rareException(w.seed, 'river-worker-wild', river.x, z, 0.008);
      if (riverOk && river.half > 0 && river.x >= chunk.x0 && river.x < chunk.x0 + size && (w.planet?.shore(river.x, z) ?? 0) >= 0) {
        const next = this.ctx.wilderness.riverAt(lane, z + 4);
        const yaw = Math.atan2(next.x - river.x, 4);
        const site: CountrySite = {
          model: 'sea_rowboat_large',
          x: river.x,
          y: WATER_LEVEL - 0.18,
          z,
          yaw,
          width: 4,
        };
        if (this.clear(site.x, z, yaw, '')) releases.push(this.add(site, lane));
        // A spare boat near the starting bank makes sailing discoverable on foot.
        if (chunk.cz === 0 && lane === 0 && !sites.length && !this.fleet.has(starterBoatGroup)) {
          for (let offset = river.half; offset >= 3; offset -= 1) {
            const x = river.x - offset;
            if (!this.clear(x, z, yaw, '')) continue;
            releases.push(this.add({ ...site, x }, undefined, starterBoatGroup));
            break;
          }
        }
      }
    }
    return () => releases.forEach((release) => release());
  }

  private add(site: CountrySite, lane?: number, group = 'boat:' + site.x + ',' + site.z): () => void {
    if (this.fleet.has(group)) return () => {};
    const root = new THREE.Group();
    root.position.set(site.x, site.y, site.z);
    root.rotation.y = site.yaw;
    const crewSeed = hashAt(this.ctx.wilderness.seed, 'boat-crew-look', site.x, site.z);
    const boat: Boat = {
      crewLook: defaultLook(crewSeed % 3 === 0 ? CHARACTER_KEYS[Math.floor(crewSeed / 3) % CHARACTER_KEYS.length]! : 'boatman'),
      root,
      site,
      group,
      lane,
      direction: 1,
      backoffTime: 0,
      scanDelay: 0,
      speed: 0,
      wake: 0,
      visited: false,
      stroke: { left: 0, right: 0 },
      submerged: [false, false],
      off: () => {},
    };
    this.fleet.set(group, boat);
    void countryTemplate(site.model)
      .then((base) => {
        if (this.fleet.get(group) !== boat) return;
        const model = base.clone(true);
        const size = new THREE.Box3().setFromObject(model, true).getSize(new THREE.Vector3());
        if (size.x > size.z) model.rotation.y += Math.PI / 2;
        model.scale.multiplyScalar(site.width);
        model.traverse((node) => {
          if (node instanceof THREE.Mesh) node.material = this.boatMaterial;
        });
        const sail = site.model === 'sea_boat_sail_a' ? model.getObjectByName('sail') : undefined;
        if (sail) {
          model.updateMatrixWorld(true);
          // Step the rig aft, supported by a mast on the quarterdeck, leaving the bow clear.
          const scale = site.width / 4;
          const shift = new THREE.Vector3(0, 2.85 * scale, -1.72 * scale);
          const oldOrigin = sail.getWorldPosition(new THREE.Vector3());
          sail.position.copy(sail.parent!.worldToLocal(oldOrigin.add(shift)));
          model.updateMatrixWorld(true);
          boat.sail = new THREE.Box3().setFromObject(sail, true);
          if (!this.sailDeckGeometry) {
            const g = new GeometryBuilder(), wood = color('brown');
            const faces = { px: wood, nx: wood, py: wood, ny: wood, pz: wood, nz: wood };
            for (const [aft, fore, half, top] of sailDeck)
              g.box({ x: -half, y: top - 0.24, z: aft }, { x: half, y: top, z: fore }, faces);
            g.box({ x: -0.10, y: 1.78, z: -1.30 }, { x: 0.10, y: 3.85, z: -1.10 }, faces);
            this.sailDeckGeometry = g.build();
          }
          const deck = new THREE.Mesh(this.sailDeckGeometry, this.boatMaterial);
          deck.scale.setScalar(scale);
          root.add(deck);
        }
        root.add(model);
        if (site.model === 'sea_rowboat_large') {
          const originalPaddles = model.getObjectByName('paddles');
          if (originalPaddles) originalPaddles.visible = false;
          const stowed = new THREE.Group();
          stowed.name = 'stowed-oars';
          root.add(stowed);
          boat.stowed = stowed;
          const frame = new THREE.Group();
          frame.name = 'working-oars';
          frame.position.y = seat;
          frame.visible = false;
          root.add(frame);
          // Each shaft swings between two thole pins fixed to the gunwale.
          // The pilot and the river worker sit facing opposite ends of the boat.
          if (!this.oarlockGeometry) {
            const g = new GeometryBuilder(), wood = color('brown');
            const faces = { px: wood, nx: wood, py: wood, ny: wood, pz: wood, nz: wood };
            const pin = new THREE.Vector3();
            for (const side of [-1, 1]) {
              oarPin(pin, side);
              g.box({ x: pin.x - 0.056, y: pin.y - 0.09, z: pin.z - 0.09 },
                { x: pin.x + 0.056, y: pin.y - 0.032, z: pin.z + 0.09 }, faces);
              for (const z of [pin.z - 0.065, pin.z + 0.065]) {
                g.box({ x: pin.x - 0.02, y: pin.y - 0.04, z: z - 0.018 },
                  { x: pin.x + 0.02, y: pin.y + 0.075, z: z + 0.018 }, faces);
              }
            }
            this.oarlockGeometry = g.build();
          }
          const locks = new THREE.Mesh(this.oarlockGeometry, this.boatMaterial);
          locks.name = 'oarlocks';
          locks.rotation.y = lane === undefined ? Math.PI : 0;
          locks.position.y = seat;
          root.add(locks);
          if (!this.oarGeometry) {
            const g = new GeometryBuilder();
            const wood = color('brown');
            const shaft = new THREE.CylinderGeometry(0.022, 0.027, 1.96, 12)
              .rotateZ(-Math.PI / 2).translate(0.17, 0, 0);
            const blade = new THREE.SphereGeometry(1, 24, 12)
              .scale(0.33, 0.021, 0.105).translate(1.34, 0, 0);
            for (const part of [shaft, blade]) {
              g.meshSmooth(part, new THREE.Matrix4(), wood);
              part.dispose();
            }
            this.oarGeometry = g.build();
          }
          for (const sign of [-1, 1]) {
            const oar = new THREE.Mesh(this.oarGeometry, this.boatMaterial);
            oarPin(oar.position, sign);
            frame.add(oar);
            // Lay each paddle across the 0.56 m thwarts with its blade toward the stern.
            const storedOar = oar.clone();
            storedOar.rotation.y = Math.PI / 2;
            storedOar.position.set(sign * 0.38, 0.589, 0.17);
            stowed.add(storedOar);
          }
          boat.oars = frame;
        }
        this.parent.add(root);
        if (site.landing) {
          const { dx, dz, deck } = site.landing;
          if (!this.ropeGeometry) {
            const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(),
              new THREE.Vector3(0, -0.18, 0.5), new THREE.Vector3(0, 0, 1));
            const tube = new THREE.TubeGeometry(curve, 8, 0.022, 5, false);
            const builder = new GeometryBuilder();
            builder.meshSmooth(tube, new THREE.Matrix4(), color('sand'));
            this.ropeGeometry = builder.build();
            tube.dispose();
          }
          const line = new THREE.Mesh(this.ropeGeometry, this.material);
          line.name = 'mooring-line';
          this.parent.add(line);
          if (!this.cleatGeometry) {
            const g = new GeometryBuilder(), wood = color('brown');
            const faces = { px: wood, nx: wood, py: wood, ny: wood, pz: wood, nz: wood };
            g.box({ x: -0.04, y: -0.015, z: -0.04 }, { x: 0.04, y: 0.11, z: 0.04 }, faces);
            g.box({ x: -0.13, y: 0.10, z: -0.04 }, { x: 0.13, y: 0.15, z: 0.04 }, faces);
            this.cleatGeometry = g.build();
          }
          const cleat = new THREE.Mesh(this.cleatGeometry, this.boatMaterial);
          cleat.name = 'bow-cleat';
          cleat.scale.setScalar(site.width / 4);
          cleat.position.set(0, site.model === 'sea_rowboat_large' ? 0.897 : 0.955, 1.9)
            .multiplyScalar(cleat.scale.x);
          root.add(cleat);
          boat.mooring = { line, cleat, post: new THREE.Vector3(site.x + dx * 1.9 + dz * 0.52,
            deck + 0.27, site.z + dz * 1.9 - dx * 0.52) };
          updateMooring(boat);
        }
        this.collider(boat);
        if (lane !== undefined) return;
        const ctx = this.ctx;
        const canBoard = () => !ctx.player.pilotBoat && !ctx.combat.infected && !ctx.player.flying &&
          !ctx.arena?.inside && this.boardingPathClear(boat);
        const sailAction = () => {
          if (ctx.player.pilotBoat === this.drive && this.aboard === boat) return '松开船舵';
          if (!canBoard()) return null;
          const p = root.worldToLocal(deckPoint.copy(ctx.player.position)).divideScalar(site.width / 4);
          const section = sailDeck.find(([aft, fore, half, top]) =>
            p.z >= aft - 0.12 && p.z <= fore + 0.12 && Math.abs(p.x) <= half + 0.12 && Math.abs(p.y - top) < 0.32);
          if (!section) return '登船';
          return p.z >= 1.04 ? '掌舵' : '下船';
        };
        boat.off = ctx.interactions.add({
          observationName: boat.sail ? '大帆船' : '小船',
          get scene() {
            return sceneKey(ctx.scenes.active.ref);
          },
          pos: root.position,
          radius: 3.6,
          showPrompt: label => label === '登船' || label === '驾驶船只',
          label: () => boat.sail ? sailAction() :
            this.aboard === boat && ctx.player.pilotBoat === this.drive
              ? '下船'
              : canBoard()
                ? '驾驶船只'
                : null,
          activate: () => {
            if (boat.sail) {
              const action = sailAction();
              if (!action) return;
              if (action === '下船') { this.disembark(boat); return; }
              if (action === '松开船舵') {
                ctx.player.teleport(ctx.player.position.clone(), ctx.player.yaw);
                this.aboard = undefined;
                boat.speed = 0;
                return;
              }
              boat.visited = true;
              const boarding = action === '登船';
              const at = deckPoint.set(0, boarding ? 1.82 : 0.92, boarding ? -0.48 : helmZ)
                .multiplyScalar(site.width / 4);
              ctx.player.teleport(root.localToWorld(at), root.rotation.y + Math.PI);
              if (boarding) {
                ctx.events.emit('toast', { text: '船头按 E 掌舵或松舵，回到甲板中部按 E 下船', seconds: 3 });
                return;
              }
              if (boat.mooring) boat.mooring.line.visible = false;
              ctx.player.pilotBoat = this.drive;
              this.aboard = boat;
              return;
            }
            if (this.aboard === boat && ctx.player.pilotBoat === this.drive) {
              this.disembark(boat);
              return;
            }
            if (!canBoard()) return;
            boat.visited = true;
            if (boat.mooring) boat.mooring.line.visible = false;
            ctx.player.teleport(root.position.clone().setY(WATER_LEVEL + 0.29), root.rotation.y + Math.PI);
            ctx.player.pilotBoat = this.drive;
            this.aboard = boat;
            ctx.events.emit('toast', { text: 'W / S 前进、倒船 · A / D 转向 · E 下船', seconds: 3 });
          },
        });
      })
      .catch((error) => console.warn('Unable to load boat', site.model, error));
    return () => {
      if (!boat.visited) this.remove(boat);
    };
  }

  private boardingPathClear(boat: Boat): boolean {
    const player = this.ctx.player.position;
    const hull = boat.root.position;
    const direction = max.set(hull.x - player.x, WATER_LEVEL + 0.29 - player.y, hull.z - player.z);
    const distance = direction.length();
    if (distance < 0.001) return true;
    direction.multiplyScalar(1 / distance);
    const skipHull = (box: Box) => box.group === boat.group;
    for (const height of [0.45, 1.05]) {
      const origin = min.set(player.x, player.y + height, player.z);
      if (this.physics.raycast(origin, direction, distance, skipHull)) return false;
    }
    return true;
  }

  private collider(b: Boat): void {
    const { x, z } = b.root.position;
    this.physics.removeGroup(b.group);
    const yaw = b.root.rotation.y;
    const scale = b.site.width / 4;
    for (const [offset, length, width] of b.sail ? sailHull : rowHull) {
      const cx = x + Math.sin(yaw) * offset * scale, cz = z + Math.cos(yaw) * offset * scale;
      this.physics.addBox(b.group,
        min.set(cx - width * scale, WATER_LEVEL - 0.25, cz - length * scale),
        max.set(cx + width * scale, WATER_LEVEL + 0.3, cz + length * scale), {}, yaw);
    }
    if (b.sail) {
      const box = (aft: number, fore: number, half: number, low: number, top: number, walk: boolean) => {
        const along = (aft + fore) * scale / 2, hz = (fore - aft) * scale / 2;
        const cx = x + Math.sin(yaw) * along, cz = z + Math.cos(yaw) * along;
        this.physics.addBox(b.group, min.set(cx - half * scale, b.site.y + low * scale, cz - hz),
          max.set(cx + half * scale, b.site.y + top * scale, cz + hz), walk ? { tag: 'walk-surface' } : {}, yaw);
      };
      for (const [aft, fore, half, top] of sailDeck) box(aft, fore, half, 0.3, top, true);
      box(-1.30, -1.10, 0.10, 1.78, 3.85, false);
    }
  }

  private row(b: Boat, dt: number, speed: number, turn: number, pilot: boolean) {
    const frame = b.oars;
    if (!frame) return;
    frame.visible = true;
    if (b.stowed) b.stowed.visible = false;
    frame.rotation.y = pilot ? Math.PI : 0;
    const rate = THREE.MathUtils.clamp(speed * 1.9, -4.6, 4.6) * (pilot ? 1 : -1);
    for (const [i, side] of (['left', 'right'] as const).entries()) {
      const sign = i === 0 ? -1 : 1;
      if (Math.abs(speed) < 0.08 && Math.abs(turn) < 0.02)
        b.stroke[side] = THREE.MathUtils.damp(wrap(b.stroke[side]), 0, 5, dt);
      else b.stroke[side] = wrap(b.stroke[side] + (rate + sign * turn * 2.8) * dt);
      const oar = frame.children[i]!;
      oarGrip(handle, sign, b.stroke[side]);
      handle.sub(oar.position).negate().normalize();
      // Sweep around the vertical pin, dip the shaft, then roll the blade about its own axis.
      const feather = (sign * (1 - Math.cos(b.stroke[side])) * Math.PI) / 4;
      oar.rotation.set(feather, Math.atan2(-handle.z, handle.x), Math.asin(handle.y), 'YZX');
      oar.localToWorld(bladeTip.set(1.67, 0, 0));
      const dipped = bladeTip.y < WATER_LEVEL;
      if (dipped && !b.submerged[i] && (Math.abs(speed) > 0.08 || Math.abs(turn) > 0.02)
        && this.ctx.wilderness.heightAt(bladeTip.x, bladeTip.z) < WATER_LEVEL) {
        this.ctx.renderer.ripple(bladeTip.x, bladeTip.z, pilot, 0.4);
        this.ctx.events.emit('boat:oar-entry', {
          at: { x: bladeTip.x, y: WATER_LEVEL, z: bladeTip.z },
          power: Math.min(1, Math.abs(rate + sign * turn * 2.8) / 4.6),
        });
      }
      b.submerged[i] = dipped;
    }
  }

  private clear(x: number, z: number, yaw: number, group: string, boat?: Boat): boolean {
    const s = Math.sin(yaw),
      c = Math.cos(yaw);
    const scale = (boat?.site.width ?? 4) / 4;
    const bottom = (boat?.site.y ?? WATER_LEVEL - 0.18) - 0.03;
    const terrain = this.ctx.wilderness;
    for (const [along, side, keelY, sideY] of boat?.sail ? sailBottom : rowBottom) {
      const px = x + along * scale * s, pz = z + along * scale * c;
      if (terrain.heightAt(px, pz) > bottom + keelY * scale) return false;
      const dx = side * scale * c, dz = -side * scale * s;
      const edge = bottom + sideY * scale;
      if (terrain.heightAt(px + dx, pz + dz) > edge || terrain.heightAt(px - dx, pz - dz) > edge)
        return false;
    }
    for (const [offset, length, width] of boat?.sail ? sailHull : rowHull) {
      if (!this.roomForBox(x + s * offset * scale, z + c * offset * scale, c, s, width * scale,
        length * scale, WATER_LEVEL - 0.18, WATER_LEVEL + 1.55, group)) return false;
    }
    if (!boat?.sail) return true;
    const helm = helmZ * scale, floor = boat.site.y + 0.92 * scale;
    if (this.aboard === boat && !this.roomForBox(x + s * helm, z + c * helm, c, s,
      TUNING.player.halfWidth, TUNING.player.halfWidth, floor, floor + TUNING.player.height, group)) return false;
    const mastZ = -1.20 * scale;
    if (!this.roomForBox(x + s * mastZ, z + c * mastZ, c, s, 0.10 * scale, 0.10 * scale,
      boat.site.y + 1.78 * scale, boat.site.y + 3.85 * scale, group)) return false;
    for (const [aft, fore, half, top] of sailDeck) {
      const along = (aft + fore) * scale / 2;
      if (!this.roomForBox(x + s * along, z + c * along, c, s, half * scale, (fore - aft) * scale / 2,
        boat.site.y + (top - 0.24) * scale, boat.site.y + top * scale, group)) return false;
    }
    const { min: lo, max: hi } = boat.sail;
    const cx = (lo.x + hi.x) / 2, cz = (lo.z + hi.z) / 2, y = boat.root.position.y;
    return this.roomForBox(x + cx * c + cz * s, z - cx * s + cz * c, c, s,
      (hi.x - lo.x) / 2, (hi.z - lo.z) / 2, y + lo.y, y + hi.y, group);
  }

  private roomForBox(x: number, z: number, c: number, s: number, halfWidth: number, halfLength: number,
    low: number, high: number, group: string): boolean {
    const hx = Math.abs(c) * halfWidth + Math.abs(s) * halfLength;
    const hz = Math.abs(s) * halfWidth + Math.abs(c) * halfLength;
    hullBounds.center.set(x, (low + high) / 2, z);
    hullBounds.halfSize.set(halfWidth, (high - low) / 2, halfLength);
    hullBounds.rotation.set(c, 0, s, 0, 1, 0, -s, 0, c);
    for (const box of this.physics.query(min.set(x - hx, low, z - hz), max.set(x + hx, high, z + hz), nearby)) {
      if (box.group === group) continue;
      const { min: lo, max: hi, turn } = box;
      obstacleBounds.center.set((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, (lo.z + hi.z) / 2);
      obstacleBounds.halfSize.set(turn?.hx ?? (hi.x - lo.x) / 2, (hi.y - lo.y) / 2, turn?.hz ?? (hi.z - lo.z) / 2);
      if (turn) obstacleBounds.rotation.set(turn.c, 0, turn.s, 0, 1, 0, -turn.s, 0, turn.c);
      else obstacleBounds.rotation.identity();
      if (hullBounds.intersectsOBB(obstacleBounds)) return false;
    }
    return true;
  }

  private move(b: Boat, speed: number, yaw: number, dt: number): boolean {
    const p = b.root.position;
    b.speed = THREE.MathUtils.damp(b.speed, speed, 2, dt);
    const distance = b.speed * dt;
    if (Math.abs(distance) < 0.00001 && yaw === b.root.rotation.y) return true;
    const dx = Math.sin(yaw) * distance, dz = Math.cos(yaw) * distance;
    const next = this.ctx.wilderness.planet?.advance(p.x, p.z, dx, dz);
    const x = next?.x ?? p.x + dx, z = next?.z ?? p.z + dz;
    const heading = yaw + (next?.turn ?? 0);
    if (!this.clear(x, z, heading, b.group, b)) {
      b.speed = 0;
      // Still allow steering away after the bow touches the bank.
      if (yaw !== b.root.rotation.y && this.clear(p.x, p.z, yaw, b.group, b)) {
        b.root.rotation.y = yaw;
        this.collider(b);
      }
      return false;
    }
    p.x = x;
    p.z = z;
    b.root.rotation.y = heading;
    this.collider(b);
    b.wake -= Math.abs(distance);
    if (b.wake <= 0 && Math.abs(b.speed) > 0.4) {
      const stern = Math.sign(distance) * 1.6;
      this.ctx.renderer.ripple(x - Math.sin(heading) * stern, z - Math.cos(heading) * stern, this.aboard === b);
      b.wake = 1.4;
    }
    return true;
  }

  private disembark(b: Boat): void {
    const p = b.root.position;
    let landing: THREE.Vector3 | undefined;
    let bestRank = -1;
    const half = TUNING.player.halfWidth;
    const skipSupport = (box: Box) => box.group === b.group || box.data.tag !== 'walk-surface';
    const down = { x: 0, y: -1, z: 0 };
    // Check the nearby gunwale first. An oblique approach can leave a narrow jetty
    // between the four principal directions of the boat.
    for (const distance of [1.65, 2.2, 2.7]) {
      for (let step = 0; step < 16; step++) {
        const yaw = b.root.rotation.y + Math.PI / 2 + step * Math.PI / 8;
        const dx = Math.sin(yaw), dz = Math.cos(yaw);
        const x = p.x + dx * distance, z = p.z + dz * distance;
        let floor = this.ctx.wilderness.heightAt(x, z);
        if (floor > WATER_LEVEL + 1) continue;
        const deck = this.physics.raycast(
          { x, y: WATER_LEVEL + 1.01, z }, down, 1.31, skipSupport,
        );
        const onDeck = deck !== null && deck.point.y >= floor;
        if (onDeck) {
          // Leave both feet on the planks. A centre on the edge is not enough.
          if ([-half, half].some(ox => [-half, half].some(oz =>
            !this.physics.raycast({ x: x + ox, y: deck.point.y + 0.03, z: z + oz },
              down, 0.06, skipSupport)))) continue;
          floor = deck.point.y;
        }
        const y = Math.max(floor + 0.05, WATER_LEVEL - 0.68);
        const rank = floor >= WATER_LEVEL ? (onDeck ? 3 : 2) : floor > WATER_LEVEL - 0.68 ? 1 : 0;
        if (rank <= bestRank) continue;
        if (!onDeck) {
          // Compare support across the player's footprint. In deep water the swimmer
          // floats, so only terrain rising into the body matters.
          const support = y - 0.05;
          const uneven = [-half, half].some(ox => [-half, half].some(oz => {
            const ground = this.ctx.wilderness.heightAt(x + ox, z + oz);
            return ground > support + TUNING.player.stepHeight ||
              (rank > 0 && ground < support - TUNING.player.stepHeight);
          }));
          if (uneven) continue;
        }
        if (this.physics.query(min.set(x - half, y, z - half), max.set(x + half, y + TUNING.player.height, z + half)).length)
          continue;
        const skipHull = (box: Box) => box.group === b.group || (onDeck && box === deck.box);
        if ([0.45, 1.05].some(h => this.physics.raycast(
          { x: p.x, y: WATER_LEVEL + h, z: p.z }, { x: dx, y: 0, z: dz }, distance, skipHull,
        ))) continue;
        landing = new THREE.Vector3(x, y, z);
        bestRank = rank;
      }
      if (bestRank === 3) break;
    }
    if (landing) {
      this.ctx.player.teleport(landing);
      if (b.mooring && Math.hypot(p.x - b.site.x, p.z - b.site.z) <= 0.45 &&
        Math.abs(wrap(b.root.rotation.y - b.site.yaw)) < 0.35) {
        b.mooring.line.visible = true;
        updateMooring(b);
      }
      this.aboard = undefined;
      b.speed = 0;
      return;
    }
    this.ctx.events.emit('toast', { text: '这里没有下船的空间', seconds: 2 });
  }

  update(dt: number): void {
    this.underway.length = 0;
    if (this.ctx.player.pilotBoat !== this.drive) this.aboard = undefined;
    this.crew?.begin();
    const t = this.ctx.state.clock;
    let approaching: Boat | undefined;
    let nearest = 220 ** 2;
    for (const b of this.fleet.values()) {
      const p = b.root.position;
      if (!b.root.parent) continue;
      const distance = p.distanceToSquared(this.ctx.player.position);
      if (distance > 120 ** 2) {
        if (dt > 0 && b.lane !== undefined && distance < nearest) {
          approaching = b;
          nearest = distance;
        }
        continue;
      }
      rockHull(b, t);
      updateMooring(b);
      if (b.lane === undefined) {
        if (this.aboard === b && Math.abs(b.speed) > 0.25) this.underway.push(p);
        if (b.oars && this.aboard !== b) {
          b.oars.visible = false;
          if (b.stowed) b.stowed.visible = true;
        }
        continue;
      }
      const patrolReach = 26;
      const cruiseSpeed = 1.7;
      if ((p.z - b.site.z) * b.direction >= patrolReach) b.direction *= -1;
      const targetZ = p.z + b.direction * 5;
      const channel = this.ctx.wilderness.riverAt(b.lane, targetZ);
      if (b.bypass && (b.bypass.direction !== b.direction || (p.z - b.bypass.untilZ) * b.direction >= 0))
        b.bypass = undefined;
      b.scanDelay -= dt;
      if (!b.bypass && b.scanDelay <= 0 && b.backoffTime <= 0) {
        b.scanDelay = 0.4;
        const forward = Math.atan2(channel.x - p.x, targetZ - p.z);
        if (!this.clear(channel.x, targetZ, forward, b.group, b)) {
          for (const offset of [3, -3, 5, -5]) {
            if (Math.abs(offset) + 1 > channel.half) continue;
            const nextX = channel.x + offset;
            const bearing = Math.atan2(nextX - p.x, targetZ - p.z);
            if (this.clear(nextX, targetZ, bearing, b.group, b) &&
              this.clear((nextX + p.x) / 2, (targetZ + p.z) / 2, bearing, b.group, b)) {
              b.bypass = { offset, untilZ: targetZ + b.direction * 5, direction: b.direction };
              break;
            }
          }
        }
      }
      const targetX = channel.x + (b.bypass?.offset ?? 0);
      const heading = Math.atan2(targetX - p.x, targetZ - p.z);
      const turn = wrap(heading - b.root.rotation.y);
      const yaw = b.root.rotation.y + THREE.MathUtils.clamp(turn, -dt, dt);
      const before = b.root.rotation.y;
      // Ease off the oars before the end of the reach; resume pulling as the bow comes around.
      const remaining = patrolReach - (p.z - b.site.z) * b.direction;
      const approachSpeed = THREE.MathUtils.lerp(0.55, cruiseSpeed, THREE.MathUtils.smoothstep(remaining, 0, 4));
      const targetSpeed = approachSpeed * Math.max(0, Math.cos(turn));
      if (b.backoffTime > 0) {
        // Pull astern before swinging the beam past the obstruction.
        const moved = this.move(b, -1.1, before, dt);
        b.backoffTime = moved ? Math.max(0, b.backoffTime - dt) : 0;
      } else if (!this.move(b, targetSpeed, yaw, dt)) {
        if (Math.abs(turn) < Math.PI / 2) b.direction *= -1;
        b.backoffTime = 1.5;
      }
      this.row(b, dt, b.speed, wrap(b.root.rotation.y - before) / Math.max(dt, 0.001), false);
      if (Math.abs(b.speed) > 0.25) this.underway.push(p);
      this.crew ??= new CourierFigures(this.parent, this.material, false, 'rower');
      locateSeat(b, seatPosition);
      this.crew.draw(b.crewLook, {
        x: seatPosition.x,
        y: seatPosition.y,
        z: seatPosition.z,
        yaw: b.root.rotation.y,
        rowing: b.stroke,
        pitch: 0,
        walk: 0,
        stride: 0,
        air: false,
        glide: false,
        hurt: 0,
        dying: -1,
        t,
        rest: { sitting: 1, lying: 0, groundPitch: 0, groundRoll: b.root.rotation.z },
      });
    }
    this.crew?.end();
    if (approaching) {
      this.crew ??= new CourierFigures(this.parent, this.material, false, 'rower');
      this.crew.prepareRower(approaching.crewLook);
    }
  }

  private remove(b: Boat): void {
    b.off();
    this.physics.removeGroup(b.group);
    b.root.removeFromParent();
    b.mooring?.line.removeFromParent();
    this.fleet.delete(b.group);
  }

  dispose(): void {
    if (this.ctx.player.pilotBoat === this.drive) this.ctx.player.pilotBoat = undefined;
    for (const b of this.fleet.values()) this.remove(b);
    this.crew?.dispose();
    this.sailDeckGeometry?.dispose();
    this.boatMaterial.dispose();
    this.oarGeometry?.dispose();
    this.oarlockGeometry?.dispose();
    this.ropeGeometry?.dispose();
    this.cleatGeometry?.dispose();
  }
}
