import * as T from 'three';
import { Craft, tau } from './craft';
import type { Garden } from './garden';
import type { Light } from './light';
import type { Tile } from './routes';

const gold = 0xffc465,
  cream = 0xffedbc,
  violet = 0xc58aff;
export const names = [
  ['旧灯芯', '石中门', '无声铃'],
  ['阶前日晷', '双阙旗', '日轮残片'],
  ['星纸船', '水中灯', '月牙印'],
] as const;

export class Relic {
  readonly at: T.Vector3;
  readonly token = new T.Group();
  readonly name: string;
  found = false;
  private since = 0;
  private readonly seal: T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>;
  private readonly halo: T.Sprite;
  constructor(tile: Tile, variant: number, index: number, garden: Garden, fx: Light) {
    const { x, y, z } = tile;
    this.at = new T.Vector3(x, y, z);
    this.name = names[variant]![index]!;
    const m = garden.rock;
    m.lathe(
      [0x385669, 0x905545, 0x433756][variant]!,
      x,
      y,
      z,
      [
        [0.62, 0],
        [0.62, 0.105],
        [0.49, 0.18],
        [0.46, 0.24],
        [0.28, 0.35],
        [0.236, 0.63],
        [0.51, 0.78],
        [0.51, 0.86],
        [0, 0.86],
      ],
      12,
    );
    for (const [radius, h] of [
      [0.574, 0.136],
      [0.45, 0.242],
      [0.313, 0.366],
      [0.264, 0.602],
      [0.52, 0.804],
    ] as const)
      m.lathe(
        0xda9e59,
        x,
        y + h,
        z,
        [
          [radius, -0.022],
          [radius, 0.027],
        ],
        12,
      );
    for (let i = 0; i < 12; i++) {
      const a = (i * tau) / 12;
      m.rod(
        0x95582f,
        [x + 0.273 * Math.sin(a), y + 0.34, z + 0.273 * Math.cos(a)],
        [x + 0.218 * Math.sin(a), y + 0.64, z + 0.218 * Math.cos(a)],
        0.018,
      );
    }
    const glyph = new Craft();
    for (const r of [0.31, 0.44])
      glyph.shape(new T.TorusGeometry(r, 0.012, 5, 48), gold, 0, 0, 0, Math.PI / 2);
    for (let i = 0; i < 8; i++) {
      const a = (i * tau) / 8;
      glyph.leaf(cream, [0, 0, 0], [Math.sin(a) * 0.36, 0.015, Math.cos(a) * 0.36], 0.059, 0.017, a);
    }
    this.seal = glyph.mount(fx.scene, new T.MeshBasicMaterial({ vertexColors: true, side: T.DoubleSide }));
    this.seal.position.set(x, y + 0.872, z);
    this.seal.material.color.setScalar(0.36);
    const ring = (r: number, c: number, ry = 0) =>
      glyph.shape(new T.TorusGeometry(r, 0.018, 6, 44), c, 0, 0, 0, 0, ry);
    const gem = (r: number, c: number, h = 0) =>
      glyph.shape(new T.OctahedronGeometry(r).scale(0.86, 1.37, 0.86), c, 0, h, 0);
    switch (variant * 3 + index) {
      case 0:
        glyph.lathe(gold, 0, 0, 0, [
          [0.22, -0.23],
          [0.12, -0.19],
          [0.08, -0.064],
          [0.28, 0.032],
          [0.28, 0.088],
          [0, 0.076],
        ]);
        glyph.shape(
          new T.SphereGeometry(0.112, 12, 9).scale(0.81, 1.55, 0.81),
          cream,
          0,
          0.214,
          0,
          0,
          0,
          0.16,
        );
        break;
      case 1:
        for (const s of [-1, 1]) glyph.box(violet, s * 0.203, -0.06, 0, 0.065, 0.48, 0.098);
        glyph.shape(new T.TorusGeometry(0.203, 0.043, 7, 28, Math.PI), gold, 0, 0.17, 0);
        glyph.box(gold, 0, -0.31, 0, 0.58, 0.061, 0.13);
        gem(0.091, cream);
        break;
      case 2:
        glyph.lathe(
          gold,
          0,
          0,
          0,
          [
            [0.286, -0.205],
            [0.29, -0.15],
            [0.22, -0.116],
            [0.175, 0.174],
            [0.078, 0.226],
            [0, 0.24],
          ],
          16,
        );
        glyph.shape(new T.TorusGeometry(0.08, 0.021, 6, 20), cream, 0, 0.308, 0);
        for (const h of [-0.14, -0.072, 0.143])
          glyph.shape(
            new T.TorusGeometry(h < -0.1 ? 0.22 : 0.196, 0.012, 4, 32),
            cream,
            0,
            h,
            0,
            Math.PI / 2,
          );
        gem(0.07, cream, -0.232);
        break;
      case 3:
        glyph.shape(new T.CylinderGeometry(0.34, 0.36, 0.072, 24), gold, 0, -0.09, 0);
        glyph.triangle(cream, [-0.19, -0.05, 0], [0.17, -0.05, 0], [0.17, 0.27, 0]);
        for (let i = 0; i < 12; i++)
          glyph.box(
            0x853420,
            0.275 * Math.sin((i * tau) / 12),
            -0.048,
            0.275 * Math.cos((i * tau) / 12),
            0.021,
            0.02,
            0.084,
            (i * tau) / 12,
          );
        break;
      case 4:
        for (const s of [-1, 1]) {
          glyph.rod(gold, [s * 0.106, -0.39, 0], [s * 0.106, 0.31, 0], 0.019);
          glyph.box(0xc63223, s * 0.23, 0.098, 0, 0.23, 0.372, 0.03);
          glyph.shape(new T.OctahedronGeometry(0.061).scale(1, 1.5, 0.58), gold, s * 0.23, 0.117, 0);
          glyph.box(cream, s * 0.23, -0.056, 0, 0.25, 0.03, 0.04);
          glyph.shape(new T.OctahedronGeometry(0.051), cream, s * 0.106, 0.352, 0);
        }
        break;
      case 5:
        ring(0.221, gold);
        ring(0.16, cream, 0.75);
        gem(0.109, gold);
        for (let i = 0; i < 12; i++) {
          const a = (i * tau) / 12;
          glyph.shape(
            new T.OctahedronGeometry(0.066).scale(0.41, 1.3, 0.5),
            gold,
            Math.sin(a) * 0.31,
            Math.cos(a) * 0.31,
            0,
            0,
            0,
            -a,
          );
        }
        break;
      case 6:
        for (const s of [-1, 1]) {
          glyph.triangle(gold, [s * 0.26, -0.125, 0], [s * 0.46, 0.121, 0.162], [s * 0.46, 0.121, -0.162]);
          glyph.quad(
            cream,
            [-0.26, -0.125, 0.071 * s],
            [0.26, -0.125, 0.071 * s],
            [0.46, 0.121, 0.162 * s],
            [-0.46, 0.121, 0.162 * s],
          );
          glyph.triangle(gold, [-0.25, 0, 0.075 * s], [0.25, 0, 0.075 * s], [0.04, 0.273, 0]);
        }
        break;
      case 7:
        for (let i = 0; i < 13; i++) {
          const a = (tau * i) / 13;
          glyph.leaf(
            i % 2 ? 0xff8bb8 : cream,
            [0, -0.167, 0],
            [0.33 * Math.sin(a), 0.17, 0.33 * Math.cos(a)],
            0.084,
            -0.081,
            a,
          );
        }
        gem(0.095, gold, 0.13);
        break;
      case 8:
        for (let i = 0; i < 18; i++) {
          const arc = (j: number, w: number): [number, number, number] => [
            0.315 * Math.sin((j / 18 - 0.5) * 3.96),
            -0.31 * Math.cos((j / 18 - 0.5) * 3.96) + w * Math.sin((j * Math.PI) / 18),
            0,
          ];
          glyph.quad(cream, arc(i, 0), arc(i + 1, 0), arc(i + 1, 0.152), arc(i, 0.152));
        }
        gem(0.081, violet, 0.121);
        break;
    }
    glyph.mount(
      this.token,
      new T.ShaderMaterial({
        vertexColors: true,
        side: T.DoubleSide,
        vertexShader: `varying vec3 c;
      void main(){
        vec3 n=normalize(normalMatrix*normal);
        float shine=pow(max(0.,dot(n,normalize(vec3(-.44,.62,.81)))),18.);
        c=color*(.38+.48*abs(n.y)+.16*n.x)+shine*.34;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
        fragmentShader: `varying vec3 c;void main(){gl_FragColor=vec4(c,1.);}`,
      }),
    );
    this.halo = garden.aura(x, y + 1.46, z, 1.92, violet, 0.56);
    fx.scene.add(this.token);
  }
  reset() {
    this.found = false;
    this.since = 0;
    this.token.visible = this.halo.visible = true;
  }
  collect(time: number) {
    this.found = true;
    this.since = time;
  }
  update(time: number) {
    if (!this.token.visible) return;
    const f = this.found ? Math.min(1, (time - this.since) / 0.85) : 0;
    const ease = f * f * (3 - 2 * f);
    this.token.position.copy(this.at);
    this.token.position.y += 1.483 + 0.087 * Math.sin(time * 2 + this.at.z) + 0.51 * ease;
    this.token.rotation.set(0.09 * Math.sin(time * 2), time * 0.84 + ease * 4, 0.08 * Math.cos(time));
    this.token.scale.setScalar(1 - ease + 0.18 * Math.sin(f * Math.PI));
    this.halo.position.copy(this.token.position);
    this.halo.material.opacity = (0.52 + Math.sin(f * Math.PI)) * (1 - ease);
    this.seal.material.color.setScalar(0.36 + 0.64 * ease);
    if (f === 1) {
      this.token.visible = false;
      this.halo.visible = false;
    }
  }
}
