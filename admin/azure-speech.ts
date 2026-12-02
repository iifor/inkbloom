interface SpeechConfig {
  region: string;
  hasKey: boolean;
}

interface AzureVoice {
  id: string;
  name: string;
  voiceName: string;
  language: string;
  gender: string;
  style: string;
  rate: string;
  pitch: string;
  description: string;
  sampleText: string;
  enabled: boolean;
}

interface CatalogVoice {
  ShortName: string;
  Locale: string;
  StyleList: string[] | null;
}

const voiceFields = [
  'name',
  'voiceName',
  'language',
  'style',
  'rate',
  'pitch',
  'description',
  'sampleText',
] as const;

export class AzureSpeech {
  private readonly configForm: HTMLFormElement;
  private readonly form: HTMLFormElement;
  private readonly audio: HTMLAudioElement;
  private readonly list: HTMLElement;
  private readonly search: HTMLInputElement;
  private readonly catalogButton: HTMLButtonElement;
  private readonly previewButton: HTMLButtonElement;
  private readonly createButton: HTMLButtonElement;
  private readonly catalogOptions: HTMLDataListElement;
  private readonly styleOptions: HTMLDataListElement;
  private voices: AzureVoice[] = [];
  private catalog: CatalogVoice[] = [];
  private selected: AzureVoice | null = null;
  private config: SpeechConfig | null = null;
  private generation = 0;
  private voiceRequest = 0;
  private audioURL = '';

  constructor(
    private readonly root: HTMLElement,
    private readonly api: <T>(path: string, body?: unknown) => Promise<T>,
  ) {
    this.configForm = root.querySelector('#speech-config')!;
    this.form = root.querySelector('#speech-editor')!;
    this.audio = root.querySelector('audio')!;
    this.list = root.querySelector('#speech-list')!;
    this.search = root.querySelector('#speech-filter')!;
    this.catalogButton = root.querySelector('#speech-catalog')!;
    this.previewButton = root.querySelector('#speech-preview')!;
    this.createButton = root.querySelector('#speech-new')!;
    this.catalogOptions = root.querySelector('#speech-voice-catalog')!;
    this.styleOptions = root.querySelector('#speech-voice-styles')!;
    this.configForm.onsubmit = (event) => {
      event.preventDefault();
      void this.saveConfig();
    };
    this.form.onsubmit = (event) => {
      event.preventDefault();
      void this.saveVoice();
    };
    this.createButton.onclick = () => {
      this.edit(null);
      this.field(this.form, 'name').focus();
    };
    this.search.oninput = () => this.renderList();
    this.catalogButton.onclick = () => void this.loadCatalog();
    this.previewButton.onclick = () => void this.preview();
    this.field(this.form, 'voiceName').onchange = () => {
      const voice = this.updateStyles();
      if (voice) {
        this.field(this.form, 'language').value = voice.Locale;
        const style = this.field(this.form, 'style');
        if (!voice.StyleList?.includes(style.value)) style.value = '';
      }
    };
  }

  private field(form: HTMLFormElement, name: string) {
    return form.elements.namedItem(name) as HTMLInputElement;
  }

  private disable(form: HTMLFormElement, disabled: boolean) {
    form.querySelector('fieldset')!.disabled = disabled;
  }

  private status(form: HTMLFormElement, message: unknown) {
    form.querySelector('[role=status]')!.textContent =
      message instanceof Error ? message.message : String(message);
  }

  async enter() {
    this.leave();
    const generation = this.generation;
    this.status(this.configForm, '正在读取 Azure 语音设置…');
    try {
      const [config, voices] = await Promise.all([
        this.api<SpeechConfig>('speech/config'),
        this.api<AzureVoice[]>('speech/voices'),
      ]);
      if (generation !== this.generation) return;
      this.voices = voices;
      this.setConfig(config);
      this.disable(this.configForm, false);
      this.disable(this.form, false);
      this.createButton.disabled = false;
      this.status(this.configForm, '');
      this.edit(voices[0] ?? null);
    } catch (error) {
      if (generation === this.generation) this.status(this.configForm, error);
    }
  }

  leave() {
    this.generation++;
    this.voiceRequest++;
    this.stopAudio();
    this.config = null;
    this.configForm.reset();
    this.form.reset();
    this.search.value = '';
    this.disable(this.configForm, true);
    this.disable(this.form, true);
    this.createButton.disabled = true;
    this.list.replaceChildren();
    this.catalog = [];
    this.catalogOptions.replaceChildren();
    this.styleOptions.replaceChildren();
    this.status(this.configForm, '');
    this.status(this.form, '');
  }

  private setConfig(config: SpeechConfig) {
    this.config = config;
    this.field(this.configForm, 'region').value = config.region;
    const key = this.field(this.configForm, 'key');
    key.value = '';
    key.placeholder = config.hasKey ? '密钥已保存，留空沿用' : '输入 Azure Speech 资源密钥';
    this.catalogButton.disabled = !config.hasKey;
    this.previewButton.disabled = !config.hasKey;
  }

  private edit(voice: AzureVoice | null) {
    this.voiceRequest++;
    this.stopAudio();
    this.selected = voice;
    this.form.reset();
    for (const key of voiceFields) this.field(this.form, key).value = voice?.[key] ?? '';
    if (!voice) this.field(this.form, 'language').value = 'zh-CN';
    this.field(this.form, 'enabled').checked = voice?.enabled ?? true;
    this.root.querySelector('#speech-editor-title')!.textContent = voice
      ? '编辑 Azure 音色'
      : '新增 Azure 音色';
    this.status(this.form, '');
    this.previewButton.disabled = !this.config?.hasKey;
    this.updateStyles();
    this.renderList();
  }

  private renderList() {
    const filter = this.search.value.trim().toLowerCase();
    const rows = this.voices
      .filter((voice) =>
        [voice.name, voice.voiceName, voice.style, voice.language].some((value) =>
          value.toLowerCase().includes(filter),
        ),
      )
      .map((voice) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'list-group-item list-group-item-action ai-player-row';
        button.setAttribute('aria-pressed', String(voice.id === this.selected?.id));
        const identity = document.createElement('span');
        const name = document.createElement('strong');
        name.textContent = voice.name;
        const detail = document.createElement('small');
        detail.textContent = [voice.voiceName, voice.style, voice.enabled ? '' : '已停用']
          .filter(Boolean)
          .join(' · ');
        identity.append(name, detail);
        button.append(identity);
        button.onclick = () => {
          this.edit(voice);
          this.list.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus();
        };
        return button;
      });
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.className = 'ai-list-empty';
      empty.textContent = filter ? '未找到符合条件的音色' : '暂无音色预设';
      this.list.replaceChildren(empty);
    } else this.list.replaceChildren(...rows);
  }

  private updateStyles() {
    const voice = this.catalog.find((v) => v.ShortName === this.field(this.form, 'voiceName').value);
    this.styleOptions.replaceChildren(...(voice?.StyleList ?? []).map((value) => new Option(value, value)));
    return voice;
  }

  private draft() {
    return {
      ...Object.fromEntries(voiceFields.map((key) => [key, this.field(this.form, key).value])),
      id: this.selected?.id ?? '',
      gender: this.selected?.gender ?? '',
      enabled: this.field(this.form, 'enabled').checked,
    };
  }

  private async saveConfig() {
    const generation = this.generation;
    const body = Object.fromEntries(new FormData(this.configForm));
    this.disable(this.configForm, true);
    try {
      const saved = await this.api<SpeechConfig>('speech/config', body);
      if (generation !== this.generation) return;
      this.setConfig(saved);
      this.catalog = [];
      this.catalogOptions.replaceChildren();
      this.updateStyles();
      this.status(this.configForm, 'Azure 语音配置已保存。');
    } catch (error) {
      if (generation === this.generation) this.status(this.configForm, error);
    } finally {
      if (generation === this.generation) this.disable(this.configForm, false);
    }
  }

  private async loadCatalog() {
    const generation = this.generation;
    this.disable(this.configForm, true);
    this.status(this.configForm, '正在读取 Azure 音色目录…');
    try {
      const voices = await this.api<CatalogVoice[]>('speech/catalog');
      if (generation !== this.generation) return;
      this.catalog = voices;
      this.catalogOptions.replaceChildren(
        ...voices.map((voice) => new Option(voice.Locale, voice.ShortName)),
      );
      this.updateStyles();
      this.status(this.configForm, `已读取 ${voices.length} 个 Azure 音色，可在编辑器中选择。`);
    } catch (error) {
      if (generation === this.generation) this.status(this.configForm, error);
    } finally {
      if (generation === this.generation) this.disable(this.configForm, false);
    }
  }

  private async saveVoice() {
    const generation = this.generation;
    const request = ++this.voiceRequest;
    this.stopAudio();
    this.disable(this.form, true);
    try {
      const saved = await this.api<AzureVoice>('speech/voices', this.draft());
      if (generation !== this.generation) return;
      this.voices = [...this.voices.filter((v) => v.id !== saved.id), saved].sort((a, b) =>
        a.name.localeCompare(b.name, 'zh-CN'),
      );
      if (request === this.voiceRequest) {
        this.edit(saved);
        this.status(this.form, '音色预设已保存。');
      } else this.renderList();
    } catch (error) {
      if (generation === this.generation && request === this.voiceRequest) this.status(this.form, error);
    } finally {
      if (generation === this.generation) this.disable(this.form, false);
    }
  }

  private async preview() {
    if (!this.form.reportValidity()) return;
    const request = ++this.voiceRequest;
    this.stopAudio();
    this.previewButton.disabled = true;
    this.status(this.form, '正在合成试听语音…');
    try {
      const { audio } = await this.api<{ audio: string }>('speech/preview', {
        voice: this.draft(),
        text: this.field(this.form, 'sampleText').value.trim() || '你好，欢迎来到重彩。',
      });
      if (request !== this.voiceRequest) return;
      const data = Uint8Array.from(atob(audio), (char) => char.charCodeAt(0));
      this.audioURL = URL.createObjectURL(new Blob([data], { type: 'audio/mpeg' }));
      this.audio.src = this.audioURL;
      this.audio.hidden = false;
      await this.audio.play().catch(() => {});
      if (request === this.voiceRequest) this.status(this.form, '');
    } catch (error) {
      if (request === this.voiceRequest) this.status(this.form, error);
    } finally {
      if (request === this.voiceRequest) this.previewButton.disabled = !this.config?.hasKey;
    }
  }

  private stopAudio() {
    if (!this.audioURL) return;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.audio.hidden = true;
    URL.revokeObjectURL(this.audioURL);
    this.audioURL = '';
  }
}
