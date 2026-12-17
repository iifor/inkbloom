import { modelResources } from './resource-stream';
import { modelLoading } from './model-loading';

/** The foreground game owns speculative work; hidden AI simulations never tick this. */
export class ModelStreaming {
  enabled = false;
  private last = 0;
  private healthyFrames = 0;
  private next = 0;
  private index = 0;
  private readonly urls: readonly string[];
  private static readonly common = [
    ...['rogue', 'knight', 'mage', 'barbarian', 'rogue-hooded'].map(key => `kaykit/${key}`),
    ...['Fox', 'Cow', 'Donkey', 'Horse'].map(key => `countryside/${key}`),
    ...['rat', 'frog', 'snake', 'wasp', 'star-mote', 'star-orb', 'star-brute', 'star-wing']
      .map(key => `quaternius/ink-${key}`),
  ];

  /** `first`: models this player is likeliest to need next, ahead of the common ones. */
  constructor(first: readonly string[] = []) {
    this.urls = [
      ...first,
      ...ModelStreaming.common.map(key => `${import.meta.env.BASE_URL}models/${key}.glb`),
    ];
  }

  frame(now = performance.now()): void {
    const elapsed = now - this.last;
    this.last = now;
    if (!this.enabled || document.hidden || modelLoading.pending || elapsed > 35) {
      this.healthyFrames = 0;
      return;
    }
    if (++this.healthyFrames < 45 || now < this.next) return;
    this.next = now + 750;
    const url = this.urls[this.index];
    if (url) {
      this.index++;
      modelResources.prefetch(url);
    }
    modelResources.tick(true);
  }

  dispose(): void {
    this.enabled = false;
    modelResources.clearQueue();
  }
}
