import { isAlternate, isHeavy, ROLE_ATTACKS, type ModelKey, type MoveVariant } from './role-combat';

export function roleArea(model: ModelKey, variant?: MoveVariant) {
  const heavy = isHeavy(variant);
  switch (model) {
    case 'inkbloom/Yanzhou':
      return { kind: 'sweep', radius: ROLE_ATTACKS[model].range,
        factors: heavy ? [0.8, 0.8, 0.8, 0.8] : variant === 'follow' ? [0.65] : [0.7, 0.7] } as const;
    case 'inkbloom/Zhutang':
      if (variant === 'follow') return { kind: 'field', radius: 1.7, factors: [0.55, 0.55] } as const;
      if (variant === 'heavy') return { kind: 'field', radius: 3.2, factors: [0.75, 0.75, 0.75, 0.75] } as const;
      return undefined;
    case 'archer': return variant === 'heavy' ?
      { kind: 'field', radius: 1.6, factors: [0.55, 0.55] } as const : undefined;
    case 'feiling':
    case 'mage': return { kind: 'chain', radius: 4, factors: heavy ? [0.65, 0.5, 0.35, 0.25] : [0.55, 0.35] } as const;
    case 'rpg/Wizard': return isAlternate(variant) ? undefined :
      { kind: 'field', radius: heavy ? 4 : 2.6, factors: [0.7, 0.7, 0.7, 0.7] } as const;
    case 'rpg/Warrior': return { kind: 'sweep', radius: ROLE_ATTACKS[model].range,
      factors: heavy ? [0.85, 0.85, 0.85, 0.85] : [0.75, 0.75] } as const;
    default: return undefined;
  }
}

type Area = NonNullable<ReturnType<typeof roleArea>>;

/** Resolve before applying damage. A defeated target may leave the scene immediately.
 * Distances are supplied by the caller so the host can account for planet chart edges. */
export function extraHits<T, P>(area: Area, center: P, candidates: Iterable<T>, position: (target: T) => P,
  distance: (a: P, b: P) => number, visible: (a: P, b: P) => boolean, primary?: T) {
  const pool = new Set(candidates);
  if (primary !== undefined) pool.delete(primary);
  const hits: { target: T; factor: number; from: P }[] = [];
  let origin = center;
  for (const factor of area.factors) {
    let nearest: T | undefined, best = Infinity;
    for (const target of pool) {
      const p = position(target), d = distance(origin, p);
      if (d <= area.radius && d < best && visible(origin, p)) {
        best = d;
        nearest = target;
      }
    }
    if (nearest === undefined) break;
    hits.push({ target: nearest, factor, from: origin });
    pool.delete(nearest);
    if (area.kind === 'chain') origin = position(nearest);
  }
  return hits;
}
