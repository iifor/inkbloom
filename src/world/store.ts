// Where saves live. The game only talks to WorldStore, so swapping browser storage for the
// local world server (planned for multiplayer) does not touch any system.
import { type WorldState, SaveError, createWorldState, deserializeWorld, serializeWorld } from './state';

export interface WorldStore {
  load(id: string): Promise<WorldState | null>;
  save(state: WorldState): Promise<void>;
  remove(id: string): Promise<void>;
  /** Move an unreadable save aside so a new one can be created. Returns where it went. */
  quarantine(id: string): Promise<string | null>;
  /** Readable saves, including those written by older versions. */
  list(): Promise<WorldState[]>;
}

/** Minimal subset of the Web Storage API so tests can pass a Map-backed fake. */
export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length: number;
  key(index: number): string | null;
}

export class KeyValueStore implements WorldStore {
  constructor(
    private readonly kv: KeyValue,
    private readonly prefix = 'inkbloom:world:',
  ) {}

  async load(id: string): Promise<WorldState | null> {
    const text = this.kv.getItem(this.prefix + id);
    // A missing save and a corrupt save are different: corrupt ones throw.
    return text === null ? null : deserializeWorld(text);
  }

  async save(state: WorldState): Promise<void> {
    this.kv.setItem(this.prefix + state.id, serializeWorld(state));
  }

  async remove(id: string): Promise<void> {
    this.kv.removeItem(this.prefix + id);
  }

  async list(): Promise<WorldState[]> {
    const out: WorldState[] = [];
    for (let i = 0; i < this.kv.length; i++) {
      const k = this.kv.key(i);
      if (!k?.startsWith(this.prefix) || k.includes(':corrupt-')) continue;
      try {
        out.push(deserializeWorld(this.kv.getItem(k) ?? ''));
      } catch {
        // unreadable saves are handled when opened
      }
    }
    return out;
  }

  async quarantine(id: string): Promise<string | null> {
    const text = this.kv.getItem(this.prefix + id);
    if (text === null) return null;
    const backup = `${this.prefix}${id}:corrupt-${Date.now()}`;
    this.kv.setItem(backup, text);
    this.kv.removeItem(this.prefix + id);
    return backup;
  }
}

const ACTIVE_WORLD = 'inkbloom:last';

/** Only the current local world can be opened or autosaved by the game. */
export class LocalWorldStore extends KeyValueStore {
  constructor(private readonly storage: KeyValue) {
    super(storage);
  }

  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    const locks = globalThis.navigator?.locks;
    return locks ? locks.request('inkbloom:local-world', action) : action();
  }

  open(seed: number, notices: string[]): Promise<WorldState> {
    return this.exclusive(async () => {
      let id = this.storage.getItem(ACTIVE_WORLD) ?? 'default';
      let state: WorldState | null;
      try {
        state = await this.load(id);
        if (!state) state = (await this.list())[0] ?? null;
      } catch (error) {
        if (!(error instanceof SaveError)) throw error;
        const backup = await this.quarantine(id);
        notices.push(`存档损坏，已备份到 ${backup}`);
        state = (await this.list())[0] ?? null;
      }
      if (state) id = state.id;
      else {
        state = createWorldState(id, seed, '我的世界');
        await super.save(state);
      }
      this.storage.setItem(ACTIVE_WORLD, id);
      return state;
    });
  }

  override async save(state: WorldState): Promise<void> {
    if (this.storage.getItem(ACTIVE_WORLD) === state.id) await super.save(state);
  }

  replace(previous: string, seed: number): Promise<void> {
    return this.exclusive(async () => {
      if (this.storage.getItem(ACTIVE_WORLD) !== previous) throw new Error('当前世界已更换，请刷新游戏');
      const next = createWorldState(`w${crypto.getRandomValues(new Uint32Array(4)).join('-')}`, seed, '我的世界');
      await super.save(next);
      try {
        this.storage.setItem(ACTIVE_WORLD, next.id);
      } catch (error) {
        await this.remove(next.id);
        throw error;
      }
      await this.remove(previous);
    });
  }
}

/**
 * The browser's localStorage when it works, otherwise an in-memory fallback (private mode,
 * disabled storage). `persistent` tells the caller whether saves survive a reload.
 */
export function browserKeyValue(): { kv: KeyValue; persistent: boolean } {
  try {
    const probe = 'inkbloom:probe';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return { kv: localStorage, persistent: true };
  } catch {
    return { kv: new MemoryKeyValue(), persistent: false };
  }
}

export class MemoryKeyValue implements KeyValue {
  private readonly map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}
