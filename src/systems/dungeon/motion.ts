import * as T from 'three';
import { Craft, tau } from './craft';
import type { Light } from './light';
import type { Plan } from './routes';
import type { Rng } from '@/world/math/rng';

// Moving landmarks are separate from the static terrain. Use the same clock
// for the direct view and the reflection, even when the game is paused.
export class Motion {
  private readonly actors: { node: T.Group; tick: (time: number) => void }[] = [];
  private readonly drift: T.Points;
  private readonly phases: Float32Array;
  private readonly rest: Float32Array;
  private readonly rig = new T.Group();
  constructor(
    private readonly fx: Light,
    private readonly plan: Plan,
    r: Rng,
  ) {
    const variant = plan.variant;
    fx.scene.add(this.rig);
    const n = 1500;
    this.rest = new Float32Array(n * 3);
    this.phases = new Float32Array(n);
    const colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const { x, y, z } = r.pick(plan.tiles);
      this.rest.set([x + r.range(-5, 5), y + r.range(0, 9), z + r.range(-5, 5)], 3 * i);
      this.phases[i] = r.next() * tau;
      new T.Color(
        r.pick(
          variant === 0 ? [0x5dfff1, 0xffdf8d] : variant === 1 ? [0xff4012, 0xffc352] : [0xffbde5, 0xffead5],
        ),
      ).toArray(colors, 3 * i);
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(this.rest.slice(), 3).setUsage(T.DynamicDrawUsage));
    geo.setAttribute('color', new T.BufferAttribute(colors, 3));
    this.drift = new T.Points(
      geo,
      new T.ShaderMaterial({
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        uniforms: { clock: fx.clock, kind: { value: variant } },
        vertexShader: `varying vec3 tint;varying float spin;varying float alpha;uniform float clock;uniform int kind;
     void main(){
       vec4 view=modelViewMatrix*vec4(position,1.);
       gl_Position=projectionMatrix*view;
       spin=clock*1.8+position.x+position.y;
       tint=color;
       alpha=smoothstep(.2,2.,-view.z)*(1.-smoothstep(15.,48.,-view.z));
       gl_PointSize=clamp((kind==0?83.:110.)/max(.1,-view.z),1.,42.);
     }`,
        fragmentShader: `varying vec3 tint;varying float spin;varying float alpha;uniform int kind;
     void main(){
       vec2 p=gl_PointCoord*2.-1.;
       float s=sin(spin),c=cos(spin);
       p=mat2(c,s,-s,c)*p;
       if(kind>0)p.x*=1.2+2.4*abs(s);
       float a=kind==0?pow(max(0.,1.-length(p)),2.)*(.69+.28*c):1.-smoothstep(.64,.92,length(p));
       gl_FragColor=vec4(tint,alpha*a);
     }`,
      }),
    );
    this.rig.add(this.drift);
  }
  private actor(name: string, x: number, y: number, z: number, run: (node: T.Group, t: number) => void) {
    const node = new T.Group();
    node.name = name;
    node.position.set(x, y, z);
    this.rig.add(node);
    this.actors.push({ node, tick: (t) => run(node, t) });
    return node;
  }
  // Falling sheets of water, a turning mill wheel and spreading foam.
  falls(x: number, z: number, side: number) {
    const anchor = new T.Group();
    anchor.position.set(x, -0.48, z);
    anchor.rotation.y = (-side * Math.PI) / 2;
    this.rig.add(anchor);
    const sheet = new T.Mesh(
      new T.PlaneGeometry(4.2, 11, 18, 18),
      new T.ShaderMaterial({
        side: T.DoubleSide,
        depthWrite: false,
        transparent: true,
        uniforms: { clock: this.fx.clock, pat: { value: this.fx.noise } },
        vertexShader: `uniform float clock;varying vec2 v;
       void main(){v=uv;vec3 p=position;p.z+=sin(p.x*5.+clock+p.y)*.06+.72*pow(1.-uv.y,3.);
       gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}`,
        fragmentShader: `uniform float clock;uniform sampler2D pat;varying vec2 v;
       void main(){
         float n=texture2D(pat,vec2(v.x*.64,v.y*.21+clock*.16)).g;
         float b=texture2D(pat,vec2(v.x*2.,v.y*.68+clock*.59)).b;
         float edge=smoothstep(.0,.2,min(v.x,1.-v.x)+.07*(b-.5));
         vec3 col=mix(vec3(.015,.19,.24),vec3(.54,.97,1.),smoothstep(.31,.86,n*.7+b*.3+(.12-v.y)*.42));
         gl_FragColor=vec4(col,edge*(.33+.62*n)*(1.-smoothstep(.89,1.,v.y)));
       }`,
      }),
    );
    sheet.position.set(0, 5.48, 0);
    anchor.add(sheet);
    const wheel = this.actor(
      'waterwheel',
      x - side * 1.14,
      1.85,
      z,
      (node, t) => (node.rotation.z = -t * 0.39 * side),
    );
    const m = new Craft();
    for (const d of [-0.38, 0.38]) {
      for (const r of [0.4, 2.18, 2.42])
        m.shape(new T.TorusGeometry(r, 0.085, 5, 44), r === 2.18 ? 0xb98039 : 0x78442a, 0, 0, d);
      for (let i = 0; i < 12; i++) {
        const a = (tau * i) / 12;
        m.rod(0x874529, [0, 0, d], [2.36 * Math.sin(a), 2.36 * Math.cos(a), d], 0.071);
        if (d > 0)
          m.shape(
            new T.BoxGeometry(0.19, 0.44, 0.99),
            0xb77339,
            2.38 * Math.sin(a),
            2.38 * Math.cos(a),
            0,
            0,
            0,
            -a,
          );
      }
    }
    m.shape(new T.CylinderGeometry(0.31, 0.31, 1.6, 12), 0xe6aa53, 0, 0, 0, Math.PI / 2);
    m.mount(wheel, this.fx.stone);
    const brace = new Craft();
    for (const s of [-1, 1])
      brace.rod(
        0x582e21,
        [x - side * 1.14 + s * 1.4, -0.5, z + 0.66],
        [x - side * 1.14, 1.85, z + 0.66],
        0.17,
      );
    brace.mount(this.rig, this.fx.stone);
    this.ripples(x - side * 0.7, z, 2.3);
    // A short ballistic arc at the foot of the cascade. No per-drop objects.
    const spray = new T.BufferGeometry();
    const particles = new Float32Array(240 * 3);
    for (let i = 0; i < 240; i++) {
      particles.set(
        [Math.sin(i * 47.151) * 0.34, 0.5 + 0.5 * Math.cos(i * 19.89), Math.sin(i * 7.19) * 1.57],
        i * 3,
      );
    }
    spray.setAttribute('position', new T.BufferAttribute(particles, 3));
    const drops = new T.Points(
      spray,
      new T.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: T.AdditiveBlending,
        uniforms: { time: this.fx.clock },
        vertexShader: `
       uniform float time;varying float a;
       void main(){
         float f=fract(time*(1.06+.82*position.y)+position.z*5.);
         vec3 p=position;
         p.y=.04+f*(1.-f)*(.62+2.55*position.y);
         p.x+=f*(1.43*position.x+.56);
         p.z*=1.+.23*f;
         vec4 view=modelViewMatrix*vec4(p,1.);
         a=(1.-f)*(1.-smoothstep(12.,35.,-view.z));
         gl_PointSize=clamp((position.y<.31?350.:56.)/max(1.,-view.z),1.,84.);
         gl_Position=projectionMatrix*view;
       }`,
        fragmentShader: `varying float a;
         void main(){float d=length(gl_PointCoord-.5)*2.;
           gl_FragColor=vec4(.40,.82,.98,a*.6*pow(max(0.,1.-d),1.9));}`,
      }),
    );
    drops.position.set(x - side * 0.84, -0.48, z);
    drops.scale.x = -side;
    this.rig.add(drops);
    const lips = new Craft();
    lips.box(0x305868, x + side * 0.52, 10.21, z, 1.39, 0.84, 4.86);
    lips.mount(this.rig, this.fx.stone);
  }
  private ripples(x: number, z: number, k: number) {
    for (let j = 0; j < 2; j++) {
      const group = this.actor('ripple', x, -0.454, z, (o, t) => {
        const f = (t * 0.46 + j * 0.5) % 1;
        o.scale.setScalar(k * (0.18 + 0.8 * f));
        ring.material.opacity = 0.56 * (1 - f);
      });
      const ring = new T.Mesh(
        new T.RingGeometry(0.979, 1, 32),
        new T.MeshBasicMaterial({ color: 0x93fff6, transparent: true, depthWrite: false }),
      );
      ring.rotation.x = -Math.PI / 2;
      group.add(ring);
    }
  }
  bell(x: number, y: number, z: number) {
    const chain = new Craft();
    chain.rod(0x57412d, [x, y, z], [x, 12, z], 0.065);
    chain.mount(this.rig, this.fx.stone);
    const bell = this.actor('bronze-bell', x, y, z, (o, t) => {
      o.rotation.z = 0.22 * Math.sin(t * 1.64);
      tongue.rotation.z = 0.41 * Math.sin(t * 1.64 - 0.8);
    });
    const tongue = new T.Group();
    bell.add(tongue);
    const m = new Craft();
    m.lathe(
      0x987238,
      0,
      0,
      0,
      [
        [1.14, -2.37],
        [1.17, -2.26],
        [0.87, -1.93],
        [0.75, -0.67],
        [0.47, -0.37],
        [0.14, -0.32],
        [0.1, 0],
      ],
      24,
    );
    for (const h of [-0.71, -1.92, -2.31]) {
      const r = h < -2 ? 1.15 : h < -1 ? 0.89 : 0.76;
      m.shape(new T.TorusGeometry(r, 0.056, 5, 32), 0xffcc73, 0, h, 0, Math.PI / 2);
    }
    for (let i = 0; i < 12; i++) {
      const a = (i * tau) / 12;
      m.shape(
        new T.OctahedronGeometry(0.164).scale(1, 2.1, 1),
        0xb0d3a8,
        Math.sin(a) * 0.813,
        -1.33,
        Math.cos(a) * 0.813,
      );
    }
    m.mount(bell, this.fx.stone);
    m.rod(0x815223, [0, -1, 0], [0, -2.49, 0], 0.077);
    m.shape(new T.SphereGeometry(0.21, 12, 8), 0xffb34c, 0, -2.6, 0);
    m.mount(tongue, this.fx.stone);
  }
  // Each turning plane carries a sun bead. Their rotation quickens as the
  // guardian lights are awakened.
  orrery(x: number, y: number, z: number) {
    for (let j = 0; j < 3; j++) {
      const r = 2.25 - j * 0.4;
      const g = this.actor('solar-ring', x, y, z, (o, t) => {
        o.rotation.set(
          j * 0.85 + 0.5 * Math.sin(t * 0.55 + j),
          t * (0.34 + j * 0.125) + this.fx.open.value * 1.6,
          t * 0.29 + j,
        );
        o.position.y = y + Math.sin(t * 1.2) * 0.27;
      });
      const m = new Craft();
      m.shape(new T.TorusGeometry(r, 0.045, 7, 64), 0xffb24f, 0, 0, 0);
      m.shape(new T.SphereGeometry(0.16, 10, 7), 0xffe496, 0, r, 0);
      for (let i = 0; i < 12; i++) {
        const a = (i * tau) / 12;
        m.shape(
          new T.OctahedronGeometry(0.11).scale(0.64, 1.8, 0.66),
          0xffdf7b,
          r * Math.sin(a),
          r * Math.cos(a),
          0,
          0,
          0,
          -a,
        );
      }
      m.mount(g, this.fx.luminous);
    }
    const core = new T.Mesh(new T.IcosahedronGeometry(0.73, 1), new T.MeshBasicMaterial({ color: 0xffe985 }));
    this.actor('sun', x, y, z, (o, t) => {
      o.position.y = y + Math.sin(t * 1.2) * 0.27;
      o.scale.setScalar(1 + 0.095 * Math.cos(2 * t));
    }).add(core);
  }
  lotus(x: number, z: number) {
    // Three staggered whorls, hinged at the centre of the flower.
    for (let j = 0; j < 3; j++) {
      const g = this.actor('lotus', x, -0.37, z, (o, t) => {
        const b = 0.5 + 0.5 * Math.sin(t * 0.84 - j * 0.65 + z);
        const s = 0.67 + b * 0.41;
        o.scale.set(s, 1.42 - 0.59 * b, s);
        o.rotation.y = t * 0.12 + j;
      });
      const m = new Craft();
      for (let i = 0; i < 9; i++) {
        const a = (i * tau) / 9,
          k = 1.93 - j * 0.58;
        const petal = (v: number, side: number): [number, number, number] => {
          const w = Math.sin(v * Math.PI) ** 0.76 * (0.55 - j * 0.116) * side;
          const u = k * Math.sin(v * 1.45);
          return [
            Math.sin(a) * u + Math.cos(a) * w,
            0.16 + v * v * (0.66 + j * 0.32) + Math.abs(w) * 0.34,
            Math.cos(a) * u - Math.sin(a) * w,
          ];
        };
        const tint = [0x97417f, 0xdb76a9, 0xffc77e][j]!;
        for (let h = 0; h < 7; h++)
          for (const side of [-1, 1]) {
            const u = h / 7,
              v = (h + 1) / 7;
            m.quad(tint, petal(u, 0), petal(u, side), petal(v, side), petal(v, 0), 0.24 + u, 0.24 + v);
          }
      }
      m.mount(g, this.fx.luminous);
    }
    const pad = new Craft();
    pad.lathe(
      0x277474,
      x,
      -0.422,
      z,
      [
        [2.2, 0],
        [2.14, 0.034],
        [0, 0.041],
      ],
      22,
    );
    pad.mount(this.rig, this.fx.stone);
    this.ripples(x, z, 2.7);
  }
  koi(x: number, z: number, phase: number) {
    const g = this.actor('koi', x, 0, z, (o, t) => {
      const a = phase + t * 0.81;
      const radius = 2.45 + 0.12 * Math.sin(3 * a);
      o.position.set(x + Math.sin(a) * radius, -0.481 + 0.075 * Math.sin(2 * a), z + Math.cos(a) * radius);
      o.rotation.y = a + Math.PI / 2;
      o.rotation.x = -0.075 * Math.cos(2 * a);
      tail.rotation.y = 0.51 * Math.sin(7 * t + phase);
      wake.position.y = -0.457 - o.position.y;
      wake.material.opacity = 0.31 + 0.13 * Math.sin(2 * a);
    });
    const m = new Craft();
    m.shape(new T.SphereGeometry(1, 10, 8).scale(0.151, 0.14, 0.52), 0xff9244, 0, 0, 0);
    m.shape(new T.SphereGeometry(1, 10, 6).scale(0.152, 0.145, 0.155), 0xffedd1, 0, 0, 0.14);
    for (const s of [-1, 1]) {
      m.shape(new T.SphereGeometry(0.024, 7, 4), 0x171627, s * 0.099, 0.064, 0.308);
      m.triangle(0xf9c789, [s * 0.1, 0.012, 0.18], [s * 0.29, 0.018, -0.14], [s * 0.08, 0.02, -0.02]);
    }
    m.triangle(0xf8c294, [0, 0.12, 0.11], [0, 0.205, -0.13], [0, 0.087, -0.31]);
    m.mount(g, this.fx.luminous);
    const wake = new T.Mesh(
      new T.RingGeometry(0.49, 0.537, 26, 1, Math.PI * 0.07, Math.PI * 0.86),
      new T.MeshBasicMaterial({ color: 0xffe6ce, transparent: true, depthWrite: false, side: T.DoubleSide }),
    );
    wake.scale.set(0.85, 1.72, 1);
    wake.position.z = 0.31;
    wake.rotation.x = Math.PI / 2;
    g.add(wake);
    const tail = new T.Group();
    tail.position.z = -0.38;
    g.add(tail);
    for (const s of [-1, 1]) m.triangle(0xffb866, [0, 0, 0.09], [s * 0.24, 0.04, -0.43], [0, 0.07, -0.28]);
    m.mount(tail, this.fx.luminous);
  }
  update(t: number, eye: T.Vector3) {
    for (const a of this.actors) {
      a.node.visible = a.node.position.distanceToSquared(eye) < 58 ** 2;
      if (a.node.visible) a.tick(t);
    }
    const attr = this.drift.geometry.getAttribute('position');
    for (let i = 0; i < this.phases.length; i++) {
      const p = this.phases[i]!,
        f = t * (0.7 + 0.12 * Math.cos(p)),
        k = i * 3;
      const h =
        this.plan.variant === 0
          ? this.rest[k + 1]! + 0.78 * Math.cos(f + p)
          : 10 - ((this.rest[k + 1]! + f) % 10);
      attr.setXYZ(
        i,
        this.rest[k]! + 1.68 * Math.sin(0.63 * f + p),
        h,
        this.rest[k + 2]! + 0.81 * Math.cos(f + p),
      );
    }
    attr.needsUpdate = true;
  }
}
