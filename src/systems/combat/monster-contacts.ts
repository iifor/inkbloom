import type { Body } from '@/engine/physics/world';

interface Contact {
  readonly id: number;
  readonly body: Body;
}

const CELL = 8;

/** Shared by groups in one physics world. Positions are refreshed after each move,
 * so later groups see this frame's positions, including lunges and knockback. */
export class MonsterContacts<T extends Contact> {
  private readonly cells = new Map<string, Set<T>>();
  private readonly membership = new Map<T, string>();
  private largestRadius = 0;

  add(m: T): void {
    this.largestRadius = Math.max(this.largestRadius, m.body.halfW);
    this.update(m);
  }

  update(m: T): void {
    const p = m.body.pos;
    const key = `${Math.floor(p.x / CELL)},${Math.floor(p.z / CELL)}`;
    if (this.membership.get(m) === key) return;
    this.delete(m);
    let cell = this.cells.get(key);
    if (!cell) this.cells.set(key, (cell = new Set()));
    cell.add(m);
    this.membership.set(m, key);
  }

  delete(m: T): void {
    const key = this.membership.get(m);
    if (key === undefined) return;
    const cell = this.cells.get(key)!;
    cell.delete(m);
    if (!cell.size) this.cells.delete(key);
    this.membership.delete(m);
  }

  nearby(m: T, travel: number, out: T[]): void {
    out.length = 0;
    const b = m.body;
    const radius = b.halfW + this.largestRadius + travel;
    const x0 = Math.floor((b.pos.x - radius) / CELL);
    const x1 = Math.floor((b.pos.x + radius) / CELL);
    const z0 = Math.floor((b.pos.z - radius) / CELL);
    const z1 = Math.floor((b.pos.z + radius) / CELL);
    for (let z = z0; z <= z1; z++)
      for (let x = x0; x <= x1; x++) {
        const cell = this.cells.get(`${x},${z}`);
        if (!cell) continue;
        for (const other of cell) {
          if (other === m) continue;
          const p = other.body.pos;
          const reach = b.halfW + other.body.halfW + travel;
          if ((b.pos.x - p.x) ** 2 + (b.pos.z - p.z) ** 2 < reach ** 2) out.push(other);
        }
      }
    // Match the former shared Set's spawn order so contact projections stay stable.
    out.sort((a, b) => a.id - b.id);
  }
}
