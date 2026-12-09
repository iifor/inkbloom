import 'bootstrap/dist/css/bootstrap.min.css';
import './style.css';
import { TraceWorkspace } from './trace';
import { AiRoster } from './ai-roster';
import { AiSharedPrompts } from './ai-shared-prompts';
import { AiProviders } from './ai-providers';
import { AzureSpeech } from './azure-speech';

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
type Overview = {
  Online: number;
  Sample: string;
  Rooms: {
    ID: string;
    Code: string;
    Count: number;
    Max: number;
    Locked: boolean;
    Closed: boolean;
    SaveFailed: boolean;
  }[];
  Worlds: {
    ID: string;
    Kind: string;
    Sequence: number;
    Version: number;
    Players: number;
    Clock: number;
    Seed: number;
  }[];
  Backups: { ID: string; World: string; Digest: string; Sequence: number; Created: string }[];
};
const login = el<HTMLFormElement>('login'),
  loginPage = el('login-page'),
  dashboard = el('dashboard'),
  loginSubmit = el<HTMLButtonElement>('login-submit');
let csrf = '',
  view = 'world',
  busy = false,
  generation = 0;
const operations = new Map<string, string>();
const rendered = new Map<string, string>();
const views = {
  world: { title: '世界总览', description: '联机房间和存档状态每 5 秒更新。' },
  trace: { title: '模型调用链', description: '查看 AI 玩家决策和旅行者选站的输入、模型回复、耗时与错误。' },
  ai: { title: 'AI 玩家', description: '配置玩家档案，选择哪些玩家可以在游戏端观战。' },
  models: { title: '供应商与模型', description: '管理 AI 玩家的模型来源、供应商凭据和默认模型。' },
  speech: { title: '语音管理', description: '编辑 Azure 音色预设，并试听语速、音高和风格。' },
  prompts: {
    title: '公共提示词',
    description: '维护可复用的提示词。每位 AI 在自己的档案中选择要引用的条目。',
  },
};
function message(text: string) {
  el('notice').textContent = loginPage.hidden ? text : '';
  el('login-notice').textContent = loginPage.hidden ? '' : text;
}
function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
function auth(user: string) {
  const active = !!user;
  loginPage.hidden = active;
  dashboard.hidden = !active;
  el('user').textContent = user;
  el('user').title = user;
  if (!active) {
    csrf = '';
    generation++;
    trace.leave(true);
    roster.leave();
    el('world').hidden = true;
    el('trace').hidden = true;
    el('ai').hidden = true;
    el('ai-roster').hidden = true;
    el('prompt-library').hidden = true;
    prompts.leave();
    el('model-providers').hidden = true;
    providers.leave();
    el('azure-speech').hidden = true;
    speech.leave();
    el('sample').textContent = '';
  }
}
let pendingRequests = 0;
async function api<T>(path: string, body?: unknown, headers?: (h: Headers) => void): Promise<T> {
  if (++pendingRequests === 1) document.body.classList.add('inkling-loading');
  try {
    return await request<T>(path, body, headers);
  } finally {
    if (--pendingRequests === 0) document.body.classList.remove('inkling-loading');
  }
}

async function request<T>(path: string, body?: unknown, headers?: (h: Headers) => void): Promise<T> {
  const res = await fetch(
    '/api/admin/v1/' + path,
    body === undefined
      ? { cache: 'no-store' }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify(body),
        },
  );
  if (res.status === 401) {
    auth('');
    throw Error(path === 'login' ? '账号或密码错误' : '请登录管理后台', { cause: 401 });
  }
  if (!res.ok) throw Error((await res.text()).trim() || '请求失败（' + res.status + '）');
  headers?.(res.headers);
  return res.status === 204 ? (undefined as T) : res.json();
}
function button(label: string, action: () => Promise<void>, focusKey?: string) {
  const b = document.createElement('button');
  b.classList.add('btn', 'btn-outline-secondary', 'btn-sm');
  b.type = 'button';
  b.textContent = label;
  if (focusKey) b.dataset.focusKey = focusKey;
  b.onclick = async () => {
    b.disabled = true;
    busy = true;
    try {
      await action();
    } catch (e) {
      message(errorText(e));
    } finally {
      busy = false;
      b.disabled = false;
    }
  };
  return b;
}
function changed(id: string, data: unknown): boolean {
  const snapshot = JSON.stringify(data);
  if (snapshot === rendered.get(id)) return false;
  rendered.set(id, snapshot);
  return true;
}
function emptyState(root: HTMLElement, text: string) {
  root.className = 'empty';
  root.textContent = text;
}
function replaceContent(root: HTMLElement, content: Node) {
  const focused = document.activeElement;
  const key = focused instanceof HTMLElement && root.contains(focused) ? focused.dataset.focusKey : undefined;
  const scroll = root.scrollLeft;
  root.replaceChildren(content);
  root.scrollLeft = scroll;
  if (key)
    root.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}
function table(id: string, cols: string[], rows: (string | number | Node)[][], empty: string) {
  const root = el(id);
  if (!rows.length) {
    emptyState(root, empty);
    return;
  }
  root.className = 'tablewrap';
  const t = document.createElement('table');
  t.className = 'table table-hover align-middle mb-0';
  t.setAttribute('role', 'table');
  t.setAttribute('aria-labelledby', id + '-title');
  const thead = t.createTHead();
  thead.setAttribute('role', 'rowgroup');
  const head = thead.insertRow();
  head.setAttribute('role', 'row');
  for (const label of cols) {
    const th = document.createElement('th');
    th.scope = 'col';
    th.setAttribute('role', 'columnheader');
    th.textContent = label;
    head.append(th);
  }
  const body = t.createTBody();
  body.setAttribute('role', 'rowgroup');
  for (const row of rows) {
    const tr = body.insertRow();
    tr.setAttribute('role', 'row');
    row.forEach((value, i) => {
      const td = tr.insertCell();
      td.setAttribute('role', 'cell');
      const field = document.createElement('span');
      field.className = 'field-label';
      field.textContent = cols[i]!;
      field.setAttribute('aria-hidden', 'true');
      td.append(field, value instanceof Node ? value : String(value));
    });
  }
  replaceContent(root, t);
}
function date(s: string) {
  return new Date(s).toLocaleString('zh-CN', { hour12: false });
}
function updateSample(value: string) {
  const sample = el<HTMLTimeElement>('sample');
  sample.dateTime = value;
  sample.textContent = '更新于 ' + date(value);
}
function stacked(primary: string, secondary: string) {
  const cell = document.createElement('span');
  cell.className = 'stacked-cell';
  const label = document.createElement('span');
  label.textContent = primary;
  const sub = document.createElement('small');
  sub.textContent = secondary;
  cell.append(label, sub);
  return cell;
}
function badge(text: string, tone: string) {
  const node = document.createElement('span');
  node.className = 'badge state-badge ' + tone;
  node.textContent = text;
  return node;
}
function roomStatus(r: Overview['Rooms'][number]) {
  const [label, tone] = r.SaveFailed
    ? ['等待保存', 'warning']
    : r.Closed
      ? ['暂停加入', 'neutral']
      : r.Locked
        ? ['需要密码', 'warning']
        : ['开放', 'good'];
  return badge(label, tone);
}
function roomList(rooms: Overview['Rooms']) {
  const root = el('rooms');
  if (!rooms.length) {
    emptyState(root, '当前没有运行中的房间');
    return;
  }
  root.className = '';
  const list = document.createElement('ul');
  list.className = 'room-list';
  for (const room of rooms) {
    const name = room.Code || room.ID;
    const item = document.createElement('li');
    const heading = document.createElement('div');
    heading.className = 'room-heading';
    heading.append(stacked(name, room.Code ? '临时房间' : '持久世界'), roomStatus(room));
    const controls = document.createElement('div');
    controls.className = 'room-controls';
    const load = document.createElement('div');
    load.className = 'room-load';
    const count = document.createElement('span');
    count.textContent = '在线 ' + room.Count + ' / ' + room.Max;
    const bar = document.createElement('progress');
    bar.value = room.Count;
    bar.max = Math.max(1, room.Max);
    bar.setAttribute('aria-label', name + '房间在线人数');
    load.append(count, bar);
    controls.append(load);
    if (room.Code)
      controls.append(
        button(
          room.Closed ? '恢复加入' : '暂停加入',
          () => action('admission', room.ID, !room.Closed),
          room.ID,
        ),
      );
    item.append(heading, controls);
    list.append(item);
  }
  replaceContent(root, list);
}
async function action(path: string, target: string, closed?: boolean) {
  const key = JSON.stringify([path, target, closed]);
  let id = operations.get(key);
  if (!id) {
    const b = crypto.getRandomValues(new Uint8Array(16));
    const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    id = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
    operations.set(key, id);
  }
  await api(path, { id, target, closed });
  operations.delete(key);
  await refresh();
  message(path === 'backup' ? '备份已保存' : closed ? '已暂停新玩家加入' : '已恢复加入');
}
function overview(d: Overview) {
  el('online').textContent = String(d.Online);
  el('roomsCount').textContent = String(d.Rooms.length);
  el('saveCount').textContent = String(d.Worlds.length);
  if (changed('rooms', d.Rooms)) roomList(d.Rooms);
  if (changed('saves', d.Worlds))
    table(
      'saves',
      ['世界', '世界时间 / 种子', '存档版本 / 序号', '玩家存档', '操作'],
      d.Worlds.map((w) => [
        stacked(w.ID, w.Kind === 'persistent' ? '持久世界' : '临时世界'),
        stacked(Math.floor(w.Clock) + ' 秒', '种子 ' + w.Seed),
        'v' + w.Version + ' / ' + w.Sequence,
        w.Players,
        w.Kind === 'persistent' ? button('创建备份', () => action('backup', w.ID), w.ID) : '—',
      ]),
      '尚未写入联机存档',
    );
  if (changed('backups', d.Backups))
    table(
      'backups',
      ['创建时间', '来源世界', '保存序号', '备份编号', 'SHA-256'],
      d.Backups.map((b) => [date(b.Created), b.World, b.Sequence, b.ID, b.Digest]),
      '尚无世界备份',
    );
  updateSample(d.Sample);
}
async function refresh() {
  if (view === 'trace') return trace.refresh();
  if (view !== 'world') return;
  const seq = ++generation;
  try {
    const data = await api<Overview>('overview');
    if (seq !== generation) return;
    overview(data);
    message('');
  } catch (e) {
    if (seq === generation && csrf) message('刷新失败，页面保留上次数据。' + errorText(e));
  }
}
const trace = new TraceWorkspace(api, updateSample);
const roster = new AiRoster(el('ai-roster'), api);
const prompts = new AiSharedPrompts(el('prompt-library'), api);
const providers = new AiProviders(el('model-providers'), api);
const speech = new AzureSpeech(el('azure-speech'), api);

function initialView(): keyof typeof views {
  const params = new URLSearchParams(location.search);
  const requested = params.get('view');
  if (requested === 'ai' && params.get('tab') === 'prompt') return 'prompts';
  return requested === 'ai' ||
    requested === 'trace' ||
    requested === 'prompts' ||
    requested === 'models' ||
    requested === 'speech'
    ? requested
    : 'world';
}

function navigate(v: keyof typeof views) {
  generation++;
  view = v;
  el('world').hidden = v !== 'world';
  el('trace').hidden = v !== 'trace';
  el('ai').hidden = v !== 'ai';
  el('ai-roster').hidden = v !== 'ai';
  el('prompt-library').hidden = v !== 'prompts';
  el('model-providers').hidden = v !== 'models';
  el('azure-speech').hidden = v !== 'speech';
  el('heading-tools').hidden = v !== 'world' && v !== 'trace';
  el('workspace').dataset.view = v;
  el('sample').textContent = '';
  el('title').textContent = views[v].title;
  el('view-description').textContent = views[v].description;
  document.querySelectorAll<HTMLButtonElement>('.topbar nav button').forEach((b) => {
    if (b.dataset.view === v) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  const url = new URL(location.href);
  url.searchParams.delete('tab');
  if (v === 'world') url.searchParams.delete('view');
  else url.searchParams.set('view', v);
  if (v !== 'trace') {
    url.searchParams.delete('call');
    trace.leave();
  }
  history.replaceState(null, '', url);
  message('');
  if (v === 'trace') trace.enter(url.searchParams.get('call'));
  else if (v === 'ai') void roster.enter();
  else if (v === 'prompts') void prompts.enter();
  else if (v === 'models') void providers.enter();
  else if (v === 'speech') void speech.enter();
  if (v !== 'ai') roster.leave();
  if (v !== 'prompts') prompts.leave();
  if (v !== 'models') providers.leave();
  if (v !== 'speech') speech.leave();
  void refresh();
}
el('manage-ai-prompts').onclick = () => navigate('prompts');
el('manage-ai-models').onclick = () => navigate('models');
document.querySelectorAll<HTMLButtonElement>('.topbar nav button').forEach((b) => {
  b.onclick = () => navigate(b.dataset.view as keyof typeof views);
});

el('refresh').onclick = () => void refresh();
el('logout').onclick = async () => {
  try {
    await api('logout', {});
    auth('');
    message('');
    el('login-title').focus();
  } catch (e) {
    message(errorText(e));
  }
};
login.onsubmit = async (e) => {
  e.preventDefault();
  if (loginSubmit.disabled) return;
  const data = new FormData(login);
  message('');
  loginSubmit.disabled = true;
  el('login-label').textContent = '正在登录…';
  try {
    const r = await api<{ csrf: string }>('login', Object.fromEntries(data));
    csrf = r.csrf;
    auth(String(data.get('user')));
    login.reset();
    navigate(initialView());
    el('title').focus();
  } catch (e) {
    message(errorText(e));
  } finally {
    loginSubmit.disabled = false;
    el('login-label').textContent = '登录';
  }
};
api<{ csrf: string; user: string }>('session')
  .then((s) => {
    csrf = s.csrf;
    auth(s.user);
    navigate(initialView());
  })
  .catch((e) => {
    auth('');
    if (!(e instanceof Error && e.cause === 401)) message(errorText(e));
  })
  .finally(() => {
    loginSubmit.disabled = false;
  });
setInterval(() => {
  if (csrf && view !== 'ai' && !busy && !document.hidden) void refresh();
}, 5000);
