/** Receipts describe measured effects; finishing a key press is not task success. */
export interface ActionSnapshot {
  position: readonly number[];
  hp: number;
  pigment?: number;
  ink?: number;
  scene: string;
  form: string;
}
export interface TrackedCommand {
  id?: string;
  action: string;
  intent?: string;
  source?: 'model' | 'instinct';
}
export type ActionStatus = 'running' | 'input_finished' | 'interrupted' | 'not_executed';
export interface ActionFeedback {
  events?: string[];
  id: string;
  action: string;
  source?: 'model' | 'instinct';
  intent?: string;
  status: ActionStatus;
  reason?: string;
  elapsedMs: number;
  meters: number;
  hpDelta: number;
  scene: string;
  form: string;
  sceneChanged?: boolean;
  formChanged?: boolean;
}

export class ActionFeedbackLog {
  private events: string[] = [];

  // These facts occurred during this input. They do not prove causality or goal completion.
  record(event: string) {
    if (!this.active || this.events.length >= 6) return;
    this.events.push([...event].slice(0, 160).join(''));
  }
  private active?: { command: TrackedCommand & { id: string }; before: ActionSnapshot; started: number };
  private readonly history: ActionFeedback[] = [];

  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly limit = 8,
  ) {}

  begin(command: TrackedCommand, before: ActionSnapshot): void {
    this.events = [];
    this.active = {
      command: { ...command, id: command.id ?? crypto.randomUUID() },
      before: { ...before, position: [...before.position] },
      started: this.now(),
    };
  }

  annotate(id: string, intent: string): void {
    if (this.active?.command.id === id) this.active.command.intent = intent;
    const receipt = this.history.find((item) => item.id === id);
    if (receipt) receipt.intent = intent.slice(0, 160);
  }

  sample(after: ActionSnapshot, status: ActionStatus = 'running', reason?: string): void {
    const active = this.active;
    if (!active) return;
    const { command, before, started } = active;
    const sceneChanged = before.scene !== after.scene;
    const events = this.events.slice();
    for (const key of ['ink', 'pigment'] as const) {
      const from = before[key],
        to = after[key];
      if (from !== undefined && to !== undefined && from !== to) {
        events.unshift((key === 'ink' ? '墨量' : '颜料') + ' ' + from + ' → ' + to);
      }
    }
    const feedback: ActionFeedback = {
      ...(events.length ? { events: events.slice(0, 6) } : {}),
      id: command.id,
      action: command.action,
      source: command.source ?? 'model',
      intent: command.intent?.slice(0, 160),
      status,
      reason,
      elapsedMs: Math.min(120000, Math.max(0, Math.round(this.now() - started))),
      // Scene-local coordinates cannot measure travel across a teleport/scene change.
      meters: sceneChanged
        ? 0
        : Math.round(Math.hypot(...after.position.map((n, i) => n - before.position[i]!)) * 10) / 10,
      hpDelta: Math.round((after.hp - before.hp) * 10) / 10,
      scene: after.scene,
      form: after.form,
      sceneChanged,
      formChanged: before.form !== after.form,
    };
    if (
      feedback.action.match(/^(forward|back|left|right)$/) &&
      feedback.elapsedMs >= 1000 &&
      feedback.meters < 0.3 &&
      !sceneChanged &&
      !reason
    )
      feedback.reason = '移动输入持续一段时间，但位移很小；可能受阻，尚未确认原因';
    const index = this.history.findIndex((item) => item.id === feedback.id);
    if (index < 0) this.history.push(feedback);
    else this.history[index] = feedback;
    if (this.history.length > this.limit) this.history.shift();
    if (status !== 'running') this.active = undefined;
  }

  get receipts(): ActionFeedback[] {
    return this.history.map((item) => ({ ...item, events: item.events?.slice() }));
  }

  /** A verified reply means the server has committed this batch before inference.
   * A running sample may already have a newer terminal result with the same id. */
  acknowledge(sent: readonly ActionFeedback[]) {
    const terminal = new Set(sent.filter((f) => f.status !== 'running').map((f) => f.id));
    for (let i = this.history.length - 1; i >= 0; i--) {
      if (terminal.has(this.history[i]!.id)) this.history.splice(i, 1);
    }
  }

  reset(): void {
    this.active = undefined;
    this.history.length = 0;
  }
}
