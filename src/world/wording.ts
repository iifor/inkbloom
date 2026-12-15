// Three sets of wording, one per identity. Each line a player reads is written from where
// that player stands: a traveller is told what can be seen, a villager speaks of home, and
// an ink body of what it feels along the veins. No set borrows another's words.
export type Identity = 'traveller' | 'villager' | 'ink';

export function identityOf(state: { readonly observing?: boolean; readonly infectedAt?: unknown }): Identity {
  return state.observing ? 'traveller' : state.infectedAt ? 'ink' : 'villager';
}

export function worded<T>(
  state: { readonly observing?: boolean; readonly infectedAt?: unknown },
  lines: Readonly<Record<Identity, T>>,
): T {
  return lines[identityOf(state)];
}
