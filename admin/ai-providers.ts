import './ai-providers.css';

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
  private readonly modelList: HTMLElement;
  private readonly modelIds: HTMLTextAreaElement;
  private modelDraft: string[] = [];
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
    this.modelList = root.querySelector('#provider-model-list')!;
    this.modelIds = root.querySelector('[name=modelIds]')!;
    root.querySelector<HTMLButtonElement>('#provider-model-add')!.onclick = () => {
      this.addModels();
      this.modelIds.focus();
    };
    this.input('modelSearch').oninput = () => this.renderModels();
    this.input('modelSearch').onkeydown = (event) => {
      if (event.key === 'Enter') event.preventDefault();
    };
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
      const key = this.input('api_key');
      if (clear) key.value = '';
      key.disabled = clear;
      key.placeholder = !clear && this.selected?.hasKey ? '***' : '';
    };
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
      this.fields.disabled = this.create.disabled = false;
      this.edit(items.find((item) => item.baseUrl === current?.baseUrl) ?? items[0] ?? null);
    } catch (error) {
      if (generation === this.generation) this.report(error);
    }
  }

  leave() {
    this.generation++;
    this.form.reset();
    this.input('api_key').placeholder = '';
    this.fields.disabled = this.create.disabled = true;
    this.list.replaceChildren();
    this.modelDraft = [];
    this.modelList.replaceChildren();
    this.root.querySelector<HTMLElement>('#provider-key-badge')!.hidden = true;
    this.current = null;
    this.renderCurrent();
    this.status.textContent = '';
  }

  private edit(item: Provider | null) {
    this.selected = item;
    this.form.reset();
    this.input('name').value = item ? providerLabel(item) : '';
    this.input('baseUrl').value = item?.baseUrl ?? '';
    this.input('baseUrl').readOnly = item !== null;
    this.input('api_key').disabled = false;
    this.input('api_key').placeholder = item?.hasKey ? '***' : '';
    this.modelDraft = [...(item?.models ?? [])];
    this.input('clearKey').closest('label')!.hidden = !item?.hasKey;
    this.root.querySelector('#provider-key-state')!.textContent = item?.hasKey
      ? '已保存密钥。留空沿用，填写新值可更新。'
      : '仅在供应商要求认证时填写。';
    this.root.querySelector('#provider-editor-title')!.textContent = item
      ? providerLabel(item)
      : '新增供应商';
    const keyBadge = this.root.querySelector<HTMLElement>('#provider-key-badge')!;
    keyBadge.hidden = !item;
    keyBadge.className = 'badge ' + (item?.hasKey ? 'provider-tag' : 'text-bg-light');
    keyBadge.textContent = item?.hasKey ? '已配置密钥' : '未配置密钥';
    this.status.textContent = '';
    this.renderCurrent();
    this.renderModels();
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
        if (item === this.selected) return;
        this.edit(item);
        this.list.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus();
      };
      return row;
    });
    if (rows.length) this.list.replaceChildren(...rows);
    else {
      const empty = document.createElement('p');
      empty.className = 'ai-list-empty';
      empty.textContent = '暂无供应商';
      this.list.replaceChildren(empty);
    }
  }

  private renderCurrent() {
    const source = this.items.find((item) => item.baseUrl === this.current?.baseUrl);
    this.root.querySelector('#provider-current-model')!.textContent = this.current?.model_id || '未设置';
    this.root.querySelector('#provider-current-source')!.textContent = source
      ? providerLabel(source)
      : (this.current?.baseUrl ?? '');
  }

  private isDefault(id: string) {
    return this.current?.baseUrl === this.selected?.baseUrl && this.current?.model_id === id;
  }

  private renderModels() {
    const search = this.input('modelSearch').value.trim().toLowerCase();
    const visible = this.modelDraft.filter((id) => id.toLowerCase().includes(search));
    this.root.querySelector('#provider-model-count')!.textContent = String(this.modelDraft.length);
    const empty = this.root.querySelector<HTMLElement>('#provider-model-empty')!;
    empty.hidden = visible.length > 0;
    empty.textContent = search ? '没有匹配的模型。' : '暂无模型，可在下方添加。';
    this.modelList.replaceChildren(...visible.map((id) => this.modelRow(id)));
  }

  private modelRow(id: string) {
    const row = document.createElement('tr');
    const identity = row.insertCell();
    const label = document.createElement('code');
    label.textContent = id;
    identity.append(label);
    const actions = row.insertCell();
    actions.className = 'provider-model-actions';
    const saved = this.selected?.models.includes(id);
    const current = this.isDefault(id);
    if (current || !saved) {
      const tag = document.createElement('span');
      tag.className = 'badge provider-tag';
      tag.textContent = current ? '当前默认' : '待保存';
      identity.append(tag);
    }
    if (saved && !current) {
      const select = document.createElement('button');
      select.type = 'button';
      select.className = 'btn btn-outline-secondary btn-sm';
      select.textContent = '设为默认';
      select.setAttribute('aria-label', '将 ' + id + ' 设为默认');
      select.onclick = () => void this.saveDefault(id);
      actions.append(select);
    }
    if (!current) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn-outline-secondary btn-sm provider-remove';
      remove.textContent = '移除';
      remove.setAttribute('aria-label', '移除 ' + id);
      remove.onclick = () => {
        this.modelDraft = this.modelDraft.filter((model) => model !== id);
        this.renderModels();
        this.status.textContent = '已从列表移除，保存后生效。';
        this.input('modelSearch').focus({ preventScroll: true });
      };
      actions.append(remove);
    }
    return row;
  }

  private addModels() {
    const ids = this.modelIds.value
      .split(/\r?\n/)
      .map((id) => id.trim())
      .filter(Boolean);
    if (!ids.length) return true;
    const merged = [...new Set([...this.modelDraft, ...ids])];
    const encoder = new TextEncoder();
    if (merged.length > 128 || ids.some((id) => encoder.encode(id).length > 256 || /\p{Cc}/u.test(id))) {
      this.status.textContent = '每个供应商最多 128 个模型，模型 ID 最多 256 字节且不能包含控制字符。';
      return false;
    }
    const added = merged.length - this.modelDraft.length;
    this.modelDraft = merged;
    this.modelIds.value = '';
    if (added) this.input('modelSearch').value = '';
    this.renderModels();
    this.status.textContent = added ? '已添加 ' + added + ' 个模型，保存后生效。' : '这些模型已在列表中。';
    return true;
  }

  private setBusy(busy: boolean) {
    this.fields.disabled = this.create.disabled = busy;
    this.renderList();
  }

  private async save() {
    if (!this.addModels()) return;
    const generation = this.generation;
    const body = {
      existing: this.selected !== null,
      name: this.input('name').value,
      baseUrl: this.input('baseUrl').value,
      api_key: this.input('api_key').value,
      clearKey: this.input('clearKey').checked,
      models: this.modelDraft,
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

  private async saveDefault(id: string) {
    if (!this.selected?.models.includes(id) || this.fields.disabled || this.isDefault(id)) return;
    const generation = this.generation;
    const choice = { baseUrl: this.selected.baseUrl, model_id: id };
    this.setBusy(true);
    this.status.textContent = '正在设置默认模型…';
    try {
      await this.api('ai-player/select', choice);
      if (generation !== this.generation) return;
      this.current = choice;
      this.renderCurrent();
      this.renderModels();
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
