import { describe, expect, it } from 'vitest';
import { TUNING } from '@/content/tuning';
import { generateCity } from '@/world/city/layout';
import { bearing, objective, villageControl, type Situation } from '@/world/objectives';
import { controlsGuide } from '@/shell/controls-guide';
import { STARTING_INK_MODEL } from '@/content/wild-models';
import { createWilderness } from '@/world/wilderness/generator';
import { nextDestination } from '@/world/travel';

const base: Situation = {
  scene: 'wild',
  visitedCity: false,
  drop: null,
  nextCity: { x: 300, z: 200, name: '青湾' },
};
const city = {
  name: '青湾',
  completed: false,
  gate: { x: 0, z: 0 },
  nearestGuard: null,
};

describe('objectives', () => {
  it('walks a traveller past both sides before asking them to choose', () => {
    const fresh = { altar: false, ink: false };
    const first = objective({ ...base, traveller: fresh });
    expect(first.text).toBe('沿路走到青湾村口');
    expect(first.target).toEqual(base.nextCity);
    expect(first.teach?.text).toContain('J');

    const altar = { x: 8, z: 3 };
    const minglan = { ...city, peaceful: true, altar };
    const inside = objective({ ...base, scene: 'city', traveller: fresh, city: minglan });
    expect(inside.text).toContain('祭坛');
    expect(inside.target).toEqual(altar);

    const seenAltar = { altar: true, ink: false };
    expect(objective({ ...base, scene: 'city', traveller: seenAltar, city: minglan })).toEqual({
      text: '出村，去看看地面发黑的地方',
      target: city.gate,
    });
    expect(objective({ ...base, traveller: seenAltar }).text).toBe('前往青湾，那里的地面是黑的');
    expect(objective({ ...base, nextCity: null, traveller: seenAltar }).target).toBeNull();
    const pool = objective({ ...base, scene: 'city', traveller: seenAltar, city: { ...city, altar } });
    expect(pool.text).toContain('墨池');
    expect(pool.target).toEqual(altar);

    const done = objective({ ...base, traveller: { altar: true, ink: true } });
    expect(done.text).toContain('按 J');
    expect(done.text).toContain('墨池');
    expect(done.target).toBeNull();

    // Before a village's background layout finishes, its name is omitted cleanly.
    const unnamed = { ...base.nextCity!, name: '' };
    expect(objective({ ...base, nextCity: unnamed, traveller: fresh }).text).toBe('沿路走到前面的村口');
    expect(objective({ ...base, nextCity: unnamed, traveller: seenAltar }).text).toBe('前往那座村子，那里的地面是黑的');
  });

  it('keeps faction words out of what a traveller is told', () => {
    const sights = [false, true].flatMap((altar) => [false, true].map((ink) => ({ altar, ink })));
    const altar = { x: 8, z: 3 };
    for (const traveller of sights)
      for (const s of [
        { ...base, traveller },
        { ...base, nextCity: null, traveller },
        { ...base, scene: 'city' as const, traveller, city: { ...city, altar } },
        { ...base, scene: 'city' as const, traveller, city: { ...city, peaceful: true, altar } },
        { ...base, drop: { x: 1, z: 1, ink: 5 }, traveller },
      ]) {
        const { text, teach } = objective(s);
        expect(`${text}${teach?.text ?? ''}`).not.toMatch(/明澜|玄墨|墨怪|加入|阵营|净化|打退|回应|捡回/);
      }
  });

  it('sends a new player into the first town', () => {
    const o = objective(base);
    expect(o.text).toContain('走进');
    expect(o.target).toEqual(base.nextCity);
  });

  it('points at the altar until the village is reclaimed', () => {
    const altar = { x: 8, z: 3 };
    const liberation = { altar, defeated: 3, required: 3, total: 6, unlocked: true, remaining: 0, captured: true };
    const o = objective({ ...base, scene: 'city', city: { ...city, liberation } });
    expect(o.target).toEqual(altar);
    expect(o.text).toContain('修好祭坛，让村里人回家');
    expect(o.text).toContain('长按 E 3 秒');
    expect(o.teach?.text).toContain('站上祭坛');
  });

  it('after a restored city, points at the next one', () => {
    expect(objective({ ...base, scene: 'city', city: { ...city, completed: true } }).target).toEqual(
      city.gate,
    );
    const o = objective({ ...base, visitedCity: true });
    expect(o.text).toContain('前往青湾，把祭坛修回来');
    expect(o.target).toEqual(base.nextCity);
  });

  it('turns target directions into arrows relative to the facing', () => {
    // yaw 0 faces -z
    expect(bearing({ x: 0, z: 0 }, 0, { x: 0, z: -50 })).toEqual({ arrow: '↑', metres: 50 });
    expect(bearing({ x: 0, z: 0 }, 0, { x: -50, z: 0 }).arrow).toBe('←');
    expect(bearing({ x: 0, z: 0 }, 0, { x: 50, z: 0 }).arrow).toBe('→');
    expect(bearing({ x: 0, z: 0 }, 0, { x: 0, z: 50 }).arrow).toBe('↓');
    expect(bearing({ x: 0, z: 0 }, Math.PI / 2, { x: -50, z: 0 }).arrow).toBe('↑');
  });
});

describe('peaceful village objectives', () => {
  it('points back to exploration when the altar is safe', () => {
    const safe = { ...city, peaceful: true };
    const quiet = objective({ ...base, scene: 'city', city: safe });
    expect(quiet.text).toContain('祭坛安稳');
    expect(quiet.target).toEqual(safe.gate);
  });
});

describe('combat objectives', () => {
  it('directs the player to nearby enemies or the gate if no altar is available', () => {
    const nearestGuard = { x: 5, z: 5 };
    const fight = objective({ ...base, scene: 'city', city: { ...city, nearestGuard } });
    expect(fight.text).toContain('打退');
    expect(fight.teach?.text).toContain('左键攻击');
    expect(fight.target).toEqual(nearestGuard);
    expect(objective({ ...base, scene: 'city', city }).target).toEqual(city.gate);
  });

  it('points back at dropped ink before anything else', () => {
    const o = objective({
      ...base,
      scene: 'city',
      city,
      drop: { x: 9, z: 9, ink: 12 },
    });
    expect(o.text).toContain('12 墨');
    expect(o.target).toEqual({ x: 9, z: 9, ink: 12 });
  });
});

describe('faction PvE goals', () => {
  it.each(['villager', 'ink'] as const)('switches %s from exploration to defence only when opponents arrive', faction => {
    const friendly = { ...city, peaceful: faction === 'villager', completed: false };
    const situation = { ...base, faction, scene: 'city' as const, city: friendly };
    expect(objective(situation).text).toContain(faction === 'ink' ? '仍有回应' : '安稳');
    const target = { x: 3, z: 6 };
    const o = objective({ ...situation, city: { ...friendly, threat: { count: 2, nearest: target } } });
    expect(o.text).toContain(faction === 'ink' ? '别让这里断开' : '守住祭坛');
    expect(o.text).toContain(faction === 'ink' ? '2 人' : '2 只');
    // Neither side borrows the other's words.
    expect(o.text).not.toMatch(faction === 'ink' ? /守住|墨怪|敌人/ : /断开|回应|敌人/);
    expect(o.target).toEqual(target);
    const quiet = objective(situation);
    expect(quiet.text).toContain(faction === 'ink' ? '墨池仍有回应' : '祭坛安稳');
    expect(quiet.text).toContain(faction === 'ink' ? '出村，去找失去回应的地方' : '出村去找被墨漫过的村子');
    expect(quiet.target).toEqual(city.gate);
  });
  it('guides ink players to the opposing altar', () => {
    const altar = { x: 20, z: 20 };
    for (const ownership of [{ peaceful: true, completed: false }, { peaceful: false, completed: true }]) {
      const o = objective({ ...base, faction: 'ink', scene: 'city', city: { ...city, ...ownership, altar } });
      expect(o.target).toEqual(altar);
      expect(o.text).toContain('守在那里的人');
      expect(o.teach?.text).toContain('落地');
      expect(JSON.stringify(o)).not.toMatch(/修复|修好|清剿|据点|领地|占领/);
    }
  });
  it('gives ink players local well defence and restores exploration after the last threat leaves', () => {
    const s = { ...base, faction: 'ink' as const,
      nearbyWell: { x: 0, z: 0, threat: { count: 1, nearest: { x: 4, z: 4 } } } };
    expect(objective(s).text).toContain('有人靠近墨泉');
    const quiet = objective({ ...s, nearbyWell: { ...s.nearbyWell, threat: { count: 0, nearest: null } } });
    expect(quiet.text).toContain('墨泉仍有回应');
    expect(quiet.target).toEqual(base.nextCity);
    expect(objective({ ...s, nearbyWell: undefined }).text).toContain('那里失去了回应');
  });
});

describe('village control and next steps', () => {
  const altar = { x: 12, z: 13 };
  const inside = { ...base, scene: 'city' as const, nextCity: null };

  it('reports actual ownership independently of the player and surviving garrison', () => {
    expect(villageControl({ ...city, peaceful: true })).toEqual({ owner: 'villager', label: '明澜村落' });
    expect(villageControl({ ...city, completed: true })).toEqual({ owner: 'villager', label: '明澜村落 · 祭坛修过' });
    expect(villageControl(city)).toEqual({ owner: 'ink', label: '玄墨聚落' });
  });

  it('directs a first visit to patrol a peaceful village', () => {
    const nextCity = { ...base.nextCity!, peaceful: true };
    const goal = objective({ ...base, nextCity });
    expect(goal.text).toContain('看看祭坛');
    expect(goal.target).toBe(nextCity);
  });

  it('provides an exit during reinforcement cooldown, then targets the nearest guard', () => {
    const liberation = { altar, defeated: 0, required: 3, total: 5, unlocked: false, remaining: 3, captured: false };
    const waiting = objective({ ...inside, city: { ...city, liberation } });
    expect(waiting.target).toEqual(city.gate);
    expect(waiting.text).toContain('稍后再来');
    const nearestGuard = { x: 7, z: 2 };
    const fight = objective({ ...inside, city: { ...city, liberation, nearestGuard } });
    expect(fight.target).toBe(nearestGuard);
    expect(fight.text).toContain('0/3');
  });

  it('points at a visible defender without treating an empty perimeter as occupation', () => {
    const attack = { ...inside, faction: 'ink' as const };
    const defended = { ...city, completed: true, altar, atCentre: true };
    const nearest = { x: 5, z: 8 };
    const fight = objective({ ...attack, city: { ...defended, threat: { count: 1, nearest } } });
    expect(fight.text).toContain('让这里重新相连');
    expect(fight.target).toBe(nearest);
    const patrol = objective({ ...attack, city: { ...defended, threat: { count: 0, nearest: null } } });
    expect(patrol.text).toContain('这里还没有回应');
    expect(patrol.target).toBe(city.gate);
    const captured = objective({ ...attack, city: { ...defended, completed: false } });
    expect(captured.text).toContain('墨池仍有回应');
  });

  it.each(['ink', 'villager'] as const)('does not direct %s to an absent altar', faction => {
    const goal = objective({ ...inside, faction, city: { ...city, altar: null } });
    expect(goal.text).toContain('出村');
    expect(goal.target).toEqual(city.gate);
  });
});

describe('faction controls', () => {
  it('shows only goals for the current role and keeps travellers out of combat', () => {
    const traveller = controlsGuide(null, undefined, false, true);
    expect(traveller).toContain('选择身份');
    expect(traveller).not.toMatch(/战斗|修复祭坛|切换装备/);
    const villager = controlsGuide(null, undefined, false);
    expect(villager).toContain('守好村子');
    expect(villager).toContain('修复祭坛');
    const ink = controlsGuide(STARTING_INK_MODEL, undefined, true);
    expect(ink).toContain('留住墨池和墨泉的回应');
    expect(ink).not.toContain('修复祭坛');
  });
});

describe('travel', () => {
  it('rings through restored cities and needs at least two', () => {
    expect(nextDestination(['a'], 'a')).toBeNull();
    expect(nextDestination(['a', 'b'], 'x')).toBeNull();
    expect(nextDestination(['c', 'a', 'b'], 'a')).toBe('b');
    expect(nextDestination(['c', 'a', 'b'], 'c')).toBe('a');
  });
});

describe('the first city', () => {
  it('is small, so it can be finished in one sitting', () => {
    const w = createWilderness(20261102);
    const e = w.entranceInCell(0, 0)!;
    expect(e.chunks).toBe(TUNING.city.firstCityChunks);
    const first = generateCity(e.cityId, e.seed, e.chunks);
    expect(first.chunks).toBe(TUNING.city.firstCityChunks);
    expect(first.size).toBe(TUNING.city.firstCityChunks * TUNING.world.chunkSize);
    expect(first.surfaces.every((s) => s.chunk < first.chunks * first.chunks)).toBe(true);
    const other = w.entrancesNear(3000, -2000, 1)[0]!;
    expect([1, 2, 3, 4, 5]).toContain(other.chunks);
  });
});

describe('strongholds', () => {
  it.each([1, 2, 3, 5])('places as many infected villagers on streets as the place has people (size %i)', (side) => {
    const c = generateCity('x', 42, side);
    const tiers = TUNING.city.settlements;
    const [few, many] = tiers.population[side <= 2 ? 'small' : side === 3 ? 'medium' : 'town'];
    expect(c.monsters.length).toBeGreaterThanOrEqual(Math.min(few, c.buildings.length));
    // every block but the entry one keeps its own stronghold (3 to 6), whatever the cap
    expect(c.monsters.length).toBeLessThanOrEqual(Math.max(many, (side * side - 1) * 6));
    const spawnChunk =
      Math.floor(c.spawn.z / (c.size / side)) * side + Math.floor(c.spawn.x / (c.size / side));
    for (const m of c.monsters) {
      expect(c.roads[Math.floor(m.z / c.cell) * c.n + Math.floor(m.x / c.cell)]).not.toBe(0);
      if (side > 1) expect(m.chunk).not.toBe(spawnChunk);
      else expect(Math.hypot(m.x - c.spawn.x, m.z - c.spawn.z)).toBeGreaterThan(12);
    }
  });
});
