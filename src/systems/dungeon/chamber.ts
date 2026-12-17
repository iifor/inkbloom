import { Relic } from './relic';
import * as T from 'three';
import type { Input } from '@/engine/input/input';
import { PhysicsWorld, makeBody } from '@/engine/physics/world';
import { disposeTree } from '@/engine/resources';
import { Light } from './light';
import { Garden, type GardenPacket } from './garden';
import { Craft, tau } from './craft';

import { Plan, Trails, start, end, destinations, stories, type Tile } from './routes';
const brass = 0xf3bd64,
  bronze = 0x926035;

type Lamp = {
  at: T.Vector3;
  lit: boolean;
  jewel: T.Mesh<T.SphereGeometry, T.ShaderMaterial>;
  halo: T.Sprite;
  atTime: number;
  wave: T.Mesh<T.RingGeometry, T.MeshBasicMaterial>;
  wisp: T.Sprite;
};
type Control = Pick<Input, 'takeLook' | 'pressed' | 'held'>;
function glowMap() {
  const data = new Uint8Array(64 * 64 * 4);
  for (let i = 0; i < 4096; i++) {
    const radius = Math.hypot((i % 64) - 31.5, Math.floor(i / 64) - 31.5) / 32;
    data.set([255, 255, 255, Math.round(255 * Math.max(0, 1 - radius) ** 3)], i * 4);
  }
  const texture = new T.DataTexture(data, 64, 64);
  texture.magFilter = T.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** Local, first-person exploration. Neither actor nor collision queries
 * share coordinates with the map outside the threshold. */
export class Chamber {
  readonly scene = new T.Scene();
  readonly camera = new T.PerspectiveCamera(68, 16 / 9, 0.055, 280);
  readonly physics = new PhysicsWorld(4);
  readonly body = makeBody(start, 0.32, 1.7, 0.36);
  readonly lamps: Lamp[] = [];

  private readonly glow = glowMap();
  private readonly fx: Light;
  private readonly garden: Garden;
  private readonly litColor = new T.Color();
  private readonly wheel = new T.Group();
  readonly plan: Plan;
  private trails!: Trails;
  readonly echoes: Relic[] = [];
  private readonly checkpoint = start.clone();
  private readonly gateGroup = new T.Group();
  private readonly approach = end.clone().add(new T.Vector3(0, 0, 1.5));
  private readonly target = new T.Vector3();
  destination = 0;
  get walkableArea() {
    return this.trails.area;
  }
  get facing() {
    return this.yaw;
  }
  private readonly door = new T.Group();
  private readonly dawn = new T.Group();
  private readonly runes: T.Mesh<T.SphereGeometry, T.MeshBasicMaterial>[] = [];
  readonly waypoint = new T.Vector3();
  private readonly motes = new T.BufferAttribute(new Float32Array(38 * 3), 3);
  heading = '';
  progress = 0;
  private yaw = 0;
  private pitch = -0.115;
  private time = 0;
  private message = '';
  private until = 0;
  goal = '寻找三盏境灯';
  hint = '';
  constructor(
    readonly variant: number,
    seed: number,
    noise?: Uint8Array,
  ) {
    this.fx = new Light(this.scene, variant, this.camera, noise);
    this.litColor.setHex(this.fx.theme.light);
    this.plan = new Plan(variant, seed);
    this.garden = new Garden(this.fx, variant, seed, this.plan, this.glow, this.physics);
    if (variant === 0) this.body.pos.x = -0.81;
    if (variant === 1) this.pitch = 0.015;
    const trail = new T.Points(
      new T.BufferGeometry().setAttribute('position', this.motes),
      new T.PointsMaterial({
        color: variant === 2 ? 0xffe8b8 : 0xffdc7a,
        size: 0.094,
        map: this.glow,
        transparent: true,
        depthWrite: false,
        blending: T.AdditiveBlending,
      }),
    );
    trail.frustumCulled = false;
    this.scene.add(trail);
    this.gateGroup.position.z = end.z + 22;
    this.gateGroup.add(this.wheel, this.door, this.dawn);
    this.scene.add(this.gateGroup);
  }
  buildFloor() {
    for (const { x, y, z } of this.plan.tiles) {
      this.physics.addBox(
        'path',
        { x: x - 3, y: -1.5, z: z - 3 },
        { x: x + 3, y, z: z + 3 },
        { tag: 'walk-surface' },
      );
    }
    for (const z of [end.z + 0.12, start.z + 1.97])
      for (const x of [-2.12, 2.12]) {
        this.physics.addBox('jamb', { x: x - 0.32, y: 0, z: z - 0.32 }, { x: x + 0.32, y: 4, z: z + 0.32 });
      }
    this.physics.addBox('threshold', { x: -3, y: -1, z: end.z - 0.22 }, { x: 3, y: 4.2, z: end.z + 0.02 });
  }
  private makeLamp({ x: cx, y, z }: Tile) {
    const x = cx + (cx > 0 ? 1.45 : -1.45);
    const { rock: m, glow: g, t } = this.garden;
    const at = new T.Vector3(x, y, z);
    this.physics.addBox('lamp', { x: x - 0.46, y, z: z - 0.46 }, { x: x + 0.46, y: y + 1.1, z: z + 0.46 });
    // Inlaid compass around a lotus cup, turned bronze stem and a pierced brass crown.
    const ring = (group: Craft, r: number, w: number, h: number, col: number) =>
      group.shape(new T.TorusGeometry(r, w, 6, 56), col, x, y + h, z, Math.PI / 2);
    for (const r of [0.79, 0.855, 1.05]) ring(m, r, 0.013, 0.019, brass);
    for (let j = 0; j < 24; j++) {
      const a = (tau * j) / 24,
        s = Math.sin(a),
        c = Math.cos(a);
      m.box(brass, x + s * 0.95, y + 0.021, z + c * 0.95, 0.023, 0.013, j % 3 ? 0.08 : 0.21, a);
    }
    m.lathe(
      [0x354755, 0x803528, 0x244d59][this.variant]!,
      x,
      y,
      z,
      [
        [0.76, 0],
        [0.76, 0.095],
        [0.68, 0.16],
        [0.61, 0.19],
        [0.55, 0.28],
        [0.47, 0.32],
        [0.38, 0.37],
        [0.29, 0.73],
        [0.37, 0.82],
        [0.51, 0.93],
        [0.45, 1.04],
        [0, 1.06],
      ],
      12,
    );
    for (const [h, r] of [
      [0.13, 0.72],
      [0.31, 0.5],
      [0.46, 0.375],
      [0.65, 0.345],
      [0.78, 0.38],
      [0.96, 0.51],
    ] as const) {
      m.lathe(
        brass,
        x,
        y + h,
        z,
        [
          [r - 0.05, -0.048],
          [r, 0.0],
          [r, 0.028],
          [r - 0.08, 0.07],
        ],
        12,
      );
    }
    for (let i = 0; i < 12; i++) {
      const a = (tau * i) / 12,
        s = Math.sin(a),
        c = Math.cos(a);
      if (this.variant === 0) {
        // Faceted calcite supported by a copper cage.
        const h = i % 2 ? 0.145 : 0.254;
        m.rod(
          brass,
          [x + 0.31 * s, y + 0.78, z + 0.31 * c],
          [x + 0.51 * s, y + 1.06, z + 0.51 * c],
          0.048,
          0.03,
        );
        m.shape(
          new T.OctahedronGeometry(1).scale(0.105, h, 0.105),
          i % 2 ? 0x63a899 : 0x438e9c,
          x + s * 0.465,
          y + 1.08,
          z + c * 0.465,
          0.32 * c,
          a,
          -0.32 * s,
        );
        g.shape(new T.OctahedronGeometry(0.044), 0x81edde, x + s * 0.529, y + 1.09 + h, z + c * 0.529);
      } else if (this.variant === 1) {
        const ray = i % 2 ? 0.66 : 0.86;
        const tip: [number, number, number] = [x + ray * s, y + (i % 2 ? 1.11 : 1.27), z + ray * c];
        for (const dir of [-1, 1]) {
          m.triangle(
            brass,
            [x + s * 0.24, y + 0.86, z + c * 0.24],
            [x + 0.51 * s + dir * 0.129 * c, y + 1.05, z + 0.51 * c - dir * 0.129 * s],
            tip,
            0.55,
            1,
            1.65,
          );
        }
        g.rod(t.fire, [x + 0.35 * s, y + 1.105, z + 0.35 * c], tip, 0.021, 0.005);
      } else {
        // Each petal is curved across its width as well as along its midrib.
        for (const inner of [false, true]) {
          const b = a + (inner ? 0.26 : 0);
          const petal = (f: number, v: number): [number, number, number] => {
            const r = 0.13 + (inner ? 0.33 : 0.58) * Math.sin(f * 1.57),
              w = Math.sin(f * Math.PI) ** 0.68 * v * (inner ? 0.124 : 0.166);
            return [
              x + r * Math.sin(b) + w * Math.cos(b),
              y + (inner ? 1 : 0.88) + f * f * 0.45 + Math.abs(w) * 0.45,
              z + r * Math.cos(b) - w * Math.sin(b),
            ];
          };
          for (let j = 0; j < 7; j++)
            for (const v of [-1, 1]) {
              const f = j / 7,
                k = (j + 1) / 7;
              (inner ? g : m).quad(
                inner ? 0xff99be : 0xb14986,
                petal(f, 0),
                petal(f, v),
                petal(k, v),
                petal(k, 0),
                0.23 + f,
                0.23 + k,
              );
            }
        }
      }
      m.rod(bronze, [x + 0.39 * s, y + 0.4, z + 0.39 * c], [x + 0.34 * s, y + 0.75, z + 0.34 * c], 0.03);
    }
    ring(g, 0.37, 0.021, 1.065, t.fire);
    if (this.variant === 0) ring(m, 0.51, 0.021, 1.046, brass);
    if (this.variant === 1) {
      ring(m, 0.548, 0.033, 1.027, brass);
      ring(g, 0.468, 0.026, 1.087, t.fire);
    }
    const jewel = new T.Mesh(
      new T.SphereGeometry(1, 28, 28),
      new T.ShaderMaterial({
        uniforms: { clock: this.fx.clock, tint: { value: new T.Color(t.fire) }, phase: { value: z } },
        vertexShader: `uniform float clock,phase;varying float h;varying vec3 facing;
       void main(){
         vec3 p=position;
         h=uv.y;
         float w=phase+clock*4.-h*6.;
         p.x+=h*h*.075*sin(w);
         p.z+=h*h*.053*cos(w*1.7);
         facing=normalMatrix*normal;
         gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
       }`,
        fragmentShader: `uniform vec3 tint;varying float h;varying vec3 facing;
       void main(){
          float core=pow(clamp(normalize(facing).z,0.,1.),2.);
          float heart=core*(1.-smoothstep(.18,.68,h));
          gl_FragColor=vec4(tint*(.32+.55*core+.19*h)+vec3(1.,.94,.8)*heart,1.);
       }`,
      }),
    );
    // The flame narrows above its wick. The normals retain the round inner core.
    const p = jewel.geometry.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const h = p.getY(i),
        w = 0.17 * (1 - 0.59 * h);
      p.setXYZ(i, p.getX(i) * w + 0.074 * h * h * h, h * 0.323, p.getZ(i) * w);
    }
    const halo = this.garden.aura(x, y + 1.48, z, 2.12, t.fire, 0.58);
    const wisp = this.garden.aura(x, y + 1.48, z, 1.17, t.light, 1.7);
    const wave = new T.Mesh(
      new T.RingGeometry(0.955, 1, 64),
      new T.MeshBasicMaterial({
        color: t.light,
        transparent: true,
        depthWrite: false,
        side: T.DoubleSide,
        blending: T.AdditiveBlending,
      }),
    );
    wave.rotation.x = -Math.PI / 2;
    wave.position.set(x, y + 0.082, z);
    this.scene.add(jewel, wave);
    this.fx.lamps[this.lamps.length]!.set(x, y + 1.49, z, 0);
    this.lamps.push({ at, lit: false, jewel, halo, wisp, wave, atTime: -10 });
  }
  private portal() {
    const m = new Craft(),
      g = new Craft(),
      t = this.fx.theme;
    const wheel = new Craft(),
      door = new Craft();
    for (const r of [1.38, 1.65, 1.79]) {
      m.shape(new T.TorusGeometry(r, 0.068, 8, 80), brass, 0, 1.99, -21.91);
      wheel.shape(new T.TorusGeometry(r, 0.016, 6, 80), t.fire, 0, 0, 0);
    }
    for (let i = 0; i < 36; i++) {
      const a = (i * tau) / 36,
        s = Math.sin(a),
        c = Math.cos(a);
      wheel.shape(
        new T.BoxGeometry(0.032, i % 3 ? 0.09 : 0.195, 0.036),
        t.fire,
        1.51 * s,
        1.51 * c,
        0,
        0,
        0,
        -a,
      );
      if (i % 3 === 0)
        m.shape(
          new T.OctahedronGeometry(1).scale(0.083, 0.3, 0.087),
          brass,
          s * 1.78,
          1.99 + c * 1.78,
          -21.83,
          0,
          0,
          -a,
        );
    }
    wheel.mount(this.wheel, this.fx.luminous);
    this.wheel.position.set(0, 1.99, -21.81);
    for (let i = -9; i <= 9; i++) {
      const h = Math.sqrt(1.38 ** 2 - (i * 0.145) ** 2);
      door.box(0x482630, i * 0.145, 1.99, -21.99, 0.138, h * 2, 0.11);
    }
    for (let i = 0; i < 3; i++) {
      const a = (i * tau) / 3;
      const x = 0.81 * Math.sin(a),
        y = 1.99 + 0.81 * Math.cos(a);
      door.shape(new T.TorusGeometry(0.23, 0.034, 8, 36), brass, x, y, -21.83);
      const rune = new T.Mesh(
        new T.SphereGeometry(0.141, 16, 12),
        new T.MeshBasicMaterial({ color: 0x573d40 }),
      );
      rune.position.set(x, y, -21.83);
      this.runes.push(rune);
      this.door.add(rune);
    }
    door.mount(this.door, this.fx.stone);
    g.shape(new T.CircleGeometry(1.41, 72), 0x18324a, 0, 1.99, -22.16);
    m.mount(this.gateGroup, this.fx.stone);
    g.mount(this.gateGroup, this.fx.luminous);
    const portal = new T.Mesh(
      new T.CircleGeometry(1.392, 72),
      new T.ShaderMaterial({
        uniforms: {
          t: this.fx.clock,
          tint: { value: new T.Color(t.light) },
          noise: { value: this.fx.noise },
        },
        vertexShader: `varying vec2 v;void main(){v=uv-.5;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
        fragmentShader: `varying vec2 v;uniform float t;uniform vec3 tint;uniform sampler2D noise;
       void main(){
         float r=2.*length(v);
         float a=atan(v.y,v.x)+r*5.-t*.63;
         vec2 u=vec2(cos(a),sin(a))*r;
         float n=texture2D(noise,u*.62).r;
         float silk=texture2D(noise,u*.4+vec2(.02*t,n*.12)).g;
         float curl=pow(max(0.,cos(a*3.+n*3.+silk)),8.)*r*(1.-r);
         vec3 sky=mix(tint*.085,tint*.87,n*n+silk*.21);
         vec3 glint=vec3(.95,.87,.69)*(pow(r,15.)+.74*exp(-r*r*14.)+curl*.57);
         gl_FragColor=vec4(sky+glint,1.);
       }`,
      }),
    );
    portal.position.set(0, 1.99, -21.91);
    // A billboard slices through the disc when viewed from the side.
    const veil = new T.Mesh(
      new T.PlaneGeometry(7.8, 7.8),
      new T.MeshBasicMaterial({
        map: this.glow,
        color: t.light,
        blending: T.AdditiveBlending,
        opacity: 0.36,
        transparent: true,
        depthWrite: false,
      }),
    );
    veil.position.set(0, 1.99, -21.88);
    this.dawn.add(portal, veil);
  }
  *buildSections(packet?: GardenPacket) {
    if (packet) yield* this.garden.restore(packet);
    else yield* this.garden.build();
    yield* this.garden.playEffects();
    for (const tile of this.plan.lamps) {
      this.makeLamp(tile);
      yield;
    }
    for (const tile of this.plan.echoes) {
      const { x, y, z } = tile;
      this.echoes.push(new Relic(tile, this.variant, this.echoes.length, this.garden, this.fx));
      this.physics.addBox('echo', { x: x - 0.38, y, z: z - 0.38 }, { x: x + 0.38, y: y + 0.85, z: z + 0.38 });
      yield;
    }
    this.portal();
    yield;
    this.garden.flush();
    yield;
    this.fx.ground.bake(this.physics);
    yield;
    this.trails = new Trails(this.plan, this.physics);
    yield;
    this.describe();
    this.animate(0);
  }
  prepare(renderer: T.WebGLRenderer, next: () => Promise<void>) {
    return this.fx.prepare(renderer, this.camera, next);
  }

  reset() {
    Object.assign(this.body, makeBody(start, 0.32, 1.7, 0.36));
    if (this.variant === 0) this.body.pos.x = -0.81;
    this.checkpoint.copy(start);
    this.yaw = this.time = this.until = this.destination = 0;
    this.wheel.rotation.z = this.fx.open.value = 0;
    this.pitch = this.variant === 1 ? 0.015 : -0.115;
    this.message = '';
    this.lamps.forEach((lamp, i) => {
      lamp.lit = false;
      lamp.atTime = -10;
      this.fx.lamps[i]!.w = 0;
      lamp.jewel.material.uniforms.tint!.value.setHex(this.fx.theme.fire);
      lamp.halo.material.color.setHex(this.fx.theme.fire);
      this.runes[i]!.material.color.setHex(0x573d40);
    });
    for (const echo of this.echoes) echo.reset();
    this.describe();
    this.animate(0);
  }

  buildHall() {
    for (const _ of this.buildSections()) {
      /* synchronous simulation */
    }
  }
  guideTo(point: T.Vector3) {
    return this.trails.guide(this.body.pos, point, this.waypoint);
  }
  traceRoute(draw: (x: number, z: number) => void) {
    this.trails.trace(this.waypoint, this.open ? this.approach : this.target, draw);
  }
  private nearEcho() {
    return this.echoes.find((e) => this.body.pos.distanceToSquared(e.at) < 2.45 ** 2);
  }
  get open() {
    return this.lamps.length === 3 && this.lamps.every((l) => l.lit);
  }
  private nearby() {
    return this.lamps.find((l) => !l.lit && this.body.pos.distanceToSquared(l.at) < 2.45 ** 2);
  }
  private notify(message: string) {
    this.message = message;
    this.until = this.time + 1.65;
  }
  private describe() {
    const p = this.body.pos,
      count = this.lamps.filter((l) => l.lit).length;
    const nearby = this.nearby();
    const next = nearby ? this.lamps.indexOf(nearby) : this.lamps.findIndex((l) => !l.lit);
    this.destination = next;
    const where = this.plan.lamps[next];
    const q = this.waypoint;
    const dist = this.guideTo(where ? this.target.set(where.x, where.y, where.z) : this.approach);
    const bearing = Math.atan2(p.x - q.x, p.z - q.z) - this.yaw;
    const arrow = ['↑', '↖', '←', '↙', '↓', '↘', '→', '↗'][
      ((Math.round((bearing * 4) / Math.PI) % 8) + 8) % 8
    ]!;
    this.progress = count;
    this.goal = this.open ? '穿过归门' : destinations[this.variant]![next]!;
    const reached = this.open ? p.distanceTo(end) < 2.7 : !!nearby;
    this.heading = reached ? '已抵达' : arrow + ' ' + Math.ceil(dist) + ' 米';
    const length = p.distanceTo(q);
    for (let i = 0; i < this.motes.count; i++) {
      const u = (i / this.motes.count + this.time * 0.26) % 1;
      const k = length < 0.01 ? 0 : Math.min(1, 6 / length) * u;
      const x = p.x + (q.x - p.x) * k,
        z = p.z + (q.z - p.z) * k;
      const y = (this.plan.at(x, z)?.y ?? 0) + 0.2;
      this.motes.setXYZ(
        i,
        x + 0.105 * Math.sin(i * 8),
        reached ? -2 : y + 0.076 * Math.sin(i * 11 + this.time * 2),
        z + 0.12 * Math.cos(i * 7),
      );
    }
    this.motes.needsUpdate = true;
    const echo = this.nearEcho();
    this.hint = echo
      ? this.time < this.until
        ? this.message
        : 'E　' + (echo.found ? '重温' : '拾取') + ' · ' + echo.name
      : nearby
        ? 'E　唤醒境灯'
        : p.distanceTo(end) < 2.7
          ? this.open
            ? 'E　通过归门'
            : '归门尚未开启'
          : p.z > start.z + 1
            ? 'E　返回入口'
            : this.time < this.until
              ? this.message
              : '';
  }
  step(input: Control, dt: number): 'return' | 'complete' | undefined {
    const look = input.takeLook();
    this.yaw += look.yaw;
    this.pitch = T.MathUtils.clamp(this.pitch + look.pitch, -1.42, 1.42);
    const speed = input.held('sprint') ? 7.6 : 4.5;
    const forward = Number(input.held('forward')) - Number(input.held('back'));
    const right = Number(input.held('right')) - Number(input.held('left'));
    const rate = speed / Math.max(1, Math.hypot(forward, right));
    const { vel, pos } = this.body;
    vel.x = (right * Math.cos(this.yaw) - forward * Math.sin(this.yaw)) * rate;
    vel.z = (-right * Math.sin(this.yaw) - forward * Math.cos(this.yaw)) * rate;
    if (input.pressed('jump') && this.body.onGround) vel.y = 6;
    for (let left = Math.min(dt, 0.1); left > 0;) {
      const slice = Math.min(0.025, left);
      vel.y -= 18 * slice;
      this.physics.moveBody(this.body, slice);
      this.time += slice;
      left -= slice;
    }
    if (pos.y < -0.88) {
      pos.copy(this.checkpoint);
      vel.setScalar(0);
      this.yaw = 0;
      this.pitch = -0.07;
      this.notify('已回到最近的落脚点');
    } else if (input.pressed('interact')) {
      const lamp = this.nearby();
      const echo = this.nearEcho();
      if (echo) {
        if (!echo.found) echo.collect(this.time);
        this.notify(stories[this.variant]![this.echoes.indexOf(echo)]!);
        this.until = this.time + 4.6;
      } else if (lamp) {
        const tile = this.plan.lamps[this.lamps.indexOf(lamp)]!;
        this.checkpoint.set(tile.x, tile.y + 0.02, tile.z);
        lamp.lit = true;
        lamp.atTime = this.time;

        this.notify(this.open ? '三灯齐明　归门已开启' : '境灯已醒　循萤光前行');
      } else if (this.open && pos.distanceTo(end) < 2.7) return 'complete';
      else if (pos.z > start.z + 1) return 'return';
    }
    this.animate(dt);
    this.describe();
  }

  private animate(dt: number) {
    const t = this.time;
    this.fx.clock.value = t;
    this.camera.position.copy(this.body.pos);
    this.camera.position.y += 1.57;
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.wheel.rotation.z += dt * (this.open ? 0.35 : 0.035);
    const f = (this.fx.open.value = Math.min(1, this.fx.open.value + (this.open ? dt : 0)));
    this.dawn.visible = this.open;
    this.dawn.scale.setScalar(0.01 + 0.99 * f);
    this.dawn.position.set(0, (1 - f) * 1.99, -21.91 * (1 - f));
    this.door.position.y = f * 4.3;
    this.door.visible = f < 1;
    this.garden.update(t, this.camera.position);
    for (const e of this.echoes) e.update(t);
    this.lamps.forEach((l, i) => {
      const a = t * 2.7 + i,
        age = t - l.atTime;
      if (l.lit && this.fx.lamps[i]!.w < 1) {
        const f = T.MathUtils.smoothstep(age, 0, 0.54);
        this.fx.lamps[i]!.w = f;
        const tint = l.jewel.material.uniforms.tint!.value as T.Color;
        tint.setHex(this.fx.theme.fire).lerp(this.litColor, f);
        l.halo.material.color.copy(tint);
      }
      l.jewel.position.copy(l.at);
      l.jewel.position.y += 1.495 + 0.054 * Math.sin(a);
      l.jewel.rotation.y = t * 1.44 + i;
      l.jewel.scale.y = 0.98 + 0.12 * Math.sin(a * 2.51);
      l.halo.position.copy(l.jewel.position);
      l.halo.scale.setScalar(2.14 + 0.46 * this.fx.lamps[i]!.w + 0.16 * Math.sin(a));
      l.wave.visible = age < 1.36;
      l.wave.scale.setScalar(0.4 + 2.35 * Math.min(age, 1.36));
      l.wave.material.opacity = Math.max(0, 1 - age / 1.36);
      l.wisp.visible = age < 1.6;
      if (l.wisp.visible) {
        const u = T.MathUtils.smoothstep(age, 0, 1.6);
        l.wisp.position.lerpVectors(l.jewel.position, this.runes[i]!.position, u);
        l.wisp.position.z += u * this.gateGroup.position.z;
        l.wisp.position.y += 6 * Math.sin(u * Math.PI);
      }
      if (l.lit) this.runes[i]!.material.color.setHex(this.fx.theme.light);
    });
  }
  render(renderer: T.WebGLRenderer) {
    this.fx.render(renderer, this.camera);
  }
  dispose() {
    disposeTree(this.scene);
    this.fx.dispose();
    this.glow.dispose();
  }
}
