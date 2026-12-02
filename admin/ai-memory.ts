interface MemoryNote {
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
          text.textContent = note.note;
          const source = document.createElement('a');
          source.href = '?view=trace&call=' + encodeURIComponent(note.traceId);
          source.textContent =
            (note.room || '持久世界') + ' · ' + new Date(note.time).toLocaleString() + ' · 查看调用';
          row.append(text, source);
          return row;
        }),
      );
      this.clear.disabled = !notes.length;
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
