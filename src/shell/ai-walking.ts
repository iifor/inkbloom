import type { Action } from '@/content/bindings';

export type WalkDirection = 'forward' | 'back' | 'left' | 'right';
export const walkingTurn: Record<WalkDirection, number> = { forward: 0, back: 180, left: -90, right: 90 };
export function isWalkDirection(action: string): action is WalkDirection {
  return action === 'forward' || action === 'back' || action === 'left' || action === 'right';
}

/** Keep one directional input active while the next model decision is in flight. */
export class AiWalking {
  private direction?: WalkDirection;
  private timer?: ReturnType<typeof setInterval>;
  interrupted = false;
  onStop?: (interrupted: boolean) => void;

  constructor(
    private readonly input: { setHeld(key: Action, on: boolean): void },
    private readonly now = () => performance.now(),
  ) {}

  start(direction: WalkDirection, duration: number, safe: () => boolean, grace = 3000): void {
    if (direction !== this.direction) {
      this.stop();
      this.input.setHeld(direction, true);
      this.direction = direction;
    }
    clearInterval(this.timer);
    this.interrupted = false;
    const deadline = this.now() + Math.min(12000, duration + grace);
    this.timer = setInterval(() => {
      let changed = true;
      try {
        changed = !safe();
      } catch {
        /* An unloading scene cannot be traversed. */
      }
      if (changed || this.now() >= deadline) {
        this.stop(changed);
      }
    }, 80);
  }

  stop(interrupted = false): void {
    clearInterval(this.timer);
    this.timer = undefined;
    const wasActive = !!this.direction;
    if (this.direction) this.input.setHeld(this.direction, false);
    this.direction = undefined;
    if (wasActive) {
      this.interrupted = interrupted;
      this.onStop?.(interrupted);
    }
  }

  get active(): boolean {
    return this.direction !== undefined;
  }
}
