import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { PhysicsWorld, makeBody } from '@/engine/physics/world';

describe('physics', () => {
  it('keeps the chase camera clear when only the edge of the view grazes a wall', () => {
    const w = new PhysicsWorld();
    w.addBox('house', { x: 0.1, y: 0, z: 1 }, { x: 3, y: 4, z: 2 });
    const eye = new THREE.Vector3(0, 1, 0), back = new THREE.Vector3(0, 0, 1);
    expect(w.raycast(eye, back, 3)).toBeNull();
    expect(w.cameraTravel(eye, back, 3, 0.2)).toBeCloseTo(0.8, 3);
    eye.z = 1.1;
    expect(w.cameraTravel(eye, back, 3, 0.2)).toBe(0);
  });

  it('makes room for a transformed body beside a house corner', () => {
    const w = new PhysicsWorld();
    w.addBox('house', {x: 0, y: 0, z: -4}, {x: 3, y: 4, z: 3});
    w.addBox('wall', {x: -4, y: 0, z: 0}, {x: 0, y: 4, z: 3});
    const body = makeBody(new THREE.Vector3(-0.35, 0, -0.35), 0.35, 1.8);
    w.resizeFootprint(body, 0.85);
    expect(body.halfW).toBe(0.85);
    expect(w.overlapsBody(body)).toBe(false);
    expect(body.pos.y).toBe(0);
  });
  it('raycasts across grid cells and reports the nearest face', () => {
    const w = new PhysicsWorld(8);
    w.addBox('a', { x: 40, y: 0, z: -1 }, { x: 42, y: 4, z: 1 });
    const nearest = w.addBox('a', { x: 20, y: 0, z: -1 }, { x: 22, y: 4, z: 1 });
    const hit = w.raycast({ x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 100);
    expect(hit).not.toBeNull();
    expect(hit!.dist).toBeCloseTo(20);
    expect(hit!.normal.x).toBe(-1);
    expect(hit!.box).toBe(nearest);
  });

  it('finds a box spanning many cells from far away', () => {
    const w = new PhysicsWorld(8);
    w.addBox('ground', { x: -200, y: -1, z: -200 }, { x: 200, y: 0, z: 200 });
    expect(w.groundBelow(150, 10, -120)).toBeCloseTo(0);
  });

  it('keeps the door and adjacent wall on the same solid facade', () => {
    const w = new PhysicsWorld(8);
    const house = w.addBox('house', { x: 0, y: 0, z: 0 }, { x: 8, y: 6, z: 8 });
    for (const [x, y] of [
      [4, 1],
      [1, 4],
    ] as const) {
      const hit = w.raycast({ x, y, z: 20 }, { x: 0, y: 0, z: -1 }, 30)!;
      expect(hit.box).toBe(house);
      expect(hit.point.toArray()).toEqual([x, y, 8]);
      expect(hit.dist).toBe(12);
      expect(hit.normal.toArray()).toEqual([0, 0, 1]);
    }
  });

  it('removes a group without disturbing others', () => {
    const w = new PhysicsWorld(8);
    w.addBox('keep', { x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 });
    w.addBox('drop', { x: 0, y: 2, z: 0 }, { x: 1, y: 3, z: 1 });
    w.removeGroup('drop');
    expect(w.boxCount).toBe(1);
    expect(w.raycast({ x: 0.5, y: 10, z: 0.5 }, { x: 0, y: -1, z: 0 })!.point.y).toBeCloseTo(1);
  });

  it('steps a body up a terrace and lands it on the ground', () => {
    const w = new PhysicsWorld(8);
    w.addBox('g', { x: -10, y: -1, z: -10 }, { x: 0, y: 0, z: 10 });
    w.addBox('g', { x: 0, y: -1, z: -10 }, { x: 10, y: 0.5, z: 10 });
    const body = makeBody(new THREE.Vector3(-2, 0, 0), 0.35, 1.8, 0.55);
    body.onGround = true;
    for (let i = 0; i < 60; i++) {
      body.vel.set(5, body.vel.y - 22 * (1 / 60), 0);
      w.moveBody(body, 1 / 60);
    }
    expect(body.pos.x).toBeGreaterThan(2);
    expect(body.pos.y).toBeCloseTo(0.5, 2);
    expect(body.onGround).toBe(true);
  });
});

describe('smooth ground', () => {
    it('blocks steep ground consistently even at tiny movement increments', () => {
      for (const dt of [1 / 144, 1 / 60, 1 / 20]) {
        const w = new PhysicsWorld();
        w.ground = x => x * 1.3;
        const b = makeBody(new THREE.Vector3(0, 0, 0), 0.4, 1.8);
        b.onGround = true;
        for (let i = 0; i < 60; i++) {
          b.vel.set(0.5, -22 * dt, 0);
          w.moveBody(b, dt);
          expect(b.landVel).toBe(0);
        }
        expect(b.pos.x).toBeCloseTo(0);
        expect(b.onGround).toBe(true);
      }
    });

  /** A ramp rising along +x at `slope`, flat below x = 0. */
  const ramp =
    (slope: number) =>
    (x: number): number =>
      Math.max(0, x) * slope;

  function world(slope: number): PhysicsWorld {
    const w = new PhysicsWorld(8);
    const r = ramp(slope);
    w.ground = (x) => r(x);
    return w;
  }

  const run = (w: PhysicsWorld, b: ReturnType<typeof makeBody>, seconds: number, vx: number): void => {
    for (let t = 0; t < seconds; t += 1 / 60) {
      b.vel.x = vx;
      b.vel.y -= 22 / 60;
      w.moveBody(b, 1 / 60);
    }
  };

  it('lands a falling body on the ground and keeps it there', () => {
    const w = world(0.3);
    const b = makeBody(new THREE.Vector3(5, 10, 0), 0.4, 1.8);
    run(w, b, 2, 0);
    expect(b.onGround).toBe(true);
    expect(b.pos.y).toBeCloseTo(1.5, 2);
  });

  it('walks up a gentle hill and back down it without leaving the ground', () => {
    const w = world(0.5);
    const b = makeBody(new THREE.Vector3(-2, 0, 0), 0.4, 1.8);
    run(w, b, 3, 4);
    expect(b.pos.x).toBeGreaterThan(8);
    expect(b.pos.y).toBeCloseTo(b.pos.x * 0.5, 1);
    let airborne = 0;
    for (let t = 0; t < 2; t += 1 / 60) {
      run(w, b, 1 / 60, -6);
      if (!b.onGround) airborne++;
    }
    expect(airborne).toBe(0);
  });

  it('stops at ground too steep to climb, like a wall', () => {
    const w = world(2.5);
    const b = makeBody(new THREE.Vector3(-3, 0, 0), 0.4, 1.8);
    run(w, b, 2, 4);
    expect(b.pos.x).toBeLessThan(0.5);
    expect(b.pos.y).toBeLessThan(1);
  });

  it('reports a terrain hit with an upward normal unless a closer box blocks it', () => {
    const w = world(0.5);
    const hit = w.raycast({ x: -10, y: 5, z: 0 }, { x: 1, y: 0, z: 0 }, 100)!;
    expect(hit.point.x).toBeCloseTo(10, 1);
    expect(hit.normal.y).toBeGreaterThan(0.8);
    expect(hit.normal.x).toBeLessThan(0);
    expect(hit.box.group).toBe('ground');
    // a box in front of the hill still wins
    const obstacle = w.addBox('a', { x: 2, y: 0, z: -1 }, { x: 3, y: 8, z: 1 });
    const box = w.raycast({ x: -10, y: 5, z: 0 }, { x: 1, y: 0, z: 0 }, 100)!;
    expect(box.box).toBe(obstacle);
    expect(box.dist).toBe(12);
    expect(box.normal.x).toBe(-1);
    expect(w.groundBelow(20, 50, 0)).toBeCloseTo(10, 1);
  });
});

describe('ray hits on rotated houses', () => {
  /** A house centred on (10, -4), 8 by 6 across, from y 2 to 6. */
  const house = { x: 10, z: -4, angle: 0.6, hx: 4, hz: 3, y0: 2, y1: 6 };
  const build = (angle: number) => {
    const w = new PhysicsWorld(8);
    const { x, z, hx, hz, y0, y1 } = house;
    w.addBox('house', { x: x - hx, y: y0, z: z - hz }, { x: x + hx, y: y1, z: z + hz }, {}, angle);
    return w;
  };
  /** A point in the house's own frame (y from its floor), in the world. */
  const world = (angle: number, u: number, y: number, v: number) => {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return new THREE.Vector3(house.x + c * u + s * v, house.y0 + y, house.z - s * u + c * v);
  };

  for (const angle of [house.angle, Math.PI / 2, -Math.PI])
    it(`returns the correct contact point and outward normal at yaw ${angle.toFixed(2)}`, () => {
      const w = build(angle);
      const at = (u: number, y: number, v: number) => world(angle, u, y, v);
      const front = at(0, 0, 1).sub(at(0, 0, 0));
      const right = at(1, 0, 0).sub(at(0, 0, 0));
      const check = (from: THREE.Vector3, point: THREE.Vector3, normal: THREE.Vector3) => {
        const direction = point.clone().sub(from).normalize();
        const hit = w.raycast(from, direction, 50)!;
        expect(hit.box.group).toBe('house');
        expect(hit.dist).toBeCloseTo(from.distanceTo(point), 8);
        expect(hit.point.distanceTo(point)).toBeLessThan(1e-8);
        expect(hit.normal.distanceTo(normal)).toBeLessThan(1e-8);
      };
      check(at(2.5, 1.5, 12), at(2.5, 1.5, 3), front);
      check(at(0, 1.2, 12), at(0, 1.2, 3), front);
      check(at(12, 1.5, 0.5), at(4, 1.5, 0.5), right);
      check(at(-12, 1.5, 0.5), at(-4, 1.5, 0.5), right.clone().negate());
      check(at(-1, 1.5, -12), at(-1, 1.5, -3), front.clone().negate());
      check(at(0.5, 20, 0.3), at(0.5, 4, 0.3), new THREE.Vector3(0, 1, 0));
      // A slanted ray near the front corner still hits the front wall.
      check(at(3.9, 1.5, 12), at(3.75, 1.5, 3), front);
    });

  it('collides a box turned by a whole quarter as its AABB', () => {
    const w = build(Math.PI / 2);
    const [box] = w.query({ x: 9, y: 3, z: -5 }, { x: 11, y: 4, z: -3 });
    expect(box!.turn).toBeUndefined();
    expect(box).not.toHaveProperty('frame');
    // 8 along x turned a quarter is 8 along z
    expect(box!.max.z - box!.min.z).toBeCloseTo(8, 9);
    expect(box!.max.x - box!.min.x).toBeCloseTo(6, 9);
  });
});

describe('boxes with a yaw', () => {
  const floor = (w: PhysicsWorld): void => {
    w.addBox('g', { x: -50, y: -1, z: -50 }, { x: 50, y: 0, z: 50 });
  };
  /** A 20 m wall, 1 m thick, turned 45°: it runs along (1, -1) and faces (1, 1) / √2. */
  const wall = (w: PhysicsWorld) =>
    w.addBox('w', { x: -10, y: 0, z: -0.5 }, { x: 10, y: 4, z: 0.5 }, {}, Math.PI / 4);

  it('slides a body walking into a 45° wall along it', () => {
    const w = new PhysicsWorld(8);
    floor(w);
    wall(w);
    const b = makeBody(new THREE.Vector3(-3, 0, -3), 0.35, 1.8);
    b.onGround = true;
    for (let i = 0; i < 180; i++) {
      b.vel.set(4, b.vel.y - 22 / 60, 0);
      w.moveBody(b, 1 / 60);
    }
    // half the push goes into the wall and is lost, the rest carries the body along it
    expect(b.pos.x).toBeGreaterThan(3);
    expect(b.pos.z).toBeLessThan(-3);
    const gap = -(b.pos.x + b.pos.z) / Math.SQRT2;
    expect(gap).toBeGreaterThan(0.5 + 0.35 * Math.SQRT2 - 0.01);
    expect(b.hitWall).toBe(true);
    expect(b.wallNormal.x).toBeCloseTo(-Math.SQRT1_2, 3);
    expect(b.wallNormal.z).toBeCloseTo(-Math.SQRT1_2, 3);
    expect(b.onGround).toBe(true);
    expect(b.pos.y).toBeCloseTo(0, 3);
  });

  it('stands a body on a turned box, and not on the empty corners of its AABB', () => {
    const w = new PhysicsWorld(8);
    floor(w);
    w.addBox('b', { x: 8, y: 0, z: -2 }, { x: 12, y: 1, z: 2 }, {}, Math.PI / 4);
    const fall = (x: number, z: number) => {
      const b = makeBody(new THREE.Vector3(x, 5, z), 0.35, 1.8);
      for (let i = 0; i < 120; i++) {
        b.vel.y -= 22 / 60;
        w.moveBody(b, 1 / 60);
      }
      return b;
    };
    const on = fall(10.5, 0.5);
    expect(on.onGround).toBe(true);
    expect(on.pos.y).toBeCloseTo(1, 3);
    const off = fall(12.3, 2.3);
    expect(off.onGround).toBe(true);
    expect(off.pos.y).toBeCloseTo(0, 3);
  });

  it('steps a body up onto a low turned slab', () => {
    const w = new PhysicsWorld(8);
    floor(w);
    w.addBox('b', { x: 2, y: 0, z: -3 }, { x: 8, y: 0.4, z: 3 }, {}, 0.5);
    const b = makeBody(new THREE.Vector3(-2, 0, 0), 0.35, 1.8);
    b.onGround = true;
    for (let i = 0; i < 90; i++) {
      b.vel.set(4, b.vel.y - 22 / 60, 0);
      w.moveBody(b, 1 / 60);
    }
    expect(b.pos.x).toBeGreaterThan(3.5);
    expect(b.pos.y).toBeCloseTo(0.4, 3);
    expect(b.onGround).toBe(true);
  });

  it('raycasts onto a turned face with its world-space normal', () => {
    const w = new PhysicsWorld(8);
    const collider = wall(w);
    const d = { x: Math.SQRT1_2, y: 0, z: Math.SQRT1_2 };
    const hit = w.raycast({ x: -5, y: 1, z: -5 }, d, 50)!;
    expect(hit).not.toBeNull();
    expect(hit.dist).toBeCloseTo(5 * Math.SQRT2 - 0.5, 4);
    expect(hit.normal.x).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(hit.normal.y).toBeCloseTo(0, 6);
    expect(hit.normal.z).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(hit.box).toBe(collider);
  });

  it('lets a ray pass a corner that only the AABB covers', () => {
    const w = new PhysicsWorld(8);
    const box = w.addBox('b', { x: -1, y: 0, z: -1 }, { x: 1, y: 4, z: 1 }, {}, Math.PI / 4);
    // the line x + z = 2.4 crosses the AABB at (1.2, 1.2) but runs beside the diamond's edge
    expect(box.max.x).toBeGreaterThan(1.2);
    expect(box.max.z).toBeGreaterThan(1.2);
    const d = { x: Math.SQRT1_2, y: 0, z: -Math.SQRT1_2 };
    expect(w.raycast({ x: -2, y: 1, z: 4.4 }, d, 50)).toBeNull();
    // x + z = 1.3 is just inside it
    expect(w.raycast({ x: -2, y: 1, z: 3.3 }, d, 50)).not.toBeNull();
  });
});
