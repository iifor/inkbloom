export interface ConversationMessage {
  id: string;
  sender: string;
  name: string;
  recipient: string;
  recipientName: string;
  peer: number;
  text: string;
  at: number;
  end: boolean;
}
export interface ConversationNotice {
  id: string;
  messages: ConversationMessage[];
  closed?: number;
  reason?: string;
}

/** Merge both participants' receipts, without duplicating bubbles or reopening closed threads. */
export class ConversationLog {
  readonly threads = new Map<string, ConversationNotice>();
  private seen = new Set<string>();
  merge(input: unknown): ConversationMessage[] {
    if (!Array.isArray(input)) return [];
    const added: ConversationMessage[] = [];
    for (const raw of input.slice(0, 12)) {
      if (!raw || typeof raw.id !== 'string' || !Array.isArray(raw.messages)) continue;
      const messages: ConversationMessage[] = raw.messages
        .slice(0, 6)
        .filter(
          (m: ConversationMessage) =>
            m &&
            typeof m.id === 'string' &&
            typeof m.sender === 'string' &&
            typeof m.recipient === 'string' &&
            typeof m.name === 'string' &&
            typeof m.recipientName === 'string' &&
            typeof m.text === 'string' &&
            [...m.text].length <= 160 &&
            Number.isFinite(m.at) &&
            Number.isInteger(m.peer),
        );
      const old = this.threads.get(raw.id);
      if (old?.closed || (old && old.messages.length > messages.length)) continue;
      const entry = {
        id: raw.id,
        messages,
        closed: Number.isFinite(raw.closed) ? raw.closed : undefined,
        reason: typeof raw.reason === 'string' ? raw.reason : undefined,
      };
      this.threads.set(raw.id, entry);
      for (const m of messages)
        if (!this.seen.has(m.id)) {
          this.seen.add(m.id);
          added.push(m);
        }
    }
    const sorted = [...this.threads.values()].sort(
      (a, b) => (b.messages.at(-1)?.at ?? 0) - (a.messages.at(-1)?.at ?? 0),
    );
    this.threads.clear();
    for (const t of sorted.slice(0, 24)) this.threads.set(t.id, t);
    if (this.seen.size > 512)
      this.seen = new Set([...this.threads.values()].flatMap((t) => t.messages.map((m) => m.id)));
    return added.sort((a, b) => a.at - b.at);
  }
}
