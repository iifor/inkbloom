import * as THREE from 'three';
import { color } from '@/content/palette';
import { ALWAYS_COLOR, GeometryBuilder } from '@/engine/render/geometry-builder';
import { makeInkMaterial } from '@/engine/render/ink-material';
import { ALTAR_SURFACE } from '@/world/city/travel-altar';

const TAU = Math.PI * 2;
const DECK = ALTAR_SURFACE + 0.012;
const up = { x: 0, y: 1, z: 0 };
const gold = color('yellow'), red = color('red'), ivory = color('cream');
const teal = color('teal'), blue = color('blue'), violet = color('purple'), sky = color('sky');

function polar(r: number, a: number, y: number) {
  return { x: Math.sin(a) * r, y, z: Math.cos(a) * r };
}

/** Shared centres and heights for the three original colliders and their two silhouettes. */
export function altarPosts(yaw: number) {
  return [-1, 0, 1].map(i => ({
    ...polar(2.65, yaw + i * 0.65, 0),
    h: i === 0 ? 1.65 : 1.12,
    middle: i === 0,
  }));
}

function band(g: GeometryBuilder, inner: number, outer: number, tint: number,
  start = 0, arc = TAU, y = DECK) {
  const n = Math.max(2, Math.ceil(48 * arc / TAU));
  for (let i = 0; i < n; i++) {
    const a = start + arc * i / n, b = start + arc * (i + 1) / n;
    g.quad(polar(inner, a, y), polar(outer, a, y), polar(outer, b, y), polar(inner, b, y),
      up, tint, ALWAYS_COLOR);
  }
}

function column(g: GeometryBuilder, tint: number, x: number, z: number,
  base: number, top: number, foot: number, cap = foot, sides = 8) {
  const shape = new THREE.CylinderGeometry(cap, foot, top - base, sides);
  g.meshSmooth(shape, new THREE.Matrix4().makeTranslation(x, (base + top) / 2, z), tint, ALWAYS_COLOR);
  shape.dispose();
}

/** Two ranks of inlaid sun rays. Keep the entire centre flush for travel and combat. */
function sunCourt(g: GeometryBuilder) {
  column(g, color('limewash'), 0, 0, ALTAR_SURFACE, DECK - 0.004, 2.06, 2.06, 48);
  band(g, 1.65, 2.06, red);
  band(g, 1.98, 2.08, gold, 0, TAU, DECK + 0.005);
  band(g, 1.58, 1.64, gold);
  band(g, 0.54, 0.64, red);
  column(g, gold, 0, 0, DECK - 0.005, DECK, 0.49, 0.49, 32);
  for (let i = 0; i < 16; i++) {
    const a = i * TAU / 16, y = DECK + 0.005;
    g.quad(polar(0.68, a, y), polar(0.94, a - 0.15, y),
      polar(i % 2 ? 1.26 : 1.54, a, y), polar(0.94, a + 0.15, y),
      up, i % 2 ? gold : red, ALWAYS_COLOR);
    band(g, 1.74, 1.88, i % 4 ? gold : ivory, a - 0.08, 0.16, y);
  }
}

function lantern(g: GeometryBuilder, x: number, z: number, h: number) {
  column(g, color('bark'), x, z, -0.12, 0.19, 0.34, 0.28);
  column(g, red, x, z, 0.19, h - 0.51, 0.21, 0.17);
  column(g, gold, x, z, 0.19, 0.26, 0.28, 0.23);
  column(g, color('bark'), x, z, h - 0.55, h - 0.46, 0.19, 0.32);
  column(g, gold, x, z, h - 0.46, h - 0.41, 0.32, 0.27);
  column(g, ivory, x, z, h - 0.41, h - 0.06, 0.237);
  for (let i = 0; i < 8; i++) {
    const rib = polar(0.235, i * TAU / 8, 0);
    column(g, red, x + rib.x, z + rib.z, h - 0.41, h - 0.06, 0.02, 0.02, 4);
  }
  column(g, gold, x, z, h - 0.06, h - 0.02, 0.34);
  column(g, red, x, z, h - 0.02, h + 0.02, 0.34, 0.234);
  column(g, red, x, z, h + 0.02, h + 0.1, 0.234, 0.1);
  for (let i=0;i<4;i++) {
    const rim=polar(.293,Math.PI*i/2+Math.PI/4,0);
    column(g,gold,x+rim.x,z+rim.z,h-.26,h-.053,.017,.012,4);
    column(g,red,x+rim.x,z+rim.z,h-.4,h-.24,.045,.025,5);
  }
  column(g, gold, x, z, h + 0.1, h + 0.15, 0.085, 0.05);
}

/** A small suspended sun, facing the square from above the back lantern. */
function sunWheel(g: GeometryBuilder) {
  const hoop = new THREE.TorusGeometry(0.38, 0.027, 4, 28);
  g.meshSmooth(hoop, new THREE.Matrix4(), gold, ALWAYS_COLOR);
  hoop.dispose();
  const sun = new THREE.SphereGeometry(0.17, 12, 6);
  g.meshSmooth(sun, new THREE.Matrix4().makeScale(1, 1, 0.4), color('orange'), ALWAYS_COLOR);
  sun.dispose();
  const ray = new THREE.OctahedronGeometry(1);
  for(let i=0;i<8;i++){
    const a=i*TAU/8;
    const m=new THREE.Matrix4().makeRotationZ(a+.27)
      .scale(new THREE.Vector3(.107,.047,.035)).setPosition(.254*Math.cos(a),.254*Math.sin(a),0);
    g.mesh(ray,m,i%2?ivory:gold,ALWAYS_COLOR);
  }
  for (let i = 0; i < 12; i++) {
    const a = i * TAU / 12;
    const m = new THREE.Matrix4().makeRotationZ(a)
      .scale(new THREE.Vector3(i % 3 ? 0.085 : 0.15, 0.044, 0.045))
      .setPosition(0.38 * Math.cos(a), 0.38 * Math.sin(a), 0);
    g.mesh(ray, m, i % 3 ? gold : red, ALWAYS_COLOR);
  }
  ray.dispose();
}

/** A folded petal with a raised vein, also closed underneath for low viewing angles. */
function petals(g: GeometryBuilder, x: number, y: number, z: number, n: number,
  reach: number, rise: number, phase: number, a: number, b: number) {
  const petal = new THREE.BufferGeometry();
  // Curl the outer half of the large petals back up around the pearl.
  // Keep the twelve floor rosettes shallow and cheap.
  const large=reach>0.32;
  petal.setAttribute('position', new THREE.Float32BufferAttribute(large ? [
    0,0,0, -.29,.13,.48, -.22,.49,.83, 0,1,1, .22,.49,.83, .29,.13,.48,
    0,.29,.52, 0,.61,.82,
  ] : [0, 0, 0, -0.31, 0.21, 0.56, 0, 1, 1, 0.31, 0.21, 0.56, 0, 0.47, 0.53], 3));
  petal.setIndex(large ? [
    0,1,6, 1,2,6, 6,2,7, 2,3,7, 7,3,4, 7,4,6, 6,4,5, 6,5,0,
    0,5,1, 1,5,4, 1,4,2, 2,4,3,
  ] : [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4, 0, 2, 1, 0, 3, 2]);
  for (let i = 0; i < n; i++) {
    const m = new THREE.Matrix4().makeRotationY(i * TAU / n + phase)
      .scale(new THREE.Vector3(reach, rise, reach)).setPosition(x, y, z);
    g.mesh(petal, m, i % 2 ? a : b, ALWAYS_COLOR);
  }
  petal.dispose();
}

function inkCourt(g: GeometryBuilder) {
  column(g, color('ink'), 0, 0, ALTAR_SURFACE, DECK - 0.004, 2.06, 2.06, 48);
  band(g, 1.93, 2.08, teal);
  band(g, 1.86, 1.91, blue);
  for (let i = 0; i < 12; i++) {
    const a = i * TAU / 12;
    const r = polar(1.48, a, DECK);
    const y=DECK+.006;
    g.quad(polar(1.65,a+.25,y),polar(1.78,a+.19,y),polar(1.99,a+.25,y),polar(1.78,a+.31,y),
      up, i%3 ? sky : ivory, ALWAYS_COLOR);
    petals(g, r.x, r.y, r.z, 5, 0.31, 0.063, a, i % 2 ? blue : violet, teal);
  }
}

function lotusStem(g: GeometryBuilder, x: number, z: number, h: number) {
  column(g, color('slateTile'), x, z, -0.12, 0.3, 0.34, 0.23);
  column(g, teal, x, z, 0.3, h - 0.25, 0.21, 0.11);
  petals(g, x, 0.2, z, 7, 0.31, 0.48, 0, blue, teal);
  petals(g, x, h - 0.46, z, 8, 0.33, 0.31, 0.26, blue, violet);
  petals(g, x, h - 0.38, z, 6, 0.23, 0.45, 0, teal, sky);
  column(g, ivory, x, z, h - 0.34, h + 0.12, 0.12, 0.035);
}

function lotus(g: GeometryBuilder) {
  petals(g, 0, 0, 0, 10, 0.78, 0.27, 0, teal, blue);
  petals(g, 0, 0.035, 0, 8, 0.57, 0.48, 0.32, violet, sky);
  petals(g, 0, 0.09, 0, 6, 0.29, 0.52, 0.1, teal, sky);
  const pearl = new THREE.SphereGeometry(0.125, 10, 6);
  g.meshSmooth(pearl, new THREE.Matrix4().makeTranslation(0, 0.67, 0), ivory, ALWAYS_COLOR);
  pearl.dispose();
}

function ripples(g: GeometryBuilder) {
  for (let i = 0; i < 3; i++) {
    const a = i * TAU / 3;
    band(g, 0.47, 0.505, violet, a, 1.6);
    band(g, 0.83, 0.855, sky, a + 0.45, 1.4);
    band(g, 1.07, 1.115, teal, a + 1.12, 1.25);
  }
}

function sparks(g: GeometryBuilder) {
  const spark = new THREE.OctahedronGeometry(0.06);
  for (let i = 0; i < 24; i++) {
    const p = polar(1.7, i * 2.39996, (i % 7) * 0.23);
    g.mesh(spark, new THREE.Matrix4().makeTranslation(p.x, p.y, p.z), ivory, ALWAYS_COLOR);
  }
  spark.dispose();
}

/** Each court is a static batch. Only the emblem, ripples and charge particles move.
 * All meshes belong to the travel altar and are released together by disposeTree. */
export class AltarVisuals {
  private readonly seal: THREE.Mesh;
  private readonly sun: THREE.Mesh;
  private readonly pool: THREE.Mesh;
  private readonly flower: THREE.Mesh;
  private readonly waves: THREE.Mesh;
  private readonly motes: THREE.Mesh;
  private readonly light = makeInkMaterial({ shadeBias: 0.18 });
  private time = 0;

  constructor(parent: THREE.Group, yaw: number, stone: THREE.Material) {
    const mount = (name: string, build: (g: GeometryBuilder) => void, material: THREE.Material = this.light) => {
      const g = new GeometryBuilder();
      build(g);
      const mesh = new THREE.Mesh(g.build(), material);
      mesh.name = 'altar:' + name;
      parent.add(mesh);
      return mesh;
    };
    const posts = altarPosts(yaw);
    this.seal = mount('seal', g => {
      sunCourt(g);
      for (const p of posts) lantern(g, p.x, p.z, p.h);
    }, stone);
    this.pool = mount('ink-pool', g => {
      inkCourt(g);
      for (const p of posts) lotusStem(g, p.x, p.z, p.h);
    }, stone);
    const rear = posts.find(p => p.middle)!;
    this.sun = mount('sun-wheel', sunWheel);
    this.sun.position.set(rear.x, rear.h + 0.73, rear.z);
    this.sun.rotation.y = yaw;
    this.flower = mount('ink-stronghold', lotus);
    this.flower.position.set(rear.x, rear.h + 0.15, rear.z);
    this.waves = mount('ripples', ripples);
    this.motes = mount('charging-motes', sparks);
    this.motes.visible = false;
  }

  setInk(ink: boolean): void {
    this.seal.visible = this.sun.visible = !ink;
    this.pool.visible = this.flower.visible = this.waves.visible = ink;
  }

  update(dt: number, charge: number): void {
    this.time += dt;
    const breath = Math.sin(this.time * 1.55);
    if (this.pool.visible) {
      const spread = 0.98 + breath * 0.06 + charge * 0.12;
      this.flower.scale.set(spread, 1 - breath * 0.07, spread);
      this.flower.rotation.y = this.time * 0.12;
      this.waves.rotation.y = this.time * -0.19;
      this.waves.scale.x = this.waves.scale.z = 1 + breath * 0.035;
    } else {
      this.sun.rotation.z = this.time * 0.11;
      this.sun.scale.setScalar(0.96 + breath * 0.04 + charge * 0.07);
    }
    this.motes.visible = charge > 0;
    this.motes.rotation.y += dt * (0.6 + charge * 1.8);
    this.motes.position.y = 0.3 + charge * 1.2;
    this.motes.scale.setScalar(1 - charge * 0.45);
    this.light.uniforms.uShadeBias!.value = 0.18 + charge * 0.58;
  }
}
