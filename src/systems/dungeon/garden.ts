import { geometryData, fromGeometryData } from '@/engine/render/geometry-builder';
import { Motion } from './motion';
import { Plan, start, end, type Tile } from './routes';
import * as T from 'three';
import { Rng } from '@/world/math/rng';
import { Craft, tau, type XYZ } from './craft';
import type { Light } from './light';
import type { PhysicsWorld } from '@/engine/physics/world';

const brass = 0xdba85e,
  wood = 0x653126,
  ink = 0x212637;
const cos = Math.cos,
  sin = Math.sin;

type Obstacle = Parameters<PhysicsWorld['addBox']>;
type Effect = ['lotus', number, number] | ['falls' | 'orrery' | 'bell' | 'koi', number, number, number];
export type GardenPacket = ReturnType<Garden['pack']>['data'];

export class Garden {
  readonly rock = new Craft();
  readonly glow = new Craft();
  readonly r: Rng;
  readonly t;
  private readonly scene;

  private readonly lights: number[] = [];
  constructor(
    private readonly fx: Light,
    readonly kind: number,
    seed: number,
    readonly plan: Plan,
    private readonly sprite: T.DataTexture,
    private readonly physics: { addBox(...args: Obstacle): void },
  ) {
    this.r = new Rng(seed);
    this.t = fx.theme;
    this.scene = fx.scene;
    this.motion = new Motion(fx, plan, this.r);
  }
  aura(x: number, y: number, z: number, size: number, color: number, power = 0.65) {
    const g = new T.Sprite(
      new T.SpriteMaterial({
        map: this.sprite,
        color,
        transparent: true,
        blending: T.AdditiveBlending,
        depthWrite: false,
        opacity: power,
      }),
    );
    g.position.set(x, y, z);
    g.scale.setScalar(size);
    this.scene.add(g);
    return g;
  }
  private light(x: number, y: number, z: number, size: number, tint: number, power = 0.65) {
    const c = new T.Color(tint).multiplyScalar(power);
    this.lights.push(x, y, z, size, c.r, c.g, c.b);
  }
  // All fixed halos share one set of camera-facing quads, including in the pond.
  private lightBatch() {
    const positions: number[] = [],
      colors: number[] = [],
      uv: number[] = [],
      sizes: number[] = [];
    for (let i = 0; i < this.lights.length; i += 7) {
      for (const j of [0, 1, 2, 2, 1, 3]) {
        positions.push(...this.lights.slice(i, i + 3));
        colors.push(...this.lights.slice(i + 4, i + 7));
        uv.push(j % 2, Math.floor(j / 2));
        sizes.push(this.lights[i + 3]!);
      }
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
    geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    geo.setAttribute('diameter', new T.Float32BufferAttribute(sizes, 1));
    this.scene.add(
      new T.Mesh(
        geo,
        new T.ShaderMaterial({
          uniforms: { sprite: { value: this.sprite }, clock: this.fx.clock },
          vertexColors: true,
          transparent: true,
          depthWrite: false,
          blending: T.AdditiveBlending,
          vertexShader: `uniform float clock;attribute float diameter;varying vec3 c;varying vec2 st;
       void main(){
         vec4 p=modelViewMatrix*vec4(position,1.);
         p.xy+=(uv-.5)*diameter;
         float f=clock*3.2+position.x*4.+position.z;
         c=color*(.91+.102*sin(f)+.042*sin(f*2.3))*exp(-.00073*p.z*p.z);st=uv;
         gl_Position=projectionMatrix*p;
       }`,
          fragmentShader: `uniform sampler2D sprite;varying vec3 c;varying vec2 st;
       void main(){gl_FragColor=vec4(c,texture2D(sprite,st).a);}`,
        }),
      ),
    );
  }
  pave(x: number, y: number, z: number, w: number, d: number, timber = false) {
    const m = this.rock,
      r = this.r;
    const horizontal = timber && !!this.plan.at(x + 6, z) && !this.plan.at(x, z - 6);
    const depth = horizontal ? w : d,
      width = horizontal ? d : w;
    const n = Math.ceil(depth / (timber ? 0.32 : 0.87)),
      unit = depth / n;
    const surface = m.length;
    m.box(timber ? wood : 0x262738, x, y / 2 - 0.68, z, w - 0.035, 1.13 + y, d - 0.035);
    for (let j = 0; j < n; j++) {
      const v = -depth / 2 + (j + 0.5) * unit;
      let left = -width / 2;
      while (left < width / 2 - 0.01) {
        const len = timber ? width : Math.min(width / 2 - left, r.range(0.94, 1.93));
        const span = width / 2 - left - len < 0.63 ? width / 2 - left : len;
        const u = left + span / 2;
        const h = y + r.range(-0.009, 0.002);
        if (timber) {
          m.box(
            r.pick([0x7c5041, 0x835746, 0x674339]),
            x + (horizontal ? v : u),
            h - 0.078,
            z + (horizontal ? u : v),
            horizontal ? unit - 0.014 : span,
            0.155,
            horizontal ? span : unit - 0.014,
          );
        } else {
          const color = new T.Color(this.t.stone).multiplyScalar(r.range(0.78, 1.17)).getHex();
          m.slab(
            r,
            color,
            x + (horizontal ? v : u),
            h,
            z + (horizontal ? u : v),
            horizontal ? unit : span,
            horizontal ? span : unit,
          );
        }
        left += span;
      }
    }
    if (timber) {
      m.timberSince(surface, horizontal ? -1 : 1);
      // Countersunk pegs near the end of each transverse plank.
      for (let i = 0; i < n; i += 2)
        for (const side of [-1, 1]) {
          const u = side * (width * 0.5 - 0.38),
            v = -depth / 2 + (i + 0.5) * unit;
          m.lathe(
            0x473025,
            x + (horizontal ? v : u),
            y + 0.004,
            z + (horizontal ? u : v),
            [
              [0.033, 0],
              [0, 0.007],
            ],
            6,
          );
        }
    }
    // Fallen petals lie on the path, clustered towards the banks.
    for (let i = 0; i < w * d * 0.71; i++) {
      const u = r.range(-1, 1);
      if (Math.abs(u) < 0.46 && r.chance(0.76)) continue;
      const X = x + u * w * 0.47,
        Z = z + r.range(-d, d) * 0.48,
        a = r.next() * tau;
      const tint =
        this.kind === 0
          ? r.pick([0xb77932, 0x779557, 0xcc9845])
          : this.kind === 1
            ? r.pick([0xff572b, 0xffb732, 0xa63119])
            : r.pick([0xffacda, 0xd682b8]);
      m.leaf(tint, [X, y + 0.012, Z], [X + 0.135 * sin(a), y + 0.024, Z + 0.135 * cos(a)], 0.048, 0.009, a);
    }
  }
  tuft(x: number, y: number, z: number, h: number) {
    const wind = this.rock.length;
    const r = this.r;
    const colors =
      this.kind === 0
        ? [0x428b55, 0x438969, 0x8ebf58, 0x327659]
        : this.kind === 1
          ? [0xbd6437, 0xcc8a42, 0x806831]
          : [0x258686, 0x5ba488, 0x497d65];
    for (let i = 0; i < 13; i++) {
      const a = r.next() * tau,
        k = h * r.range(0.4, 1.25);
      this.rock.leaf(
        r.pick(colors),
        [x, y - 0.06, z],
        [x + sin(a) * k * 0.68, y + k * r.range(0.35, 1), z + cos(a) * k * 0.68],
        k * 0.105,
        k * 0.23,
        a,
      );
    }
    this.rock.windSince(wind, y, 0.19);
  }
  private cliff(x: number, y: number, z: number, w: number, h: number, d: number, c: number) {
    const r = this.r,
      n = 9;
    const distort = Array.from({ length: n }, () => r.range(0.78, 1.17));
    const dx = w * r.range(-0.31, 0.31),
      dz = d * r.range(-0.33, 0.33);
    const ring = (height: number, k: number) =>
      distort.map((f, i): XYZ => {
        const a = (i * tau) / n,
          rad = f * k * r.range(0.89, 1.1);
        return [
          x + dx * height + w * sin(a) * rad,
          y + h * (height + r.range(-0.056, 0.056)),
          z + dz * height + d * cos(a) * rad,
        ];
      });
    let prev = ring(0, 1);
    for (const [j, b] of [
      [0.29, 1.05],
      [0.68, 0.84],
      [0.89, 0.73],
      [1, 0.42],
    ] as const) {
      const next = ring(j, b);
      for (let i = 0; i < n; i++) {
        const m = (i + 1) % n;
        this.rock.quad(
          c,
          prev[i]!,
          prev[m]!,
          next[m]!,
          next[i]!,
          j === 0.29 ? 0.25 : 0.72,
          j > 0.7 ? 1.2 : 0.94,
        );
        if (j === 1) this.rock.triangle(c, next[i]!, next[m]!, [x + dx, y + h, z + dz]);
      }
      prev = next;
    }
  }
  private vine(x: number, y: number, z: number, length: number) {
    const wind = this.rock.length;
    const r = this.r;
    let p: XYZ = [x, y, z];
    const a = r.range(-1, 1);
    for (let j = 1; j <= length * 6; j++) {
      const q: XYZ = [x + sin(j * 0.53) * 0.074 + a * j * 0.016, y - j * 0.165, z + cos(j * 0.35) * 0.124];
      this.rock.rod(0x446238, p, q, 0.014, 0.012, 4);
      const e = (j % 2 ? 1 : -1) * r.range(0.13, 0.27);
      this.rock.leaf(
        r.pick([0x579450, 0x85b660, 0x336954]),
        q,
        [q[0] + e, q[1] - 0.21, q[2] + 0.14],
        0.083,
        0.08,
        e * 6,
      );
      p = q;
    }
    if (r.chance(0.19))
      this.glow.lathe(
        0x7affa9,
        ...p,
        [
          [0, -0.12],
          [0.035, -0.06],
          [0.013, 0],
        ],
        5,
      );
    this.rock.windSince(wind, y, -0.044);
  }
  private blossom(x: number, y: number, z: number, k: number) {
    const m = this.rock,
      g = this.glow;
    m.lathe(
      0x1c7766,
      x,
      y,
      z,
      [
        [0.52 * k, 0],
        [0.51 * k, 0.025],
        [0, 0.023],
      ],
      13,
    );
    for (let j = 0; j < 19; j++) {
      const a = j * 2.4,
        f = j / 19,
        l = k * (0.12 + 0.28 * f);
      g.leaf(
        j < 6 ? 0xffd494 : j % 2 ? 0xed80ba : 0xffb1c6,
        [x, y + 0.07, z],
        [x + l * sin(a), y + k * (0.5 - 0.31 * f), z + l * cos(a)],
        0.085 * k,
        -0.041 * k,
        a,
      );
    }
    if (k > 1.18) this.light(x, y + 0.25, z, 1.4, 0xfb93b1, 0.53);
  }
  private tree(x: number, y: number, z: number, k: number, side: number) {
    const wind = this.rock.length;
    const m = this.rock,
      r = this.r;
    const bark = 0x402636;
    const palette =
      this.kind === 1
        ? [0xc83217, 0xf3501e, 0xff8523, 0xb22313, 0xffbf47]
        : [0xd55ba3, 0xffc5db, 0xee8bba, 0xffe0ea, 0xf793c0];
    const base: XYZ = [x, y, z],
      fork: XYZ = [x - side * k * 0.49, y + 1.6 * k, z + 0.21 * k];
    m.rod(bark, base, fork, k * 0.51, k * 0.31, 10);
    for (let i = 0; i < 8; i++) {
      const a = r.next() * tau;
      const elbow: XYZ = [
        fork[0] + k * (sin(a) * 1.47 - side * 0.68),
        fork[1] + k * r.range(0.6, 2.48),
        fork[2] + cos(a) * k * 1.74,
      ];
      m.rod(bark, fork, elbow, 0.235 * k, 0.11 * k, 8);
      for (let j = 0; j < 3; j++) {
        const b = a + r.range(-1.1, 1.1);
        const p: XYZ = [
          elbow[0] + sin(b) * k * 1.34,
          elbow[1] + r.range(0.26, 1.6) * k,
          elbow[2] + cos(b) * k * 1.34,
        ];
        m.rod(bark, elbow, p, k * 0.114, k * 0.027);
        const col = r.pick(palette);
        m.shape(new T.DodecahedronGeometry(1).scale(1.16 * k, 0.42 * k, 0.98 * k), col, ...p, 0.09, b, 0.18);
        for (let l = 0; l < 24; l++) {
          const q = r.next() * tau,
            f = k * Math.sqrt(r.next()),
            u = p[0] + sin(q) * f * 1.35,
            v = p[1] + r.range(-0.4, 0.51) * k,
            w = p[2] + cos(q) * f * 1.3;
          m.leaf(
            r.pick(palette),
            [u, v, w],
            [u + 0.46 * k * sin(q), v + r.range(-0.21, 0.22) * k, w + 0.46 * k * cos(q)],
            0.17 * k,
            0.15 * k,
            q,
          );
        }
      }
    }
    this.rock.windSince(wind, y + 1.5, 0.031);
  }
  // Curved, ridged tile roof, layered lintels and timber brackets.
  roof(x: number, y: number, z: number, w: number, d: number) {
    const m = this.rock;
    // Exposed rafters and a recessed coffer over the lantern.
    for (let i = -3; i <= 3; i++) {
      m.box(0x42242a, x + w * i * 0.224, y - 0.46, z, 0.102, 0.162, d * 1.44);
      if (i % 2 === 0) m.box(brass, x + w * i * 0.224, y - 0.541, z, 0.028, 0.014, d * 1.36);
    }
    for (const s of [-1, 1]) {
      m.box(wood, x, y - 0.54, z + s * d * 0.49, w * 1.59, 0.19, 0.22);
      m.box(brass, x, y - 0.632, z + s * d * 0.49, w * 1.59, 0.032, 0.19);
    }
    m.box(wood, x, y - 0.23, z, w * 1.64, 0.34, d * 1.37);
    m.box(brass, x, y - 0.28, z, w * 1.7, 0.044, d * 1.4);
    for (const side of [-1, 1]) {
      const at = (u: number, v: number): XYZ => [
        x + u * w * (0.79 + 0.21 * v),
        y + 1.6 * (1 - v) ** 2 + 0.52 * u ** 6 * (0.25 + 0.75 * v),
        z + v * d * side,
      ];
      const n = Math.ceil(w * 7);
      for (let i = 0; i < n; i++) {
        const a = (2 * i) / n - 1,
          b = (2 * (i + 1)) / n - 1;
        for (let j = 0; j < 5; j++) {
          const p = at(a, j / 5),
            q = at(a, (j + 1) / 5);
          m.quad(ink, p, at(b, j / 5), at(b, (j + 1) / 5), q);
          m.rod(i === 0 ? brass : 0x374154, p, q, 0.051, 0.051, 5);
        }
        const p = at(a, 1),
          q = at(b, 1);
        m.quad(wood, [p[0], p[1] - 0.21, p[2]], [q[0], q[1] - 0.21, q[2]], q, p);
        m.rod(brass, p, q, 0.042);
        if (i % 3 === 0 && Math.abs(a) < 0.86)
          m.box(wood, p[0] * 0.92 + x * 0.08, y - 0.4, z + side * d * 0.64, 0.13, 0.34, 0.59);
      }
    }
    m.box(ink, x, y + 1.63, z, w * 1.65, 0.18, 0.23);
    for (const s of [-1, 1]) {
      m.rod(brass, [x + s * w * 0.72, y + 1.64, z], [x + s * w * 0.89, y + 2.12, z], 0.14, 0.035);
      m.lathe(
        brass,
        x + s * w * 0.79,
        y + 1.83,
        z,
        [
          [0.14, 0],
          [0.22, 0.22],
          [0.05, 0.42],
          [0, 0.65],
        ],
        8,
      );
    }
  }
  private silk(x: number, y: number, z: number, k: number) {
    const m = this.rock,
      g = this.glow;
    const c = this.kind === 2 ? 0xfa869d : 0xff972e;
    m.rod(0x32262b, [x, y, z], [x, y + 1.05 * k, z], 0.019);
    g.lathe(
      c,
      x,
      y,
      z,
      [
        [0.16 * k, -0.39 * k],
        [0.29 * k, -0.22 * k],
        [0.32 * k, 0],
        [0.29 * k, 0.22 * k],
        [0.16 * k, 0.39 * k],
      ],
      16,
    );
    for (const s of [-1, 1])
      m.lathe(
        brass,
        x,
        y + s * 0.38 * k,
        z,
        [
          [0, -0.05 * k],
          [0.2 * k, -0.04 * k],
          [0.21 * k, 0.04 * k],
          [0, 0.05 * k],
        ],
        10,
      );
    for (let i = 0; i < 8; i++) {
      const a = (tau * i) / 8;
      const p: XYZ = [x + 0.325 * k * sin(a), y, z + 0.325 * k * cos(a)];
      for (const s of [-1, 1]) {
        const bend: XYZ = [x + 0.3 * k * sin(a), y + s * 0.223 * k, z + 0.3 * k * cos(a)];
        m.rod(wood, p, bend, 0.013);
        m.rod(wood, bend, [x + 0.19 * k * sin(a), y + s * 0.38 * k, z + 0.19 * k * cos(a)], 0.013);
      }
    }
    const tassel = m.length;
    for (let i = -2; i <= 2; i++) {
      m.rod(
        0xb12c23,
        [x, y - 0.38 * k, z],
        [x + 0.032 * i, y - (0.95 - 0.054 * Math.abs(i)) * k, z + 0.02 * Math.cos(i)],
        0.014,
        0.02,
      );
    }
    m.windSince(tassel, y - 0.39 * k, -0.19);
    this.light(x, y, z, 2.58 * k, c);
    this.fx.ground.spill(x, z, 0.43, 2.73);
  }
  private pavilion(x: number, y: number, z: number) {
    for (const s of [-1, 1])
      for (const v of [-1, 1]) {
        const X = x + s * 2.43,
          Z = z + v * 2.42;
        this.physics.addBox('post', { x: X - 0.23, y, z: Z - 0.23 }, { x: X + 0.23, y: y + 4, z: Z + 0.23 });
        this.rock.lathe(
          0x992e2b,
          X,
          y,
          Z,
          [
            [0.34, 0],
            [0.34, 0.5],
            [0.18, 0.62],
            [0.18, 3.77],
            [0.31, 3.99],
          ],
          10,
        );
        for (const h of [0.52, 3.46, 3.64])
          this.rock.lathe(
            brass,
            X,
            y + h,
            Z,
            [
              [0.18, 0],
              [0.235, 0.021],
              [0.235, 0.073],
              [0.18, 0.09],
            ],
            12,
          );
        this.rock.rod(wood, [X, y + 2.96, Z], [X - s * 0.86, y + 3.84, Z], 0.12);
        this.rock.rod(wood, [X, y + 2.96, Z], [X, y + 3.84, Z - v * 0.86], 0.12);
        this.silk(X - s * 0.76, y + 2.95, Z - v * 0.26, 0.91);
      }
    this.roof(x, y + 4.26, z, 3.69, 3.45);
  }
  private ruin(x: number, z: number, h: number) {
    const m = this.rock;
    this.physics.addBox(
      'column',
      { x: x - 0.72, y: -0.66, z: z - 0.72 },
      { x: x + 0.72, y: h - 0.36, z: z + 0.72 },
    );
    m.lathe(
      0x8d6b5d,
      x,
      -0.65,
      z,
      [
        [0.89, 0],
        [0.83, 1.1],
        [0.67, 1.23],
        [0.64, 1.46],
        [0.55, 1.58],
        [0.51, h],
        [0, h + 0.13],
      ],
      10,
    );
    for (const height of [1.13, 1.48, h - 0.24])
      m.lathe(
        brass,
        x,
        height - 0.65,
        z,
        [
          [0.54, -0.09],
          [0.69, -0.04],
          [0.69, 0.04],
          [0.54, 0.09],
        ],
        10,
      );
    if (h < 4.5) return;
    m.box(0x744438, x, h - 0.51, z, 1.43, 0.28, 1.43);
    m.box(0x8d6148, x, h - 0.31, z, 1.93, 0.21, 1.93);
    const s = Math.sign(x) || 1;
    m.rod(brass, [x - s * 0.81, h - 0.58, z + 0.69], [x + s * 0.27, h - 0.58, z + 0.69], 0.046);
    const wind = m.length;
    for (let i = 0; i < 10; i++) {
      const stripe = (j: number): XYZ => [x - s * 0.68 + sin(j * 0.47) * 0.26, h - 0.58 - j * 0.39, z + 0.68];
      const a = stripe(i),
        b = stripe(i + 1);
      m.quad(0xae1c18, a, [a[0] + s * 0.76, a[1], a[2]], [b[0] + s * 0.76, b[1], b[2]], b);
      m.rod(brass, a, b, 0.021);
      m.rod(brass, [a[0] + s * 0.76, a[1], a[2]], [b[0] + s * 0.76, b[1], b[2]], 0.018);
      if (i === 3 || i === 4) {
        for (const v of [-1, 1])
          m.rod(
            brass,
            [a[0] + s * (0.38 + (i === 4 ? v * 0.235 : 0)), a[1], a[2] + 0.018],
            [b[0] + s * (0.38 + (i === 3 ? v * 0.235 : 0)), b[1], b[2] + 0.018],
            0.022,
          );
      }
      if (i === 2 || i === 8) m.box(brass, a[0] + s * 0.38, a[1], a[2] + 0.012, 0.77, 0.07, 0.02);
    }
    this.rock.windSince(wind, h - 0.58, -0.075);
  }
  // Build in 24 m patches. The same patch bounds cull both colour and reflection passes.
  private readonly patches: T.Mesh[] = [];
  readonly motion: Motion;
  private readonly effects: Effect[] = [];

  // Keep the last (landmark) meshes outside the distance-culled terrain list.
  pack(boxes: Obstacle[]) {
    const terrain = this.patches.length;
    this.park();
    const ground = this.fx.ground.data;
    const noise = this.fx.noise.image.data as Uint8Array;
    const transfer: ArrayBuffer[] = [ground.buffer, noise.buffer as ArrayBuffer];
    const patches = this.patches.map((mesh) => {
      const packed = geometryData(mesh.geometry);
      transfer.push(...packed.transfer);
      return { luminous: mesh.material === this.fx.luminous, geometry: packed.data };
    });
    return {
      data: { terrain, patches, ground, noise, boxes, lights: this.lights, effects: this.effects },
      transfer,
    };
  }

  *restore(data: GardenPacket) {
    this.fx.ground.data.set(data.ground);
    this.effects.push(...data.effects);
    for (const n of data.lights) this.lights.push(n);
    for (const args of data.boxes) this.physics.addBox(...args);
    for (const { geometry, luminous } of data.patches) {
      const mesh = new T.Mesh(fromGeometryData(geometry), luminous ? this.fx.luminous : this.fx.stone);
      this.scene.add(mesh);
      if (this.patches.length < data.terrain) this.patches.push(mesh);
      yield;
    }
  }

  *playEffects() {
    for (const [kind, x, y, z] of this.effects) {
      if (kind === 'lotus') this.motion.lotus(x, y);
      else this.motion[kind](x, y, z);
      yield;
    }
  }

  private park() {
    if (this.rock.length) this.patches.push(this.rock.mount(this.scene, this.fx.stone));
    if (this.glow.length) this.patches.push(this.glow.mount(this.scene, this.fx.luminous));
  }
  update(t: number, eye: T.Vector3) {
    for (const mesh of this.patches) {
      const g = mesh.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      const b = g.boundingSphere!;
      mesh.visible = b.center.distanceToSquared(eye) < (b.radius + 64) ** 2;
    }
    this.motion.update(t, eye);
  }
  private lantern(x: number, y: number, z: number) {
    const m = this.rock,
      g = this.glow;
    this.physics.addBox(
      'lantern',
      { x: x - 0.18, y, z: z - 0.18 },
      { x: x + 0.18, y: y + 1.61, z: z + 0.18 },
    );
    m.lathe(
      ink,
      x,
      y,
      z,
      [
        [0.32, 0],
        [0.32, 0.16],
        [0.15, 0.24],
        [0.13, 0.79],
        [0.32, 0.86],
        [0.32, 0.92],
        [0, 0.92],
      ],
      6,
    );
    g.lathe(
      this.t.fire,
      x,
      y + 0.92,
      z,
      [
        [0.184, 0],
        [0.19, 0.36],
      ],
      8,
    );
    for (let j = 0; j < 8; j++) {
      const a = (j * tau) / 8;
      m.box(wood, x + sin(a) * 0.188, y + 1.1, z + cos(a) * 0.188, 0.027, 0.37, 0.027, a);
    }
    m.lathe(
      ink,
      x,
      y + 1.28,
      z,
      [
        [0.41, 0],
        [0.22, 0.055],
        [0.066, 0.21],
        [0.06, 0.26],
        [0, 0.38],
      ],
      6,
    );
    this.light(x, y + 1.09, z, 1.91, this.t.fire, 0.7);
    this.fx.ground.spill(x, z, 0.92, 2.46);
  }
  private edge(tile: Tile, dx: number, dz: number) {
    const { x, z, y } = tile,
      m = this.rock,
      r = this.r;
    if (this.plan.at(x + dx * 6, z + dz * 6)) return;
    const u = x + dx * 2.87,
      v = z + dz * 2.87;
    if (this.kind === 2) {
      if (tile.mark === 'E' || tile.mark === 'S') return;
      m.box(wood, u, y + 0.09, v, dx ? 0.17 : 6, 0.18, dx ? 6 : 0.17);
      m.box(0xa73732, u, y + 0.58, v, dx ? 0.11 : 6, 0.098, dx ? 6 : 0.11);
      for (const k of [-2.87, 0, 2.87]) {
        const a = u + dz * k,
          b = v + dx * k;
        m.box(wood, a, y + 0.39, b, 0.173, 0.79, 0.173);
        m.box(brass, a, y + 0.79, b, 0.218, 0.054, 0.218);
        m.lathe(
          brass,
          a,
          y + 0.8,
          b,
          [
            [0.096, 0],
            [0.109, 0.08],
            [0, 0.22],
          ],
          7,
        );
      }
      this.physics.addBox(
        'rail',
        { x: u - (dx ? 0.075 : 3), y, z: v - (dx ? 3 : 0.075) },
        { x: u + (dx ? 0.075 : 3), y: y + 0.64, z: v + (dx ? 3 : 0.075) },
      );
    } else
      for (let i = -2.5; i <= 2.5; i++) {
        if (r.chance(0.18)) continue;
        m.box(
          0x4a535a,
          u + dz * i,
          y + 0.023,
          v + dx * i,
          dx ? 0.26 : 0.97,
          r.range(0.105, 0.197),
          dx ? 0.97 : 0.26,
        );
        if (r.chance(0.47)) this.tuft(u + dz * i, y + 0.08, v + dx * i, r.range(0.28, 0.87));
      }
    if (this.kind !== 0) {
      if (r.chance(0.53) || tile.mark === 'S') this.lantern(u, y, v);
    } else if (r.chance(0.69) || tile.mark === 'S') {
      for (let i = -2; i <= 2; i++) {
        const a = u + dz * i * 0.167,
          b = v + dx * i * 0.167,
          h = y + r.range(0.21, 0.6);
        m.rod(0xc89f62, [a, y, b], [a, h, b], 0.056, 0.046);
        this.glow.lathe(
          0xffb049,
          a,
          h,
          b,
          [
            [0.037, 0],
            [0.03, 0.054],
            [0, 0.14],
          ],
          6,
        );
      }
      this.light(u, y + 0.33, v, 2.02, 0xff8a29);
      this.fx.ground.spill(u, v, 0.95, 1.87);
    }
  }
  private canopy(x: number, y: number, z: number) {
    for (const s of [-1, 1]) {
      const pt = (a: number): XYZ => [x + s * a * 4.5, y + 3.74 + a * a * 3.4, z + a * 0.37];
      for (let i = 0; i < 10; i++) this.rock.rod(wood, pt(i / 10), pt((i + 1) / 10), 0.029);
      for (const a of [0.24, 0.56, 0.83]) {
        const [u, h, v] = pt(a);
        this.silk(u, h - 0.63, v, 0.76);
      }
    }
  }
  private deck(tile: Tile) {
    const { x, y, z, mark, row, col } = tile,
      r = this.r;
    const timber = this.kind === 2 && mark === '#';
    this.pave(x, y, z, 6, 6, timber);
    for (const s of [-1, 1]) {
      this.edge(tile, s, 0);
      this.edge(tile, 0, s);
    }
    if (mark === 'E' || mark === 'S') return;
    if (this.kind === 0) {
      if (mark !== '3' && (mark !== '#' || (row === 15 && x === 0) || r.chance(0.073))) this.canopy(x, y, z);
      if (r.chance(0.4)) {
        const u = x + r.pick([-2.36, 2.36]),
          v = z + r.pick([-2.36, 2.36]);
        this.cliff(u, y - 0.28, v, 0.56, 1.39, 0.53, 0x35475e);
        this.physics.addBox('ore', { x: u - 0.51, y, z: v - 0.52 }, { x: u + 0.51, y: y + 1.1, z: v + 0.52 });
        this.tuft(u, y + 0.84, v, 0.63);
      }
    } else if (this.kind === 1) {
      if (mark === '#' && (col % 3 === 0 || row % 4 === 1) && r.chance(0.74)) {
        const u = x + (x > 0 ? -2.25 : 2.25),
          v = z - 2.14;
        this.ruin(u, v, y + r.range(3.41, 9.8));
        if (r.chance(0.58)) this.tuft(u + 0.85, y + 0.014, v, 0.75);
      }
      if (x === 0 && (row === 14 || row === 8 || row === 2)) {
        for (const s of [-1, 1]) this.ruin(x + s * 2.28, z, y + 6.2);
        this.roof(x, y + 6.26, z, 4.63, 1.9);
        this.effects.push(['orrery', x, y + 4.9, z - 3.64]);
      }
    } else if (Number(mark) || (mark === '*' && row < 11)) {
      this.pavilion(x, y, z);
    }
  }
  private bank(x: number, z: number) {
    const k = this.kind,
      r = this.r;
    const close = [
      [6, 0],
      [0, 6],
      [-6, 0],
      [0, -6],
    ].some(([a, b]) => this.plan.at(x + a!, z + b!));
    if (k === 0) {
      if (this.cascades.has(x + ',' + z)) {
        const side = this.plan.at(x - 6, z) ? 1 : -1;
        this.cliff(x + side * 1.9, -2, z, 1.44, 15, 2.51, 0x2b4961);
        return;
      }
      const h = r.range(6, 15);
      this.cliff(
        x,
        -1.7,
        z,
        close ? 2.28 : 3.37,
        h,
        close ? 2.22 : 3.5,
        r.pick([0x25344a, 0x335264, 0x365663]),
      );
      if (!close) return;
      for (let i = 0; i < 4; i++) {
        const a = (tau * i) / 4,
          u = x + sin(a) * 1.98,
          v = z + cos(a) * 1.98;
        const y = r.range(0.2, 1.61);
        this.cliff(u, -1, v, 0.78, 1 + y, 0.8, 0x435768);
        this.tuft(u, y - 0.12, v, 0.67);
        for (let j = 0; j < 5; j++) {
          const X = u + r.range(-0.41, 0.41),
            Z = v + r.range(-0.41, 0.41),
            l = r.range(0.12, 0.76);
          this.rock.rod(0x38867e, [X, y - 0.3, Z], [X, y + l, Z], 0.023, 0.013, 4);
          this.glow.shape(
            new T.SphereGeometry(r.range(0.059, 0.14), 6, 3, 0, tau, 0, 1.73).scale(1, 0.77, 1),
            r.pick([0x5ffff6, 0x46bbde, 0x91fba8]),
            X,
            y + l,
            Z,
          );
        }
        this.light(u, y + 0.22, v, 2.95, 0x33faff, 0.48);
      }
    } else if (k === 1) {
      if (!close || r.chance(0.39))
        this.cliff(x, -1.24, z, 2.15, r.range(2, 7), 2.11, r.pick([0x924d3e, 0x854345, 0x934559]));
      else {
        this.cliff(x, -1, z, 2, 1.19, 2, 0x945942);
        this.tree(x, 0, z, r.range(1.01, 1.76), Math.sign(x) || 1);
      }
    } else {
      if ((Math.abs(x) === 6 && z === 10) || (close && z !== 4 && r.chance(0.17))) {
        this.cliff(x, -1, z, 1.44, 1.21, 1.41, 0x54416b);
        this.tree(x, -0.12, z, r.range(1.12, 1.55), Math.sign(x) || 1);
      }
      for (let i = 0; i < (close ? 5 : 1); i++)
        this.blossom(x + r.range(-2.4, 2.4), -0.439, z + r.range(-2.4, 2.4), r.range(0.51, 1.25));
    }
  }
  private readonly cascades = new Set<string>();
  *build() {
    const r = this.r,
      k = this.kind;
    if (k === 0)
      for (const { x, z, row } of [...this.plan.tiles].reverse()) {
        for (const side of [-1, 1]) {
          const u = x + 6 * side,
            key = u + ',' + z;
          if (this.cascades.has(key) || this.plan.at(u, z) || Math.abs(u) > 42 || row === 16) continue;
          if ((row === 15 && x === 0) || (row < 13 && r.chance(0.064))) {
            this.cascades.add(key);
            this.effects.push(['falls', u + 0.72 * side, z, side]);
          }
        }
      }
    for (let row = -1; row < 18; row += 4)
      for (let col = -1; col < 16; col += 4) {
        for (let i = row; i < Math.min(row + 4, 18); i++)
          for (let j = col; j < Math.min(col + 4, 16); j++) {
            const x = (j - 7) * 6,
              z = start.z + (i - 16) * 6;
            const tile = this.plan.at(x, z);
            if (k === 0) {
              this.cliff(x, 10 + r.range(-1, 3), z, 5.68, 8, 5.74, 0x263b54);
              for (let n = 0; n < 2; n++) {
                const u = x + r.range(-2.8, 2.8),
                  v = z + r.range(-2.8, 2.8);
                this.cliff(u, 13, v, r.range(0.39, 1.37), -r.range(4, 8), 1.18, 0x304863);
                if (tile || r.chance(0.3)) this.vine(u, 10, v, r.range(3.9, 7.26));
              }
            }
            if (tile) this.deck(tile);
            else if (i === -1 || i === 17 || j === -1 || j === 15) {
              // Keep even the widest overhangs behind the entrance and exit arches.
              this.cliff(
                x + (j === -1 ? -4 : j === 15 ? 4 : 0),
                -2,
                z + (i === -1 ? -6 : i === 17 ? 6 : 0),
                4.5,
                k === 0 ? 18 : r.range(7, 24),
                3.9,
                k === 0 ? 0x344655 : k === 1 ? 0x8d5351 : 0x433965,
              );
            } else this.bank(x, z);
          }
        this.park();
        yield;
      }
    for (const tile of this.plan.lamps) {
      const { x, y, z } = tile;
      if (k === 1) this.effects.push(['orrery', x, y + 5, z]);
      if (k === 0 && tile.mark === '3') this.effects.push(['bell', x, y + 6.2, z]);
      if (k === 0 && tile.mark === '1') {
        for (let j = 0; j < 15; j++) {
          const a = (j * tau) / 15,
            h = r.range(0.65, 1.65);
          const u = x + Math.sin(a) * 2.6,
            v = z + Math.cos(a) * 2.6;
          if (Math.min(Math.abs(u - x), Math.abs(v - z)) < 1) continue;
          this.glow.shape(
            new T.OctahedronGeometry(1).scale(0.24, h, 0.21),
            r.pick([0x4edbc4, 0x9194ef, 0x328482]),
            u,
            y + 0.18,
            v,
            0.18,
            a,
            0.15,
          );
        }
      }
      if (k === 0) {
        for (let i = 0; i < 8; i++) {
          const a = (i * tau) / 8;
          this.vine(x + sin(a) * 2.35, 10, z + cos(a) * 2.35, r.range(5.2, 7.15));
        }
      }
    }
    // Focal features always sit next to an actual bridge, including mirrored plans.
    const sites = new Set<string>();
    for (const { x, z, row } of [...this.plan.tiles].reverse()) {
      for (const s of [-1, 1]) {
        const u = x + 6 * s;
        if (this.plan.at(u, z) || Math.abs(u) > 42 || sites.has(u + ',' + z)) continue;
        sites.add(u + ',' + z);

        if (k === 2) {
          if ((row === 15 && x === 0) || (row < 14 && r.chance(0.105))) this.effects.push(['lotus', u, z]);
          if (r.chance(0.24) || row === 15) this.effects.push(['koi', u, z, r.next() * tau]);
        }
      }
    }
    this.gate();
  }
  private gate() {
    const m = this.rock;
    for (const z of [end.z + 0.12, start.z + 1.97]) {
      for (const s of [-1, 1]) {
        const x = s * 2.12;
        m.lathe(
          this.kind === 0 ? 0x384d5a : wood,
          x,
          -0.34,
          z,
          [
            [0.43, 0],
            [0.42, 0.63],
            [0.32, 0.83],
            [0.27, 4.27],
            [0.44, 4.54],
          ],
          12,
        );
        for (const y of [0.52, 0.71, 3.38, 3.85])
          m.lathe(
            brass,
            x,
            y,
            z,
            [
              [0.29, 0],
              [0.33, 0.034],
              [0.33, 0.12],
              [0.28, 0.154],
            ],
            12,
          );
        m.box(wood, x, 3.83, z, 1.07, 0.28, 0.87);
        m.rod(wood, [x, 3.17, z], [x * 0.61, 3.98, z], 0.13);
        for (const v of [-1, 1]) this.silk(x, 3.02, z + v * 0.88, 0.91);
      }
      this.roof(0, 4.33, z, 4.15, 1.62);
    }
  }
  flush() {
    this.lightBatch();
    if (this.rock.length) this.rock.mount(this.scene, this.fx.stone);
    if (this.glow.length) this.glow.mount(this.scene, this.fx.luminous);
  }
}
