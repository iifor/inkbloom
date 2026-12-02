import { Vector3 } from 'three';
import type { Box, PhysicsWorld, Vec3Like } from '@/engine/physics/world';
import { pathBlockedByPerson, PERSON_SPACING } from '@/engine/physics/character-contact';
import type { NpcFighter } from '@/systems/combat/npc-combat';
import { localDetourSteps } from '@/world/nav/local-detour';
import type { Waypoint } from '@/world/nav/path';
import type { PathJob } from '@/world/nav/path-queue';

// Try the straight route first, then progressively wider turns on either side.
const turns = [0, 25, -25, 50, -50, 75, -75, 95, -95].map((d) => (d * Math.PI) / 180);
const sole = 0.16;
const min = new Vector3(),
  max = new Vector3(),
  next = new Vector3();
const boxes: Box[] = [];

export function footHeight(physics: PhysicsWorld, x: number, ground: number, z: number): number {
  min.set(x - sole, ground - 0.05, z - sole);
  max.set(x + sole, Infinity, z + sole);
  let y = ground;
  for (const b of physics.query(min, max, boxes)) if (b.data.tag === 'walk-surface') y = Math.max(y, b.max.y);
  return y;
}

function hasRoom(physics: PhysicsWorld, x: number, y: number, z: number, radius = 0.28): boolean {
  min.set(x - radius, y + 0.06, z - radius);
  max.set(x + radius, y + 1.6, z + radius);
  return physics.query(min, max, boxes).every((b) => b.data.tag === 'walk-surface' && b.max.y <= y + 0.55);
}

type Ground = (x: number, z: number) => number;

export function npcDetourSteps(person: NpcFighter, goal: Waypoint, ground: Ground): Generator<void, Waypoint[]> {
  return localDetourSteps({ x: person.position.x, z: person.position.z }, { x: goal.x, z: goal.z }, (x, z) => {
    const y = footHeight(person.physics, x, ground(x, z), z);
    return hasRoom(person.physics, x, y, z, 0.42) ? y : null;
  }, 0.55);
}

export function npcSpawnPosition(physics: PhysicsWorld, pose: Waypoint, ground: Ground): Vector3 {
  const at = new Vector3(pose.x, footHeight(physics, pose.x, ground(pose.x, pose.z), pose.z), pose.z);
  if (hasRoom(physics, at.x, at.y, at.z)) return at;
  for (let ring = 1; ring <= 20; ring++) {
    for (let i = 0; i < ring * 8; i++) {
      const angle = i * Math.PI / (4 * ring);
      const x = pose.x + 0.5 * ring * Math.cos(angle), z = pose.z + 0.5 * ring * Math.sin(angle);
      const y = footHeight(physics, x, ground(x, z), z);
      if (hasRoom(physics, x, y, z, 0.38)) return at.set(x, y, z);
    }
  }
  return at;
}

const routes = new WeakMap<NpcFighter, { goal: Waypoint; path: Waypoint[]; retry: number; job?: PathJob; origin?: Vector3 }>();
const neighbours: Vec3Like[] = [];

/** Follow the scheduled route at walking speed, steering the visible body around occupied space. */
export function walkNpc(
  fighter: NpcFighter,
  goal: { x: number; z: number },
  ground: (x: number, z: number) => number,
  visitors: readonly Vec3Like[],
  dt: number,
  speed = 2.8,
): number | undefined {
  const at = fighter.position,
    physics = fighter.physics;
  fighter.battles.updatePaths();
  let route = routes.get(fighter);
  if (route && (Math.hypot(route.goal.x - goal.x, route.goal.z - goal.z) > 2 ||
      route.job?.cancelled || (route.job && route.origin!.distanceToSquared(at) > 1.5 ** 2))) {
    if (route.job) fighter.battles.paths.cancel(route.job);
    routes.delete(fighter);
    route = undefined;
  }
  if (route) {
    if (route.job?.done) {
      route.path = route.job.result ?? [];
      route.job = undefined;
      route.retry = 1.2;
    }
    route.retry -= dt;
    while (route.path.length && Math.hypot(route.path[0]!.x - at.x, route.path[0]!.z - at.z) < 0.07)
      route.path.shift();
    if (!route.job && !route.path.length && route.retry <= 0) {
      routes.delete(fighter);
      route = undefined;
    }
  }
  const target = route?.path[0] ?? goal;
  const dx = target.x - at.x,
    dz = target.z - at.z;
  const length = Math.hypot(dx, dz);
  if (length < 1e-5 || dt <= 0) return;
  const step = Math.min(length, speed * dt);
  const heading = Math.atan2(dx, dz);
  const probe = Math.min(length, Math.max(step, 0.45));
  const px = at.x + dx * probe / length, pz = at.z + dz * probe / length;
  const py = footHeight(physics, px, ground(px, pz), pz);
  if (Math.abs(py - at.y) > 0.55 || !hasRoom(physics, px, py, pz)) {
    if (!route || (!route.job && route.retry <= 0))
      routes.set(fighter, { goal: { x: goal.x, z: goal.z }, path: [], retry: 1.2, origin: at.clone(),
        job: fighter.battles.paths.add(fighter, npcDetourSteps(fighter, goal, ground)) });
    return;
  }
  // Every candidate segment fits inside this circle. Gather once, rather than
  // scanning the whole population again for each of the nine steering attempts.
  neighbours.length = 0;
  const reach = step + PERSON_SPACING;
  for (const person of fighter.battles.people) {
    if (person === fighter || person.physics !== physics || !person.alive) continue;
    const x = person.position.x - at.x, z = person.position.z - at.z;
    if (x * x + z * z <= reach * reach) neighbours.push(person.position);
  }
  for (const turn of turns) {
    const yaw = heading + turn;
    next.set(at.x + Math.sin(yaw) * step, at.y, at.z + Math.cos(yaw) * step);
    next.y = footHeight(physics, next.x, ground(next.x, next.z), next.z);
    if (Math.abs(next.y - at.y) > 0.55) continue;
    if (visitors.some((v) => pathBlockedByPerson(at, next, v))) continue;
    let blocked = false;
    for (const position of neighbours) {
      if (pathBlockedByPerson(at, next, position)) {
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    if (!hasRoom(physics, next.x, next.y, next.z)) continue;
    // Check beyond the first sidestep: a narrow gap between a person and a wall can
    // admit the first few centimetres without having enough space for a body to pass.
    if (turn !== 0) {
      const x = next.x + Math.sin(yaw) * PERSON_SPACING;
      const z = next.z + Math.cos(yaw) * PERSON_SPACING;
      const y = footHeight(physics, x, ground(x, z), z);
      if (
        !hasRoom(physics, x, y, z) ||
        !hasRoom(physics, (next.x + x) / 2, (next.y + y) / 2, (next.z + z) / 2)
      )
        continue;
    }
    at.copy(next);
    return yaw;
  }
}
