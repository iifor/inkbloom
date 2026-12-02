interface Provider {
  baseUrl: string;
  name: string;
  models: string[];
  hasKey: boolean;
}

interface ModelChoice {
  baseUrl: string;
  model_id: string;
}

const providerPath = 'ai-player/providers';

export class AiProviders {
  private readonly form: HTMLFormElement;
  private readonly fields: HTMLFieldSetElement;
  private readonly status: HTMLElement;
  private readonly list: HTMLElement;
  private readonly create: HTMLButtonElement;
  private readonly defaultModel: HTMLSelectElement;
  private readonly setDefault: HTMLButtonElement;
  private items: Provider[] = [];
  private selected: Provider | null = null;
  private current: ModelChoice | null = null;
  private generation = 0;

  constructor(
    private readonly root: HTMLElement,
    private readonly api: <T>(path: string, body?: unknown) => Promise<T>,
  ) {
    this.form = root.querySelector('form')!;
    this.fields = this.form.querySelector('fieldset')!;
    this.status = this.form.querySelector('[role=status]')!;
    this.list = root.querySelector('#provider-list')!;
    this.create = root.querySelector('#provider-new')!;
    this.defaultModel = root.querySelector('#provider-default-select')!;
    this.setDefault = root.querySelector('#provider-default-save')!;
    this.create.onclick = () => {
      this.edit(null);
      this.input('name').focus();
    };
    this.form.onsubmit = (event) => {
      event.preventDefault();
      if (!this.fields.disabled) void this.save();
    };
    this.input('clearKey').onchange = () => {
      const clear = this.input('clearKey').checked;
      if (clear) this.input('api_key').value = '';
      this.input('api_key').disabled = clear;
    };
    this.defaultModel.onchange = () => this.updateDefaultButton();
    this.setDefault.onclick = () => void this.saveDefault();
  }

  private input(name: string) {
    return this.form.elements.namedItem(name) as HTMLInputElement;
  }

  async enter() {
    this.leave();
    const generation = this.generation;
    this.status.textContent = '正在读取供应商与模型…';
    try {
      const [items, current] = await Promise.all([
        this.api<Provider[]>(providerPath),
        this.api<ModelChoice>('ai-player'),
      ]);
      if (generation !== this.generation) return;
      this.items = items;
      this.current = current;
      this.fields.disabled = this.create.disabled = this.defaultModel.disabled = false;
      this.edit(items[0] ?? null);
    } catch (error) {
      if (generation === this.generation) this.report(error);
    }
  }

  leave() {
    this.generation++;
    this.form.reset();
    this.fields.disabled = this.create.disabled = true;
    this.list.replaceChildren();
    this.root.querySelector<HTMLElement>('#provider-default-panel')!.hidden = true;
    this.status.textContent = '';
  }

  private edit(item: Provider | null) {
    this.selected = item;
    this.form.reset();
    this.input('name').value = item ? providerLabel(item) : '';
    this.input('baseUrl').value = item?.baseUrl ?? '';
    this.input('baseUrl').readOnly = item !== null;
    this.input('api_key').disabled = false;
    this.input('models').value = item?.models.join('\n') ?? '';
    this.input('clearKey').closest('label')!.hidden = !item?.hasKey;
    this.root.querySelector('#provider-key-state')!.textContent = item?.hasKey
      ? '已保存密钥。留空沿用，填写新值可更新。'
      : '仅在供应商要求认证时填写。';
    this.root.querySelector('#provider-editor-title')!.textContent = item ? '编辑供应商' : '新增供应商';
    this.status.textContent = '';
    this.renderDefault();
    this.renderList();
  }

  private renderList() {
    const rows = this.items.map((item) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'list-group-item list-group-item-action ai-player-row';
      row.disabled = this.fields.disabled;
      row.setAttribute('aria-pressed', String(item.baseUrl === this.selected?.baseUrl));
      const identity = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = providerLabel(item);
      const url = document.createElement('small');
      url.textContent = item.baseUrl;
      identity.append(name, url);
      const count = document.createElement('span');
      count.className = 'badge text-bg-light';
      count.textContent = item.models.length + ' 个模型';
      row.append(identity, count);
      row.onclick = () => {
        this.edit(item);
        this.list.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus();
      };
      return row;
    });
    this.list.replaceChildren(...rows);
  }

  private renderDefault() {
    const item = this.selected;
    this.root.querySelector<HTMLElement>('#provider-default-panel')!.hidden = !item?.models.length;
    this.defaultModel.replaceChildren(
      ...(item?.models ?? []).map((id) => {
        const current = this.current?.baseUrl === item?.baseUrl && this.current?.model_id === id;
        return new Option(current ? id + ' · 当前默认' : id, id, current, current);
      }),
    );
    this.updateDefaultButton();
  }

  private updateDefaultButton() {
    this.setDefault.disabled =
      this.fields.disabled ||
      !this.defaultModel.value ||
      (this.current?.baseUrl === this.selected?.baseUrl &&
        this.current?.model_id === this.defaultModel.value);
  }

  private setBusy(busy: boolean) {
    this.fields.disabled = this.create.disabled = this.defaultModel.disabled = busy;
    this.updateDefaultButton();
    this.renderList();
  }

  private async save() {
    const generation = this.generation;
    const body = {
      existing: this.selected !== null,
      name: this.input('name').value,
      baseUrl: this.input('baseUrl').value,
      api_key: this.input('api_key').value,
      clearKey: this.input('clearKey').checked,
      models: this.input('models')
        .value.split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    };
    this.setBusy(true);
    this.status.textContent = '正在保存…';
    try {
      const item = await this.api<Provider>(providerPath, body);
      if (generation !== this.generation) return;
      this.items = [...this.items.filter((p) => p.baseUrl !== item.baseUrl), item].sort((a, b) =>
        providerLabel(a).localeCompare(providerLabel(b), 'zh-CN'),
      );
      this.edit(item);
      this.status.textContent = '供应商与模型已保存。';
    } catch (error) {
      if (generation === this.generation) this.report(error);
    } finally {
      if (generation === this.generation) this.setBusy(false);
    }
  }

  private async saveDefault() {
    if (!this.selected || this.setDefault.disabled) return;
    const generation = this.generation;
    const choice = { baseUrl: this.selected.baseUrl, model_id: this.defaultModel.value };
    this.setBusy(true);
    this.status.textContent = '正在设置默认模型…';
    try {
      await this.api('ai-player/select', choice);
      if (generation !== this.generation) return;
      this.current = choice;
      this.renderDefault();
      this.status.textContent = '默认模型已更新。';
    } catch (error) {
      if (generation === this.generation) this.report(error);
    } finally {
      if (generation === this.generation) this.setBusy(false);
    }
  }

  private report(error: unknown) {
    this.status.textContent = error instanceof Error ? error.message : String(error);
  }
}

function providerLabel(item: Provider): string {
  return item.name || (/^https?:\/\/([^/]+)/.exec(item.baseUrl)?.[1] ?? item.baseUrl);
}
