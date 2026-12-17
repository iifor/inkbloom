import { GroundLight } from './ground-light';
import { end } from './routes';
import * as T from 'three';
import { Rng } from '@/world/math/rng';

export const realms = [
  {
    fog: 0x387388,
    sky: 0x0b2438,
    horizon: 0x70e9e1,
    sun: 0x94fbff,
    shade: 0x839ccb,
    water: 0x076165,
    stone: 0x637383,
    moss: 0x428156,
    light: 0x51ffea,
    fire: 0xffab4d,
  },
  {
    fog: 0xe69875,
    sky: 0x573654,
    horizon: 0xffce86,
    sun: 0xffcd7b,
    shade: 0xb491b1,
    water: 0x61364c,
    stone: 0x97776b,
    moss: 0x967142,
    light: 0xff5631,
    fire: 0xffc060,
  },
  {
    fog: 0x7268ae,
    sky: 0x121938,
    horizon: 0xdc99cc,
    sun: 0xffd5fd,
    shade: 0x8084cd,
    water: 0x25478a,
    stone: 0x797694,
    moss: 0x337476,
    light: 0x64faff,
    fire: 0xff90bd,
  },
] as const;

// Periodic value noise at several scales, generated once per visit. The same
// field drives mineral veins, damp patches, sky wisps and the pond's ripples.
function grain(saved?: Uint8Array) {
  const r = new Rng(8217),
    n = 256,
    data = saved ?? new Uint8Array(n * n * 4);
  if (!saved) {
    const layers = [4, 8, 16, 32, 64, 128].map((size) => {
      const table = Float32Array.from({ length: size * size }, () => r.next());
      const at = (x: number, y: number) => table[(y % size) * size + (x % size)]!;
      return (x: number, y: number) => {
        x *= size / n;
        y *= size / n;
        const i = Math.floor(x),
          j = Math.floor(y),
          s = x - i,
          t = y - j;
        const a = s * s * (3 - 2 * s),
          b = t * t * (3 - 2 * t);
        return (
          (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) +
          (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b
        );
      };
    });
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const [a, b, c, d, e, f] = layers.map((fn) => fn(x, y)) as [
          number,
          number,
          number,
          number,
          number,
          number,
        ];
        data.set(
          [
            255 * (0.39 * a + 0.25 * b + 0.16 * c + 0.1 * d + 0.06 * e + 0.04 * f),
            255 * (0.5 * d + 0.3 * e + 0.2 * f),
            255 * (0.65 * c + 0.35 * b),
            255 * r.next(),
          ],
          (x + y * n) * 4,
        );
      }
  }
  const tex = new T.DataTexture(data, n, n);
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.magFilter = T.LinearFilter;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
const worldVertex = `
uniform float clock;
attribute float sway;
attribute float board;
varying float grainAxis;
varying vec3 P;
varying vec3 N;
varying vec3 C;
void main(){
  vec4 w=modelMatrix*vec4(position,1.);
  float a=w.x*.48+w.z*.27+clock*1.88;
  w.xz+=sway*.00333*vec2(sin(a)+.22*cos(3.2*a+w.y),.61*cos(a*.74+w.y));
  P=w.xyz;
  grainAxis=board;
  N=mat3(modelMatrix)*normal;
  C=color;
  gl_Position=projectionMatrix*viewMatrix*w;
}`;
const common = `
varying vec3 P;
uniform sampler2D pat;
uniform float clock;
uniform vec3 mist,sky,low,sun;
uniform float mirror;
uniform int kind;
const vec3 beam=vec3(-.48,.78,-.40);
vec3 haze(vec3 c){
 vec3 dir=P-cameraPosition;
 float d=length(dir);
 float h=exp(-max(0.,P.y)*.64);
 float f=1.-exp(-pow(d*.024,1.8)*(.58+.40*h));
 float glow=pow(max(0.,dot(normalize(dir),normalize(vec3(-.24,.19,-1.)))),7.);
 return mix(c, mist*(.57+.31*h)+sun*glow*(kind==0?.17:.47),f);
}
`;
const stoneFragment =
  common +
  `
uniform vec3 shade,moss,flame,lit;
uniform sampler2D groundLight;
varying float grainAxis;
uniform vec4 lamps[3];
uniform vec3 player;
uniform float opened;
varying vec3 N;
varying vec3 C;
vec3 pool(vec3 l, vec3 n,vec3 v,vec3 tint,float power,float wet){
 float d=dot(l,l);
 vec3 dir=l*inversesqrt(d+.00001);
 float spec=pow(max(dot(n,normalize(v+dir)),0.),26.)*wet;
 return tint*(C*(.26+max(dot(n,dir),0.))+spec*.23)*power/(.58+d);
}
void main(){
 if(mirror>.5&&P.y<-.48)discard;
 vec3 n=normalize(N);
 vec3 v=normalize(cameraPosition-P);
 if(dot(n,v)<0.)n=-n;
 // Oblique projection prevents vertical stretching on the walls.
 vec2 uv=P.xz+P.y*vec2(.74,-1.13);
 vec4 a=texture2D(pat,uv*.147);
 vec4 b=texture2D(pat,uv*.39+a.r*.041);
 float grit=texture2D(pat,uv*1.62).g;
 float veins=smoothstep(.29,.51,a.r+.11*(b.g-.5));
 float wet=smoothstep(.29,.6,b.r*.36+a.r*.64);
 vec3 albedo=C*clamp(.12+.7*veins+.57*(a.g-.5)+.4*b.g+.28*(grit-.5)+.19*(b.a-.5),.24,1.46);
 float growth=smoothstep(.61,.76,a.b*.68+b.g*.32+.1*(grit-.5)) * smoothstep(.3,.8,n.y);
 albedo=mix(albedo,moss*(.35+1.1*b.g),growth*.83);
 if(abs(grainAxis)>.5){
   vec2 woodUV=grainAxis>0.?P.xz:P.zx;
   vec2 st=woodUV*vec2(.094,1.7);
   st.y+=.14*texture2D(pat,woodUV*.25).r;
   vec3 fibre=texture2D(pat,st).rgb;
   float rings=.5+.5*sin(94.*st.y+fibre.r*13.+fibre.b*4.);
   albedo=C*mix(.56,1.52,fibre.r*.74+.26*fibre.g)*(.91+.19*rings);
   wet=.54+.43*fibre.r;
 }
 vec4 ground=texture2D(groundLight,(P.xz+vec2(64.,102.))/128.);
 float floorMask=1.-smoothstep(.06,.49,abs(P.y-(ground.a*3.-.5)));
 float shadePattern=smoothstep(.32,.69,texture2D(pat,P.xz*.056+P.y*vec2(.034,.023)).r+.16*(a.r-.5));
 float direct=max(dot(n,beam),0.)*(.24+1.35*shadePattern);
 direct*=1.-floorMask*ground.b*.89;
 float facing=1.-max(dot(n,v),0.);
 vec3 c=albedo*(shade*(.34+.40*max(n.y,0.))+sun*direct*(kind==0?.61:1.15));
 c+=sun*(.02+.24*direct)*pow(facing,3.)*wet;
 c+=sun*.18*pow(max(dot(n,normalize(v+beam)),0.),22.)*wet;
 c+=pool(player-P,n,v,vec3(1.,.73,.42),1.1,wet);
 for(int i=0;i<3;i++){
   vec3 rel=lamps[i].xyz-P;
   float on=lamps[i].w;
   c+=pool(rel,n,v,mix(flame,lit,on),mix(3.3,6.2,on)*(.97+.03*sin(clock*4.+float(i))),wet);
   // Soft occlusion under the stone plinth.
   c*=1.-.8*(1.-smoothstep(.5,1.12,length(rel.xz)))*step(1.32,rel.y);
 }
 c+=pool(vec3(0.,2.,${(end.z + 1).toFixed(1)})-P,n,v,lit,1.+opened*10.,wet);
 float flicker=.92+.055*sin(4.7*clock+P.x)+.035*sin(8.3*clock+P.z);
 vec3 spill=kind==2?vec3(1.,.28,.32):vec3(1.,.42,.095);
 c+=floorMask*ground.g*spill*(albedo*2.3+.109)*flicker;
 c*=1.-floorMask*(.78*ground.r+.095*ground.b);
 c*=.54+.46*smoothstep(-.54,.03,P.y);
 // Compress the brass highlights without lifting black levels in the joints.
 vec3 peak=max(vec3(0.),c-.48);
 c=min(c,vec3(.48))+.5*peak/(.5+peak);
 gl_FragColor=vec4(haze(c),1.);
}`;

const skyFragment =
  common +
  `
void main(){
 vec3 ray=normalize(P-cameraPosition);
 float elevation=max(0.,ray.y);
 vec2 u=ray.xz/max(.12,elevation+.18)*.15;
 float cloud=texture2D(pat,u+vec2(clock*.001,0.)).r;
 vec3 c=mix(low,sky,smoothstep(-.08,.58,elevation+.11*(cloud-.5)));
 c=mix(c,low,.19*smoothstep(.4,.62,cloud));
 float d=length(ray-normalize(vec3(kind==1?-.167:.115,kind==1?.241:.313,-1.)));
 c+=sun*(.39*exp(-d*4.)+1.75*(1.-smoothstep(.059,.061,d)));
 gl_FragColor=vec4(c,1.);
}`;

export class Light {
  readonly theme;
  readonly noise: T.DataTexture;
  readonly ground = new GroundLight();
  readonly mirror = { value: 0 };
  readonly clock = { value: 0 };
  readonly open = { value: 0 };
  readonly lamps = Array.from({ length: 3 }, () => new T.Vector4(0, -100, 0, 0));
  readonly stone: T.ShaderMaterial;
  readonly luminous = new T.MeshBasicMaterial({ vertexColors: true, side: T.DoubleSide });
  private readonly reflection = new T.WebGLRenderTarget(640, 360);
  private readonly reflected = new T.PerspectiveCamera();
  private readonly water: T.Mesh;
  private readonly picture = new T.WebGLRenderTarget(1, 1, { samples: 4 });
  private readonly blur = new T.WebGLRenderTarget(1, 1, { depthBuffer: false });
  private readonly screen = new T.OrthographicCamera(-1, 1, 1, -1, 0, 2);
  private readonly quad = new T.PlaneGeometry(2, 2);
  private readonly soften: T.Mesh<T.PlaneGeometry, T.ShaderMaterial>;
  private readonly finish: T.Mesh<T.PlaneGeometry, T.ShaderMaterial>;
  constructor(
    readonly scene: T.Scene,
    variant: number,
    camera: T.PerspectiveCamera,
    noise?: Uint8Array,
  ) {
    this.noise = grain(noise);
    const t = (this.theme = realms[variant]!);
    const rgb = (c: number) => ({ value: new T.Color(c) });
    const uniforms = {
      kind: { value: variant },
      pat: { value: this.noise },
      groundLight: { value: this.ground.texture },
      mist: rgb(t.fog),
      sky: rgb(t.sky),
      low: rgb(t.horizon),
      sun: rgb(t.sun),
      moss: rgb(t.moss),
      flame: rgb(t.fire),
      lit: rgb(t.light),
      shade: rgb(t.shade),
      clock: this.clock,
      mirror: this.mirror,
      lamps: { value: this.lamps },
      opened: this.open,
      player: { value: camera.position },
    };
    this.stone = new T.ShaderMaterial({
      uniforms,
      vertexColors: true,
      side: T.DoubleSide,
      vertexShader: worldVertex,
      fragmentShader: stoneFragment,
    });
    scene.background = new T.Color(t.fog);
    scene.fog = new T.FogExp2(t.fog, 0.021);
    const sky = new T.Mesh(
      new T.SphereGeometry(176, 40, 20),
      new T.ShaderMaterial({
        side: T.BackSide,
        depthWrite: false,
        uniforms,
        vertexShader: `
     varying vec3 P;void main(){ P=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(P,1.);}`,
        fragmentShader: skyFragment,
      }),
    );
    sky.position.z = -38;
    sky.renderOrder = -10;
    this.water = new T.Mesh(
      new T.PlaneGeometry(320, 320),
      new T.ShaderMaterial({
        uniforms: { ...uniforms, reflection: { value: this.reflection.texture }, deep: rgb(t.water) },
        vertexShader: `varying vec3 P; varying vec4 clip;
       void main(){P=(modelMatrix*vec4(position,1.)).xyz;clip=projectionMatrix*viewMatrix*vec4(P,1.);gl_Position=clip;}`,
        fragmentShader:
          common +
          `
       uniform sampler2D reflection; uniform vec3 deep; varying vec4 clip;
       void main(){
        vec2 st=P.xz*vec2(.14,.42);
        vec2 q=texture2D(pat,st+clock*.017).rb+texture2D(pat,st*.69-clock*.021).gb-1.;
        vec2 uv=clip.xy/clip.w*vec2(.5,-.5)+.5;
        vec3 lake=texture2D(reflection,uv+q*vec2(.021,.064)).rgb;
        float fresnel=pow(1.-max(0.,normalize(cameraPosition-P).y),3.);
        vec3 c=mix(deep*(.6+.51*q.y),lake,.32+.57*fresnel)+sun*.52*smoothstep(.38,.57,q.x);
        gl_FragColor=vec4(mix(c,haze(c),.38),1.);
       }`,
      }),
    );
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.set(0, -0.48, -38);
    scene.add(sky, this.water);
    const pass = (fragmentShader: string) =>
      new T.Mesh(
        this.quad,
        new T.ShaderMaterial({
          uniforms: {
            base: { value: this.picture.texture },
            glow: { value: this.blur.texture },
            texel: { value: new T.Vector2() },
          },
          vertexShader: `varying vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}`,
          fragmentShader: `uniform sampler2D base,glow;uniform vec2 texel;varying vec2 v;` + fragmentShader,
          depthTest: false,
          depthWrite: false,
        }),
      );
    this.soften = pass(`void main(){
     vec3 sum=vec3(0.);
     for(int i=-2;i<=2;i++)for(int j=-2;j<=2;j++){
       vec3 c=texture2D(base,v+vec2(float(i),float(j))*texel*3.).rgb;
       sum+=c*smoothstep(.39,.96,max(c.r,max(c.b,c.g)));
     }
     gl_FragColor=vec4(sum*.04,1.);
   }`);
    this.finish = pass(`void main(){
     vec3 c=texture2D(base,v).rgb;
     vec3 bloom=vec3(0.);
     for(int i=-2;i<=2;i++)for(int j=-2;j<=2;j++){
       bloom+=texture2D(glow,v+vec2(float(i),float(j))*texel*6.).rgb;
     }
     c+=bloom*.017;
     c*=1.06-.53*dot(v-.5,v-.5);
     gl_FragColor=vec4(c,1.);
     #include <colorspace_fragment>
   }`);
  }
  private resize(r: T.WebGLRenderer, camera: T.PerspectiveCamera) {
    const { width, height } = r.domElement;
    if (!width || !height) return;
    const scale = Math.min(1, Math.sqrt(2100000 / (width * height)));
    const w = Math.max(1, Math.round(width * scale)),
      h = Math.max(1, Math.round(height * scale));
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    this.picture.setSize(w, h);
    this.blur.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
    this.reflection.setSize(Math.ceil(w * 0.42), Math.ceil(h * 0.42));
    return { w, h };
  }

  async prepare(r: T.WebGLRenderer, camera: T.PerspectiveCamera, next: () => Promise<void>) {
    if (!this.resize(r, camera)) return;
    const scratch = new T.WebGLRenderTarget(1, 1);
    // Never hold shared renderer state across a frame of the overworld.
    const offscreen = <V>(target: T.WebGLRenderTarget | null, draw: () => V) => {
      const old = r.getRenderTarget(),
        output = r.outputColorSpace;
      try {
        r.setRenderTarget(target);
        if (!target) r.outputColorSpace = T.SRGBColorSpace;
        return draw();
      } finally {
        if (!target) r.outputColorSpace = output;
        r.setRenderTarget(old);
      }
    };
    try {
      await Promise.all([
        offscreen(scratch, () => r.compileAsync(this.scene, camera)),
        offscreen(scratch, () => r.compileAsync(this.soften, this.screen)),
        offscreen(null, () => r.compileAsync(this.finish, this.screen)),
      ]);
      await next();
      for (const target of [this.reflection, this.picture, this.blur]) {
        offscreen(target, () => r.clear());
        await next();
      }
      offscreen(scratch, () => r.render(this.soften, this.screen));
      await next();
      // The sRGB screen program is a distinct variant. Force its first use
      // before the heavy geometry passes, without changing any canvas pixels.
      offscreen(null, () => {
        const rect = r.getScissor(new T.Vector4());
        const enabled = r.getScissorTest();
        try {
          r.setScissor(0, 0, 0, 0);
          r.setScissorTest(true);
          r.render(this.finish, this.screen);
        } finally {
          r.setScissor(rect);
          r.setScissorTest(enabled);
        }
      });
      await next();
      const objects: (T.Mesh | T.Points | T.Sprite | T.Line)[] = [];
      this.scene.traverseVisible((o) => {
        if (o instanceof T.Mesh || o instanceof T.Points || o instanceof T.Sprite || o instanceof T.Line)
          objects.push(o);
      });
      // A one-pixel pass forces actual buffer uploads without shading a full view.
      for (let i = 0; i < objects.length;) {
        const begin = i;
        let vertices = 0;
        while (i < objects.length && vertices < 180000 && i - begin < 36)
          vertices += objects[i++]!.geometry.getAttribute('position').count;
        const batch = objects.slice(begin, i);
        const mask = camera.layers.mask;
        const saved = batch.map((o) => [o.layers.mask, o.frustumCulled] as const);
        try {
          camera.layers.set(30);
          for (const o of batch) {
            o.layers.enable(30);
            o.frustumCulled = false;
          }
          offscreen(scratch, () => r.render(this.scene, camera));
        } finally {
          camera.layers.mask = mask;
          batch.forEach((o, j) => {
            [o.layers.mask, o.frustumCulled] = saved[j]!;
          });
        }
        await next();
      }
    } finally {
      scratch.dispose();
    }
  }

  render(r: T.WebGLRenderer, camera: T.PerspectiveCamera) {
    const size = this.resize(r, camera);
    if (!size) return;
    const { w, h } = size;
    const old = r.getRenderTarget(),
      output = r.outputColorSpace;
    try {
      const c = this.reflected;
      c.copy(camera);
      c.position.y = 2 * this.water.position.y - camera.position.y;
      c.rotation.set(-camera.rotation.x, camera.rotation.y, 0, 'YXZ');
      this.water.visible = false;
      this.mirror.value = 1;
      r.setRenderTarget(this.reflection);
      r.clear();
      r.render(this.scene, c);
      this.water.visible = true;
      this.mirror.value = 0;
      r.setRenderTarget(this.picture);
      r.clear();
      r.render(this.scene, camera);
      for (const pass of [this.soften, this.finish]) pass.material.uniforms.texel!.value.set(1 / w, 1 / h);
      r.setRenderTarget(this.blur);
      r.render(this.soften, this.screen);
      r.setRenderTarget(null);
      r.outputColorSpace = T.SRGBColorSpace;
      r.render(this.finish, this.screen);
    } finally {
      this.water.visible = true;
      this.mirror.value = 0;
      r.outputColorSpace = output;
      r.setRenderTarget(old);
    }
  }
  dispose() {
    for (const r of [
      this.picture,
      this.reflection,
      this.blur,
      this.quad,
      this.soften.material,
      this.finish.material,
      this.noise,
      this.ground.texture,
    ])
      r.dispose();
  }
}
