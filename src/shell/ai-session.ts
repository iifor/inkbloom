import './ai-player.css';

export interface AiRun {
  id: string;
  nickname: string;
  room: string;
}

export class AiRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function aiRequest<T>(
  path: 'profiles' | 'decide',
  signal: AbortSignal,
  body?: { id: string; token: string; observation: unknown },
): Promise<T> {
  const response = await fetch('/api/ai-players/v1/' + path, {
    signal,
    cache: 'no-store',
    credentials: 'omit',
    ...(body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) {
    const message = (await response.text()).trim() || `AI 玩家服务请求失败（${response.status}）`;
    const trace = response.headers.get('X-Trace-ID');
    throw new AiRequestError(response.status, trace ? message + ' · 调用 ' + trace : message);
  }
  return response.json();
}

export function mountAiSetup(
  root: HTMLElement,
  start: (profile: AiRun, signal: AbortSignal) => Promise<void>,
  lastId?: string,
  room?: string,
  notice?: string,
): () => void {
  root.innerHTML = `
    <form hidden>
      <fieldset>
        <legend>可观战的 AI 玩家</legend>
        <div class="ai-roster-list"></div>
      </fieldset>
      <button type="submit" class="primary">开始观战</button>
    </form>
    <p class="ai-setup-status" role="status"></p>
    <button type="button" data-ai-retry hidden>重新加载名单</button>`;
  const form = root.querySelector('form')!;
  const list = root.querySelector('.ai-roster-list')!;
  const status = root.querySelector<HTMLElement>('[role="status"]')!;
  const retry = root.querySelector<HTMLButtonElement>('[data-ai-retry]')!;
  const submit = form.querySelector('button')!;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let profiles: AiRun[] = [];

  function failure(error: unknown) {
    if (!signal.aborted) status.textContent = error instanceof Error ? error.message : String(error);
  }

  async function load() {
    form.hidden = true;
    retry.hidden = true;
    status.textContent = '正在加载 AI 玩家…';
    try {
      const entries = await aiRequest<AiRun[]>('profiles', signal);
      signal.throwIfAborted();
      profiles = room === undefined ? entries : entries.filter((profile) => profile.room === room);
      list.replaceChildren(
        ...profiles.map((profile) => {
          const label = document.createElement('label');
          const option = document.createElement('input');
          option.type = 'radio';
          option.name = 'profile';
          option.value = profile.id;
          const copy = document.createElement('span');
          const name = document.createElement('strong');
          name.textContent = profile.nickname;
          const world = document.createElement('small');
          world.textContent = profile.room ? '联机房间 ' + profile.room : '持久世界';
          copy.append(name, world);
          label.append(option, copy);
          return label;
        }),
      );
      const options = [...list.querySelectorAll('input')];
      const current = options.find((option) => option.value === lastId) ?? options[0];
      if (current) current.checked = true;
      form.hidden = !current;
      retry.hidden = !!current;
      status.textContent = current
        ? (notice ?? '')
        : room === undefined
          ? '管理员还没有启用可观战的 AI 玩家。'
          : '管理员还没有为当前世界启用 AI 玩家。';
    } catch (error) {
      failure(error);
      retry.hidden = false;
    }
  }

  retry.onclick = () => void load();
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const id = new FormData(form).get('profile');
    const selected = profiles.find((profile) => profile.id === id);
    if (!selected) return;
    submit.disabled = true;
    status.textContent = '正在准备观战…';
    try {
      await start(selected, signal);
    } catch (error) {
      failure(error);
    } finally {
      submit.disabled = false;
    }
  };

  void load();
  return () => lifetime.abort();
}
