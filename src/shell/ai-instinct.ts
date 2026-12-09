/** Short defensive reactions. Strategy and unprovoked combat remain model decisions. */
export interface InstinctTarget {
  id: number;
  hostile?: boolean;
  position: readonly number[];
  aimPosition?: readonly number[];
}
export interface InstinctSnapshot {
  scene: string;
  form: string;
  alive: boolean;
  observing: boolean;
  grounded: boolean;
  flying: boolean;
  water: string;
  hp: number;
  maxHp: number;
  position: readonly number[];
  eye: readonly number[];
  yaw: number;
  pitch: number;
  objects: readonly InstinctTarget[];
  attack?: { range: number; interval: number; hold: number };
}
export interface InstinctAction {
  mode: 'face' | 'retaliate' | 'escape';
  label: string;
  right: number;
  up: number;
  forward: boolean;
  use: boolean;
}
const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - b[i]!));
const degrees = (r: number) => (Math.atan2(Math.sin(r), Math.cos(r)) * 180) / Math.PI;
const clamp = (n: number, limit: number) => Math.max(-limit, Math.min(limit, n));

export class AiInstinct {
  private threat?: {
    from: number[];
    first: number;
    hit: number;
    scene: string;
    form: string;
    origin: number[];
    target?: number;
    escape: boolean;
  };
  private cooldownUntil = 0;
  private nextAttack = 0;
  private releaseAt = 0;
  get pending(): boolean {
    return !!this.threat;
  }

  hurt(
    s: InstinctSnapshot,
    hit: {
      amount: number;
      absorbed: number;
      from: { x: number; y: number; z: number } | null;
      fall?: boolean;
    },
    now: number,
  ): boolean {
    if (
      hit.fall ||
      !hit.from ||
      hit.amount + hit.absorbed <= 0 ||
      !this.allowed(s) ||
      now < this.cooldownUntil
    )
      return false;
    const from = [hit.from.x, hit.from.y, hit.from.z];
    if (!from.every(Number.isFinite) || distance(from, s.position) > 40) return false;
    if (!this.threat) {
      this.threat = {
        from,
        first: now,
        hit: now,
        scene: s.scene,
        form: s.form,
        origin: [...s.position],
        escape: false,
      };
    } else {
      this.threat.from = from;
      this.threat.hit = now;
      // A new blow can have a different source. Reconfirm from visible bodies.
      this.threat.target = undefined;
    }
    return true;
  }

  private allowed(s: InstinctSnapshot): boolean {
    return s.alive && !s.observing && s.grounded && !s.flying && s.water !== 'swimming';
  }
  clear(): void {
    this.threat = undefined;
    this.releaseAt = 0;
  }

  step(s: InstinctSnapshot, now: number, dt: number): InstinctAction | undefined {
    const t = this.threat;
    if (!t) return;
    if (!this.allowed(s) || t.scene !== s.scene || t.form !== s.form) {
      this.clear();
      return;
    }
    // Even continuous blows cannot keep the model locked out indefinitely.
    if (now - t.first >= 6000 || now - t.hit >= 3500 || distance(s.position, t.origin) > 12) {
      this.clear();
      this.cooldownUntil = now + 1000;
      return;
    }
    if (now - t.first < 150) return;
    t.escape ||= s.hp <= s.maxHp * 0.3;
    const visible = s.objects.filter((o) => o.hostile);
    let target = t.target === undefined ? undefined : visible.find((o) => o.id === t.target);
    // Never substitute a different nearby enemy when the attacker dies or leaves sight.
    if (t.target !== undefined && !target && !t.escape) {
      this.clear();
      return;
    }
    if (!target) {
      const matches = visible
        .map((o) => ({ o, d: distance(o.position, t.from) }))
        .filter((o) => o.d <= 2)
        .sort((a, b) => a.d - b.d);
      if (matches[0] && (!matches[1] || matches[1].d - matches[0].d > 0.6)) {
        target = matches[0].o;
        t.target = target.id;
      }
    }
    if (target && distance(s.position, target.position) > Math.max(8, s.attack?.range ?? 0)) {
      this.clear();
      return;
    }
    // An unconfirmed direction only permits looking/escaping, never blind attacks.
    if (!target && !t.escape && now - t.first > 1800) {
      this.clear();
      return;
    }
    const point = target?.aimPosition ?? target?.position ?? t.from;
    const dx = point[0]! - s.eye[0]!,
      dz = point[2]! - s.eye[2]!;
    const bearing = degrees(s.yaw - Math.atan2(-dx, -dz) + (t.escape ? Math.PI : 0));
    const pitch = t.escape
      ? (-s.pitch * 180) / Math.PI
      : ((Math.atan2(point[1]! - s.eye[1]!, Math.hypot(dx, dz)) - s.pitch) * 180) / Math.PI;
    const turnLimit = Math.min(0.15, dt) * 160;
    const aligned = Math.abs(bearing) <= 10 && Math.abs(pitch) <= 10;
    const reach = s.attack && target && distance(s.eye, point) <= s.attack.range;
    if (t.escape || !target || !aligned || !reach) this.releaseAt = 0;
    if (!t.escape && target && aligned && reach && now >= this.nextAttack) {
      this.releaseAt = now + s.attack!.hold;
      this.nextAttack = now + Math.max(500, s.attack!.interval * 1000);
    }
    return {
      mode: t.escape ? 'escape' : target ? 'retaliate' : 'face',
      label: t.escape ? '本能 · 生命偏低，脱离危险' : target ? '本能 · 受击反击' : '本能 · 转向受击方向',
      right: clamp(bearing, turnLimit),
      up: clamp(pitch, turnLimit),
      forward:
        Math.abs(bearing) <= 15 &&
        (t.escape || (!!target && !!s.attack && !reach && distance(s.position, t.origin) < 4)),
      use: !t.escape && !!target && aligned && !!reach && now < this.releaseAt,
    };
  }
}
