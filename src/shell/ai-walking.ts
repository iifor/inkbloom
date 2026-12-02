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

  constructor(private readonly input: { setHeld(key: Action, on: boolean): void }) {}

  start(direction: WalkDirection, duration: number, safe: () => boolean): void {
    if (direction !== this.direction) {
      this.stop();
      this.input.setHeld(direction, true);
      this.direction = direction;
    }
    clearInterval(this.timer);
    this.interrupted = false;
    const deadline = performance.now() + Math.min(12000, duration + 3000);
    this.timer = setInterval(() => {
      const changed = !safe();
      if (changed || performance.now() >= deadline) {
        this.stop();
        this.interrupted = changed;
      }
    }, 80);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    if (this.direction) this.input.setHeld(this.direction, false);
    this.direction = undefined;
  }

  get active(): boolean {
    return this.direction !== undefined;
  }
}
