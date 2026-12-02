import { AiMemoryPanel } from './ai-memory';
import { sharedPromptsPath, type SharedPrompt } from './ai-shared-prompts';

type ModelChoice = { baseUrl: string; model_id: string; provider?: string };
type AiProfile = ModelChoice & {
  id: string;
  nickname: string;
  room: string;
  goal: string;
  enabled: boolean;
  source: 'catalog' | 'default' | 'custom';
  hasKey: boolean;
  promptIds: number[];
};

const profilesPath = 'ai-player/profiles';

export class AiRoster {
  private readonly form: HTMLFormElement;
  private readonly fields: HTMLFieldSetElement;
  private readonly list: HTMLElement;
  private readonly status: HTMLElement;
  private readonly title: HTMLElement;
  private readonly create: HTMLButtonElement;
  private profiles: AiProfile[] = [];
  private catalog: ModelChoice[] = [];
  private defaultModel = '';
  private selected = '';
  private generation = 0;
  private readonly memory: AiMemoryPanel;
  private readonly promptList: HTMLElement;
  private availablePrompts: SharedPrompt[] = [];

  constructor(
    root: HTMLElement,
    private readonly api: <T>(path: string, body?: unknown) => Promise<T>,
  ) {
    this.memory = new AiMemoryPanel(root, api);
    this.promptList = root.querySelector('#ai-profile-prompts')!;
    this.form = root.querySelector<HTMLFormElement>('#ai-editor')!;
    this.fields = root.querySelector<HTMLFieldSetElement>('#ai-fields')!;
    this.list = root.querySelector<HTMLElement>('#ai-list')!;
    this.status = root.querySelector<HTMLElement>('#ai-status')!;
    this.title = root.querySelector<HTMLElement>('#ai-editor-title')!;
    this.create = root.querySelector<HTMLButtonElement>('#ai-new')!;
    this.create.onclick = () => {
      this.edit();
      this.input('nickname').focus();
    };
    this.select('source').onchange = () => this.modelFields();
    this.form.onsubmit = (event) => {
      event.preventDefault();
      if (!this.fields.disabled) void this.save();
    };
  }

  private input(name: string) {
    return this.form.elements.namedItem(name) as HTMLInputElement;
  }

  private select(name: string) {
    return this.form.elements.namedItem(name) as HTMLSelectElement;
  }

  async enter() {
    this.leave();
    const generation = this.generation;
    this.status.textContent = '正在加载玩家名单…';
    try {
      const [profiles, catalog, current, prompts] = await Promise.all([
        this.api<AiProfile[]>(profilesPath),
        this.api<ModelChoice[]>('ai-player/catalog'),
        this.api<ModelChoice>('ai-player'),
        this.api<SharedPrompt[]>(sharedPromptsPath),
      ]);
      if (generation !== this.generation) return;
      this.profiles = profiles;
      this.catalog = catalog;
      this.defaultModel = current.model_id;
      this.availablePrompts = prompts;
      this.create.disabled = false;
      this.form.hidden = false;
      this.edit(profiles[0]);
    } catch (error) {
      if (generation === this.generation) this.report(error);
    }
  }

  leave() {
    this.generation++;
    this.memory.select('', '');
    this.form.reset();
    this.form.hidden = true;
    this.fields.disabled = false;
    this.create.disabled = true;
    this.list.replaceChildren();
    this.status.textContent = '';
  }

  private renderList() {
    const rows = this.profiles.map((profile) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'ai-player-row list-group-item list-group-item-action';
      row.setAttribute('aria-pressed', String(profile.id === this.selected));
      row.disabled = this.fields.disabled;
      const identity = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = profile.nickname;
      const room = document.createElement('small');
      room.textContent = profile.room ? `房间 ${profile.room}` : '持久世界';
      identity.append(name, room);
      const visibility = document.createElement('span');
      visibility.className = 'ai-visibility';
      if (profile.enabled) visibility.dataset.enabled = '';
      visibility.textContent = profile.enabled ? '已开放' : '未开放';
      row.append(identity, visibility);
      row.onclick = () => {
        this.edit(profile);
        this.list.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
      };
      return row;
    });
    if (rows.length) {
      this.list.replaceChildren(...rows);
    } else {
      const empty = document.createElement('p');
      empty.className = 'ai-list-empty';
      empty.textContent = '尚未配置 AI 玩家';
      this.list.replaceChildren(empty);
    }
  }

  private edit(profile?: AiProfile) {
    this.selected = profile?.id ?? '';
    this.memory.select(this.selected, profile?.nickname ?? '');
    this.form.reset();
    this.title.textContent = profile ? '玩家配置' : '新建 AI 玩家';
    this.status.textContent = '';
    for (const field of ['nickname', 'room', 'goal', 'baseUrl', 'model_id'] as const)
      this.input(field).value = profile?.[field] ?? '';
    this.input('enabled').checked = profile?.enabled ?? false;
    const selected = new Set(profile?.promptIds);
    this.promptList.replaceChildren(
      ...this.availablePrompts.map((prompt) => {
        const label = document.createElement('label');
        label.className = 'list-group-item';
        const checkbox = document.createElement('input');
        checkbox.className = 'form-check-input';
        checkbox.type = 'checkbox';
        checkbox.value = String(prompt.id);
        checkbox.checked = selected.has(prompt.id);
        const title = document.createElement('span');
        title.textContent = prompt.title;
        label.append(checkbox, title);
        return label;
      }),
    );
    this.input('api_key').placeholder = profile?.hasKey
      ? '已保存，同一地址留空可沿用'
      : '根据模型服务要求填写';

    const source = this.select('source');
    const fallback = source.querySelector<HTMLOptionElement>('[value="default"]')!;
    fallback.text = this.defaultModel ? `当前默认模型 · ${this.defaultModel}` : '当前默认模型（未配置）';
    fallback.disabled = !this.defaultModel && profile?.source !== 'default';
    source.querySelector<HTMLOptionElement>('[value="catalog"]')!.disabled =
      !this.catalog.length && profile?.source !== 'catalog';
    source.value =
      profile?.source ?? (this.catalog.length ? 'catalog' : this.defaultModel ? 'default' : 'custom');

    const saved = this.catalog.findIndex(
      (m) => m.baseUrl === profile?.baseUrl && m.model_id === profile?.model_id,
    );
    const catalog = this.select('catalog');
    const groups = new Map<string, HTMLOptGroupElement>();
    this.catalog.forEach((model, index) => {
      let group = groups.get(model.baseUrl);
      if (!group) {
        group = document.createElement('optgroup');
        group.label = model.provider ? `${model.provider} · ${model.baseUrl}` : model.baseUrl;
        groups.set(model.baseUrl, group);
      }
      group.append(new Option(model.model_id, String(index)));
    });
    catalog.replaceChildren(...groups.values());
    if (saved >= 0) catalog.value = String(saved);
    else if (profile?.source === 'catalog') {
      catalog.prepend(new Option(`${profile.model_id}（已移出模型名单）`, 'saved'));
      catalog.value = 'saved';
    }
    this.modelFields();
    this.renderList();
  }

  private modelFields() {
    const source = this.select('source').value;
    this.select('catalog').closest('label')!.hidden = source !== 'catalog';
    this.form.querySelector<HTMLElement>('[data-ai-custom]')!.hidden = source !== 'custom';
    for (const name of ['baseUrl', 'model_id', 'api_key']) this.input(name).disabled = source !== 'custom';
    this.input('baseUrl').required = this.input('model_id').required = source === 'custom';
    if (source !== 'custom') this.input('api_key').value = '';
  }

  private report(error: unknown) {
    this.status.textContent = error instanceof Error ? error.message : String(error);
  }

  private async save() {
    const source = this.select('source').value;
    const catalogValue = this.select('catalog').value;
    const model =
      source === 'custom' || (source === 'catalog' && catalogValue === 'saved')
        ? { baseUrl: this.input('baseUrl').value, model_id: this.input('model_id').value }
        : source === 'catalog'
          ? this.catalog[Number(catalogValue)]
          : undefined;
    if (source === 'catalog' && !model) {
      this.status.textContent = '请选择已同步的模型。';
      return;
    }

    const body = {
      id: this.selected,
      nickname: this.input('nickname').value,
      room: this.input('room').value,
      goal: this.input('goal').value,
      promptIds: [...this.promptList.querySelectorAll<HTMLInputElement>('input:checked')].map((input) =>
        Number(input.value),
      ),
      source,
      enabled: this.input('enabled').checked,
      ...model,
      api_key: source === 'custom' ? this.input('api_key').value : '',
    };
    const generation = this.generation;
    this.fields.disabled = this.create.disabled = true;
    this.list.querySelectorAll('button').forEach((button) => {
      button.disabled = true;
    });
    this.status.textContent = '正在保存…';
    try {
      const saved = await this.api<AiProfile>(profilesPath, body);
      if (generation !== this.generation) return;
      this.profiles = [...this.profiles.filter((profile) => profile.id !== saved.id), saved].sort(
        (a, b) => Number(b.enabled) - Number(a.enabled) || a.nickname.localeCompare(b.nickname, 'zh-CN'),
      );
      this.edit(saved);
      this.status.textContent = saved.enabled
        ? '已保存，游戏端可选择该玩家。'
        : '已保存，游戏端名单中已隐藏该玩家。';
    } catch (error) {
      if (generation === this.generation) this.report(error);
    } finally {
      if (generation === this.generation) {
        this.fields.disabled = this.create.disabled = false;
        this.list.querySelectorAll('button').forEach((button) => {
          button.disabled = false;
        });
      }
    }
  }
}
