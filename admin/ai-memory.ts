interface MemoryNote {
  kind?: 'place' | 'experience' | 'relationship' | 'knowledge';
  source?: 'observed' | 'heard' | 'inferred';
  important?: boolean;
  superseded?: boolean;
  factKey?: string;
  scene?: string;
  subject?: string;
  note: string;
  room: string;
  time: string;
  traceId: string;
}

export class AiMemoryPanel {
  private readonly memory: HTMLDetailsElement;
  private readonly list: HTMLUListElement;
  private readonly status: HTMLElement;
  private readonly clear: HTMLButtonElement;
  private readonly refresh: HTMLButtonElement;
  private id = '';
  private nickname = '';
  private request = 0;

  constructor(
    root: HTMLElement,
    private readonly api: <T>(path: string, body?: unknown) => Promise<T>,
  ) {
    this.memory = root.querySelector('#ai-memory')!;
    this.list = this.memory.querySelector('ul')!;
    this.status = this.memory.querySelector('[role=status]')!;
    this.clear = this.memory.querySelector('[data-clear]')!;
    this.refresh = this.memory.querySelector('[data-refresh]')!;
    this.memory.ontoggle = () => {
      if (this.memory.open && this.id) void this.loadMemory(false);
    };
    this.refresh.onclick = () => void this.loadMemory(false);
    this.clear.onclick = () => {
      if (window.confirm('清空「' + this.nickname + '」在所有世界的记忆？')) void this.loadMemory(true);
    };
  }

  select(id: string, nickname: string) {
    this.request++;
    this.id = id;
    this.nickname = nickname;
    this.memory.open = false;
    this.memory.hidden = !id;
    this.list.replaceChildren();
    this.status.textContent = '';
    this.clear.disabled = true;
    this.refresh.disabled = false;
  }

  private async loadMemory(clear: boolean) {
    const request = ++this.request;
    this.refresh.disabled = this.clear.disabled = true;
    this.status.textContent = clear ? '正在清空…' : '正在读取…';
    try {
      const notes = await this.api<MemoryNote[]>(
        'ai-player/memory?id=' + encodeURIComponent(this.id),
        clear ? {} : undefined,
      );
      if (request !== this.request) return;
      this.list.replaceChildren(
        ...notes.map((note) => {
          const row = document.createElement('li');
          const text = document.createElement('span');
          const tags = [
            note.superseded && '已更正',
            note.important && '重要',
            note.kind &&
              { place: '地点', experience: '经历', relationship: '关系', knowledge: '知识' }[note.kind],
            note.source && { observed: '亲见', heard: '听说', inferred: '推测' }[note.source],
            note.subject,
            note.factKey,
          ].filter(Boolean);
          text.textContent = tags.length ? '【' + tags.join(' · ') + '】' + note.note : note.note;
          const source = document.createElement('a');
          source.href = '?view=trace&call=' + encodeURIComponent(note.traceId);
          source.textContent = [
            note.room || '持久世界',
            note.scene,
            new Date(note.time).toLocaleString(),
            '查看调用',
          ]
            .filter(Boolean)
            .join(' · ');
          row.append(text, source);
          return row;
        }),
      );
      this.clear.disabled = clear;
      this.status.textContent = notes.length
        ? ''
        : clear
          ? '已清空该玩家的记忆。'
          : '这位玩家还没有记下见闻。';
    } catch (error) {
      if (request === this.request)
        this.status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      if (request === this.request) this.refresh.disabled = false;
    }
  }
}
