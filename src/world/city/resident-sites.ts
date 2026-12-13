import { cityNav } from '../nav/grids';
import { outlineDistance } from './outline';
import type { Waypoint } from '../nav/path';
import { type Wilderness, WATER_LEVEL } from '../wilderness/generator';
import type { WildChunk } from '../wilderness/chunk';
import type { Farmstead } from '../wilderness/farmsteads';
import { propFootprint } from '../wilderness/ground-props';
import { pathsOf, type Trail } from '../wilderness/paths';
import { countrysideSites } from '../wilderness/countryside';
import { habitatAnimals } from '../wilderness/ambient-life';
import { fieldOffset, fieldPhase, villageFields } from './fields';
import { doorFront } from './features';
import { groundAt, ROAD_MAIN, type CityLayout } from './layout';
import type { ActivitySite, Neighbourhood } from './resident-routine';
import { travelAltar } from './travel-altar';
import { studioBench } from './studio-bench';

function walkingGrid(
  ox: number,
  oz: number,
  size: number,
  cell: number,
  land: (x: number, z: number) => boolean,
) {
  const n = Math.ceil(size / cell);
  const cells = new Uint8Array(n * n); // 0 untested, 1 clear, 2 obstructed
  const grid = {
    ox,
    oz,
    cell,
    staticSide: n,
    walkable(ix: number, iz: number) {
      if (ix < 0 || iz < 0 || ix >= n || iz >= n) return false;
      const index = iz * n + ix;
      if (!cells[index]) cells[index] = land(ox + (ix + 0.5) * cell, oz + (iz + 0.5) * cell) ? 1 : 2;
      return cells[index] === 1;
    },
  };
  function block(x: number, z: number, hw: number, hd: number, angle = 0) {
    const c = Math.cos(angle),
      s = Math.sin(angle),
      r = Math.hypot(hw, hd) + 1;
    for (
      let iz = Math.max(0, Math.floor((z - r - oz) / cell));
      iz <= Math.min(n - 1, Math.floor((z + r - oz) / cell));
      iz++
    )
      for (
        let ix = Math.max(0, Math.floor((x - r - ox) / cell));
        ix <= Math.min(n - 1, Math.floor((x + r - ox) / cell));
        ix++
      ) {
        const dx = ox + (ix + 0.5) * cell - x,
          dz = oz + (iz + 0.5) * cell - z;
        if (Math.abs(dx * c - dz * s) <= hw + 0.45 && Math.abs(dx * s + dz * c) <= hd + 0.45)
          cells[iz * n + ix] = 2;
      }
  }
  return { grid, block };
}

function fishingBanks(ox: number, oz: number, n: number, cell: number, wet: (i: number) => boolean,
  ground: Neighbourhood['ground'], grid: Neighbourhood['grid'], row = 1, end = n - 1): ActivitySite[] {
  const banks: ActivitySite[] = [];
  for (let iz = row; iz < end; iz++) for (let ix = 1; ix < n - 1; ix++) {
    const i = iz*n + ix;
    if ((ix + iz) % 4 || !wet(i)) continue;
    for (const [dx, dz] of [[1,0], [-1,0], [0,1], [0,-1]] as const) {
      if (wet(i + dx + dz*n)) continue;
      const wx = ox + (ix + 0.5)*cell, wz = oz + (iz + 0.5)*cell;
      for (let d = 0.5; d <= cell*1.5; d += 0.5) {
        const x = wx + dx*d, z = wz + dz*d, y = ground(x, z);
        if (y < WATER_LEVEL + 0.25 || y > WATER_LEVEL + 1.8 ||
          ground(x - dx*2.8, z - dz*2.8) >= WATER_LEVEL ||
          !grid.walkable(Math.floor((x-ox)/grid.cell), Math.floor((z-oz)/grid.cell))) continue;
        banks.push({ x, z, facing: Math.atan2(-dx, -dz), task: 'fish' });
        break;
      }
    }
  }
  return banks;
}

const trailLines = new WeakMap<Trail, Waypoint[]>();
export function villageActivities(l: CityLayout, wilderness?: Wilderness): Neighbourhood {
  const steps = villageActivitySteps(l, wilderness);
  let result = steps.next();
  while (!result.done) result = steps.next();
  return result.value;
}

/** Build the resident grid under the same budget as its first route. Only publish
 * the grid after all obstacles are in place, so cached exits stay valid. */
export function* villageActivitySteps(l: CityLayout, wilderness?: Wilderness): Generator<void, Neighbourhood> {
  const base = cityNav(l);
  const ground = (x: number, z: number) => groundAt(l, x, z);
  const { grid, block } = walkingGrid(l.ox, l.oz, l.size, 2, (x, z) => {
    const ix = Math.floor((x - l.ox) / l.cell),
      iz = Math.floor((z - l.oz) / l.cell);
    return (base.walkable(ix, iz) || !!l.buildingOf[iz * l.n + ix]) && ground(x, z) > WATER_LEVEL + 0.2;
  });
  const gardens: ActivitySite[] = [];
  let placed = 0;
  for (const b of l.buildings) {
    if (++placed % 32 === 0) yield;
    block(b.x, b.z, b.hw, b.hd, b.angle);
    if (!b.garden) continue;
    // Leave the opening in the front fence clear.
    const edge = doorFront(b, b.garden / 2);
    const wide = b.hw + 0.4;
    for (const sign of [-1, 1]) {
      const dx = sign * Math.cos(b.angle),
        dz = -sign * Math.sin(b.angle);
      block(edge.x + dx * wide, edge.z + dz * wide, 0.18, b.garden / 2, b.angle);
      const front = doorFront(b, b.garden),
        offset = (wide + 1.3) / 2;
      block(front.x + dx * offset, front.z + dz * offset, (wide - 1.3) / 2, 0.18, b.angle);
    }
  }
  const timber: ActivitySite[] = [];
  for (const t of l.trees) {
    if (++placed % 128 === 0) yield;
    block(t.x, t.z, 0.65, 0.65);
    timber.push({ x: t.x + 1.6, z: t.z, facing: -Math.PI / 2, task: 'chop' });
  }
  yield;
  block(l.square.x, l.square.z, 1.5, 1.5);
  const square = { x: l.square.x + 3.5, z: l.square.z };
  const homes = l.buildings.map((b) => doorFront(b, b.garden + 2));
  const gates = l.gates.map((g) => ({ x: l.ox + (g.ix + 0.5) * l.cell, z: l.oz + (g.iz + 0.5) * l.cell }));
  const streets = l.streets.flatMap((s) => s.points.filter((_, i) => i % 8 === 0));
  const roads = l.streets.map(street => street.points);
  const studios: ActivitySite[] = [];
  for (const s of l.studios) {
    const b = l.buildings[s.building]!;
    const bench = studioBench(l, b);
    if (bench) {
      block(bench.x, bench.z, bench.halfWidth, bench.halfDepth, b.angle);
      const c = Math.cos(b.angle),
        sn = Math.sin(b.angle);
      const positions = [
        [0, 1.28],
        [-0.6, 1.28],
        [0.6, 1.28],
        [0, 1.48],
        [-1.48, 0],
        [1.48, 0],
      ] as const;
      const work = positions
        .map(([u, v]) => ({
          x: bench.x + c * u + sn * v,
          z: bench.z - sn * u + c * v,
        }))
        .find((p) =>
          grid.walkable(Math.floor((p.x - grid.ox) / grid.cell), Math.floor((p.z - grid.oz) / grid.cell)),
        );
      if (work) {
        studios.push({ ...work, facing: Math.atan2(bench.x - work.x, bench.z - work.z) });
        continue;
      }
    }
    studios.push({ ...doorFront(b, 2 + b.garden), facing: b.angle + Math.PI });
  }
  const altar = travelAltar(l);
  if (altar) {
    block(altar.x, altar.z, 2, 2);
    studios.push({ x: altar.x + 3.5, z: altar.z, facing: -Math.PI / 2 });
  }
  const banks: ActivitySite[] = [];
  for (let row = 1; row < l.n - 1; row += 8) {
    yield;
    banks.push(...fishingBanks(l.ox, l.oz, l.n, l.cell, i => !!l.water[i], ground, grid, row, Math.min(row + 8, l.n - 1)));
  }
  const fieldwork: ActivitySite[] = [];
  for (const p of [...timber, ...banks]) {
    if (++placed % 64 === 0) yield;
    if (outlineDistance(l, p.x, p.z) > 0) fieldwork.push(p);
  }
  yield;
  for (const f of villageFields(l)) {
    block(f.x,f.z,f.rows*0.6-0.4,f.length/2+0.5);
    for (const side of [-1,1]) for(const along of [-0.32,0,0.32]) {
      const edge = fieldOffset(f.rows * 0.6 * side, along * f.length, fieldPhase(f.seed), f.length);
      const x = f.x + edge.x + side * 0.72, z = f.z + edge.z;
      if (grid.walkable(Math.floor((x-l.ox)/grid.cell),Math.floor((z-l.oz)/grid.cell)))
        gardens.push({x,z,facing:-side*Math.PI/2,task:'farm'});
    }
  }
  fieldwork.push(...gardens);
  return {
    grid,
    ground,
    streets,
    fieldwork,
    roadsNear: p => {
      if (!wilderness || outlineDistance(l, p.x, p.z) < -8) return roads;
      const trails = pathsOf(wilderness).trailsNear(p.x - 8, p.z - 8, p.x + 8, p.z + 8);
      return [...roads, ...trails.map(trail => {
        let line = trailLines.get(trail);
        if (!line) {
          line = [];
          for (let i = 0; i < trail.pts.length; i += 2) line.push({ x: trail.pts[i]!, z: trail.pts[i + 1]! });
          trailLines.set(trail, line);
        }
        return line;
      })];
    },
    sites: {
      guard: [
        ...gates,
        ...l.streets
          .filter((s) => s.cls === ROAD_MAIN)
          .map((s) => s.points[Math.floor(s.points.length / 2)]!),
      ],
      woodcutter: timber,
      mage: studios,
      villager: [...gardens, ...banks, square, ...homes],
    },
  };
}

export function farmActivities(
  w: Wilderness,
  chunk: WildChunk,
  farm: Farmstead,
  props = countrysideSites(w, chunk),
  animals = habitatAnimals(w, chunk),
): Neighbourhood {
  const size = chunk.n * chunk.cell;
  const ground = (x: number, z: number) => w.heightAt(x, z);
  const { grid, block } = walkingGrid(
    chunk.x0,
    chunk.z0,
    size,
    1,
    (x, z) => ground(x, z) > WATER_LEVEL + 0.4 && !w.townAt(x, z, 2),
  );
  for (const b of farm.buildings) block(b.x, b.z, b.hw + 0.2, b.hd + 0.2);
  for (const s of [-1, 1]) {
    block(farm.x + s * farm.hw, farm.z, 0.2, farm.hd);
    block(farm.x + (s * (farm.hw + 1.55)) / 2, farm.z + farm.front * farm.hd, (farm.hw - 1.55) / 2, 0.2);
  }
  block(farm.x, farm.z - farm.front * farm.hd, farm.hw, 0.2);
  for (const r of chunk.ruins) block(r.x, r.z, 8, 8);
  for (const t of chunk.trees) block(t.x, t.z, 0.55, 0.55);
  for (const prop of chunk.groundProps) {
    const foot = propFootprint(prop);
    if (foot) block(prop.x, prop.z, foot.hw, foot.hd, prop.yaw);
  }
  for (const s of chunk.springs) block(s.x, s.z, s.r, s.r);
  for (const l of chunk.lookouts) block(l.x, l.z, 3, 3);
  const work: ActivitySite[] = [];
  for (const { feeder } of animals) {
    if (!feeder) continue;
    block(feeder.x, feeder.z, 0.35, 0.94);
    // Fill from the end, leaving the long side free for the animal's head.
    work.push({ x: feeder.x, z: feeder.z - farm.front * 1.95, facing: farm.front > 0 ? 0 : Math.PI });
  }
  const crops = props.filter((p) => /_[1-4]$/.test(p.model));
  if (crops.length) {
    const xs = crops.map((p) => p.x),
      zs = crops.map((p) => p.z);
    const left = Math.min(...xs),
      right = Math.max(...xs);
    const back = Math.min(...zs),
      front = Math.max(...zs);
    const x = (left + right) / 2,
      z = (front + back) / 2;
    block(x, z, (right - left) / 2 + 0.4, (front - back) / 2 + 0.45);
    work.push({ x: left - 1.05, z, facing: Math.PI / 2, task: 'farm' },
      { x: right + 1.05, z, facing: -Math.PI / 2, task: 'farm' });
  }
  for (const p of props) {
    if (p.model !== 'market' && p.model !== 'windmill') continue;
    if (!p.counter) block(p.x, p.z, p.width / 2, p.width / 2, p.yaw);
    if (p.counter) {
      const { x, z, front } = p.counter;
      block(x, z, 1.1, 0.41);
      for (const side of [-1.5, 1.5])
        for (const end of [-1.25, 1.25]) block(p.x + side, p.z + end, 0.065, 0.065);
      work.push({
        x,
        z: z - front * 1.4,
        facing: front > 0 ? 0 : Math.PI,
      });
    }
  }
  const gate = { x: farm.x, z: farm.z + farm.front * (farm.hd + 2) };
  const streets: Waypoint[] = [gate];
  for (const { counter } of props) {
    if (counter) streets.push({ x: counter.x, z: counter.z + counter.front * 1.4 });
  }
  for (const trail of pathsOf(w).trailsNear(chunk.x0, chunk.z0, chunk.x0 + size, chunk.z0 + size))
    for (let i = 0; i < trail.pts.length; i += 8) {
      const x = trail.pts[i]!,
        z = trail.pts[i + 1]!;
      if (x >= chunk.x0 && x < chunk.x0 + size && z >= chunk.z0 && z < chunk.z0 + size)
        streets.push({ x, z });
    }
  return {
    grid,
    ground,
    streets,
    sites: {
      guard: streets,
      woodcutter: chunk.trees.map((t) => ({ x: t.x + 1.6, z: t.z, facing: -Math.PI / 2, task: 'chop' })),
      mage: chunk.sources.map((s) => ({ x: s.x + 1.8, z: s.z, facing: -Math.PI / 2 })),
      villager: [...(chunk.hasWater ? fishingBanks(chunk.x0,chunk.z0,chunk.n,chunk.cell,
        i => chunk.heights[i]! < WATER_LEVEL,ground,grid) : []), ...work].filter((p) =>
        grid.walkable(Math.floor((p.x - grid.ox) / grid.cell), Math.floor((p.z - grid.oz) / grid.cell)),
      ),
    },
  };
}
