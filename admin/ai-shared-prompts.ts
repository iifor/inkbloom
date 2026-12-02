export interface SharedPrompt {
  id: number;
  title: string;
  content: string;
}

export const sharedPromptsPath = 'ai-player/prompts';

export class AiSharedPrompts {
  private readonly form: HTMLFormElement;
  private readonly fields: HTMLFieldSetElement;
  private readonly status: HTMLElement;
  private readonly title: HTMLInputElement;
  private readonly content: HTMLTextAreaElement;
  private readonly current: HTMLDetailsElement;
  private readonly list: HTMLElement;
  private readonly heading: HTMLElement;
  private readonly newButton: HTMLButtonElement;
  private readonly save: HTMLButtonElement;
  private readonly revert: HTMLButtonElement;
  private readonly remove: HTMLButtonElement;
  private items: SharedPrompt[] = [];
  private selected: SharedPrompt | null = null;
  private generation = 0;

  constructor(
    root: HTMLElement,
    private readonly api: <T>(path: string, body?: unknown) => Promise<T>,
  ) {
    this.form = root.querySelector('form')!;
    this.fields = this.form.querySelector('fieldset')!;
    this.status = this.form.querySelector('[role=status]')!;
    this.title = this.form.querySelector('input')!;
    this.content = this.form.querySelector('textarea')!;
    this.current = root.querySelector('#prompt-current')!;
    this.list = root.querySelector('#prompt-list')!;
    this.heading = root.querySelector('#prompt-editor-title')!;
    this.newButton = root.querySelector('#prompt-new')!;
    this.save = this.form.querySelector('[type=submit]')!;
    this.revert = this.form.querySelector('[data-prompt-revert]')!;
    this.remove = this.form.querySelector('[data-prompt-delete]')!;
    this.form.oninput = () => this.updateDraft();
    this.form.onsubmit = (event) => {
      event.preventDefault();
      if (!this.fields.disabled && !this.save.disabled) void this.saveDraft();
    };
    this.revert.onclick = () => this.edit(this.selected);
    this.remove.onclick = () => {
      const item = this.selected;
      if (
        item &&
        !this.fields.disabled &&
        window.confirm(`删除「${item.title}」？引用这条提示词的玩家会自动解除引用，删除后无法恢复。`)
      ) {
        void this.deletePrompt(item);
      }
    };
    this.newButton.onclick = () => {
      this.edit(null);
      this.title.focus();
    };
  }

  async enter() {
    this.leave();
    const generation = this.generation;
    this.status.textContent = '正在读取提示词库…';
    try {
      const items = await this.api<SharedPrompt[]>(sharedPromptsPath);
      if (generation !== this.generation) return;
      this.items = items;
      this.fields.disabled = this.newButton.disabled = false;
      this.edit(items[0] ?? null);
    } catch (error) {
      if (generation === this.generation) this.report(error);
    }
  }

  leave() {
    this.generation++;
    this.fields.disabled = this.newButton.disabled = true;
    this.form.reset();
    this.current.open = false;
    this.current.hidden = true;
    this.selected = null;
    this.remove.hidden = true;
    this.list.replaceChildren();
    this.status.textContent = '';
  }

  private edit(item: SharedPrompt | null) {
    this.selected = item;
    this.remove.hidden = !item;
    this.heading.textContent = item ? '编辑公共提示词' : '新增公共提示词';
    this.title.value = item?.title ?? '';
    this.content.value = item?.content ?? '';
    this.current.open = false;
    this.current.hidden = !item;
    this.current.querySelector('[data-current]')!.textContent = item?.content ?? '';
    this.updateDraft();
    this.renderList();
  }

  private renderList() {
    this.list.replaceChildren(
      ...this.items.map((item) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'list-group-item list-group-item-action ai-player-row';
        button.textContent = item.title;
        button.setAttribute('aria-pressed', String(item.id === this.selected?.id));
        button.disabled = this.fields.disabled;
        button.onclick = () => {
          this.edit(item);
          this.list.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus();
        };
        return button;
      }),
    );
  }

  private updateDraft() {
    const changed =
      this.title.value !== (this.selected?.title ?? '') ||
      this.content.value !== (this.selected?.content.replace(/\r\n?/g, '\n') ?? '');
    this.revert.disabled = !changed;
    this.save.disabled = !changed || !this.title.value.trim() || !this.content.value.trim();
    this.status.textContent = changed ? '有未保存的修改。' : '';
  }

  private async saveDraft() {
    const generation = this.generation;
    this.fields.disabled = this.newButton.disabled = true;
    this.renderList();
    this.status.textContent = '正在保存…';
    try {
      const item = await this.api<SharedPrompt>(sharedPromptsPath, {
        id: this.selected?.id ?? 0,
        title: this.title.value,
        content: this.content.value,
      });
      if (generation !== this.generation) return;
      this.items = [...this.items.filter((p) => p.id !== item.id), item].sort((a, b) => a.id - b.id);
      this.edit(item);
      this.status.textContent = '公共提示词已保存。';
    } catch (error) {
      if (generation === this.generation) this.report(error);
    } finally {
      if (generation === this.generation) {
        this.fields.disabled = this.newButton.disabled = false;
        this.renderList();
      }
    }
  }

  private report(error: unknown) {
    this.status.textContent = error instanceof Error ? error.message : String(error);
  }

  private async deletePrompt(item: SharedPrompt) {
    const generation = this.generation;
    this.fields.disabled = this.newButton.disabled = true;
    this.renderList();
    this.status.textContent = '正在删除…';
    try {
      const result = await this.api<{ removedReferences: number }>(sharedPromptsPath + '/delete', {
        id: item.id,
      });
      if (generation !== this.generation) return;
      const index = this.items.findIndex((p) => p.id === item.id);
      this.items = this.items.filter((p) => p.id !== item.id);
      this.edit(this.items[index] ?? this.items[index - 1] ?? null);
      this.status.textContent = result.removedReferences
        ? `已删除提示词，并解除 ${result.removedReferences} 个玩家档案的引用。`
        : '已删除提示词。';
    } catch (error) {
      if (generation === this.generation) this.report(error);
    } finally {
      if (generation === this.generation) {
        this.fields.disabled = this.newButton.disabled = false;
        this.renderList();
        if (this.status.textContent.startsWith('已删除')) {
          (this.list.querySelector<HTMLButtonElement>('[aria-pressed=true]') ?? this.newButton).focus();
        }
      }
    }
  }
}
