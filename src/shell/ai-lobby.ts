import { aiRequest, type AiRun } from './ai-session';
import { MAX_AI_PARTY, selectAiParty } from './ai-party';
import { mountAiViewport, type AiViewMode } from './ai-viewport';
import './ai-lobby.css';
import { mountAiJoining } from './ai-joining';
import { aiPartyStatus, type AiClientPhase } from './ai-view-selection';
import { publishAiConversation } from './ai-conversation';

type AiLobbyOptions = { notify: (text: string) => void; onMode: (mode: AiViewMode) => void } & (
  | { mode?: 'invite'; host: AiRun; token: string }
  | { mode: 'watch'; authorize: (party: AiRun[], signal: AbortSignal) => Promise<Record<string, string>>; exit: () => void }
);

export function mountAiLobby(root: HTMLElement, room: string | undefined, invitation: AiLobbyOptions) {
  const watching = invitation.mode === 'watch';
  root.classList.add('ai-lobby');
  root.innerHTML = `<header><div><h1>${watching ? '观战 AI' : '邀请 AI 玩家'}</h1><p>${watching ? '选择世界和 AI，看看他们如何探索。进入后可切换第三人称视角。' : '结伴探索，各自行动。随时看看伙伴眼中的世界。'}</p></div><div><button type="button" data-return>返回游戏</button>${watching ? '<button type="button" data-exit hidden>退出观战</button>' : ''}</div></header>
    <details open><summary>选择你的伙伴</summary><form><label>所在世界 <select aria-label="所在世界"></select></label><fieldset><legend>选择玩家（最多同时 ${MAX_AI_PARTY} 位）</legend><div class="ai-party-roster"></div></fieldset>
    <p>${watching ? 'AI 各自游玩，你可以随时切换视角。退出观战或关闭页面后结束。' : '返回游戏或切换视角，伙伴都会继续行动。关闭浏览器页面后结束。'}</p>
    <div class="ai-party-actions"><span data-selection></span><button type="button" data-reload>刷新名单</button><button type="submit" disabled>${watching ? '开始观战' : '邀请选中的 AI'}</button></div></form></details>
    <p role="status">正在加载玩家…</p><div class="ai-party-toolbar"><div class="ai-party-members" aria-label="已邀请的 AI 玩家"></div><button type="button" data-stop-all hidden>停止全部</button></div>`;
  const lifetime = new AbortController();
  const joining = mountAiJoining();
  const form = root.querySelector('form')!;
  const picker = root.querySelector('details')!;
  const world = root.querySelector('select')!;
  const roster = root.querySelector<HTMLElement>('.ai-party-roster')!;
  const status = root.querySelector<HTMLElement>('[role="status"]')!;
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
  const reload = form.querySelector<HTMLButtonElement>('[data-reload]')!;
  const stopAll = root.querySelector<HTMLButtonElement>('[data-stop-all]')!;
  const members = root.querySelector<HTMLElement>('.ai-party-members')!;
  const viewport = mountAiViewport(invitation.onMode, show, watching ? { exit: invitation.exit } : undefined);
  type Run = { profile: AiRun; frame: HTMLIFrameElement; label: HTMLElement; controls: HTMLElement; phase: AiClientPhase };
  const running = new Map<string, Run>();
  let profiles: AiRun[] = [];
  let inviting = false;

  function updateViews() {
    world.disabled = room !== undefined || running.size > 0 || inviting;
    stopAll.hidden = running.size === 0;
    const phases = [...running.values()].map(run => run.phase);
    const summary = aiPartyStatus(phases);
    if (watching) {
      const resume = root.querySelector<HTMLButtonElement>('[data-return]')!;
      resume.textContent = running.size ? '继续观战' : '返回游戏';
      resume.disabled = running.size > 0 && phases.every(phase => phase === 'error');
      root.querySelector<HTMLButtonElement>('[data-exit]')!.hidden = !running.size;
      status.textContent = running.size ? summary + (resume.disabled ? ' · 移出后可重新选择' : '') : '选择要观看的 AI，开始后自动进入全屏游戏画面。';
      return;
    }
    status.textContent = running.size
      ? summary
      : '选择伙伴加入当前世界。邀请后继续游玩，在游戏内切换视角。';
  }
  function drawRoster() {
    roster.replaceChildren();
    const entries = profiles.filter(profile => profile.room === world.value);
    let checked = 0;
    for (const profile of entries) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox'; input.name = 'player'; input.value = profile.id;
      input.disabled = running.has(profile.id);
      input.checked = !input.disabled && checked++ < Math.min(2, MAX_AI_PARTY - running.size);
      const avatar = document.createElement('span'); avatar.className = 'ai-party-avatar'; avatar.textContent = profile.nickname.slice(0, 1);
      const info = document.createElement('span');
      const name = document.createElement('strong'); name.textContent = profile.nickname;
      const detail = document.createElement('small');
      detail.dataset.profile = profile.id;
      detail.textContent = running.get(profile.id)?.label.textContent ?? '准备好出发';
      info.append(name, detail); label.append(input, avatar, info);
      roster.append(label);
    }
    updateSelection();
    if (!entries.length) {
      const empty = document.createElement('p'); empty.className = 'ai-party-empty';
      empty.textContent = '暂无可邀请的 AI 玩家。请确认后台玩家已启用，然后刷新名单。'; roster.append(empty);
    }
  }
  function updateSelection() {
    const count = roster.querySelectorAll('input:checked:not(:disabled)').length;
    form.querySelector('[data-selection]')!.textContent = `已选 ${count} 位 · 还可加入 ${MAX_AI_PARTY - running.size} 位`;
    submit.disabled = count === 0 || count + running.size > MAX_AI_PARTY;
  }
  roster.onchange = updateSelection;
  async function load() {
    reload.disabled = true; submit.disabled = true;
    status.classList.add('inkling-busy');
    status.textContent = '正在同步 AI 玩家名单…';
    const selectedWorld = world.value;
    try {
      profiles = await aiRequest<AiRun[]>('profiles', lifetime.signal);
      if (room !== undefined) profiles = profiles.map(profile => ({ ...profile, room }));
      world.replaceChildren();
      const worlds = new Set(profiles.map(profile => profile.room));
      worlds.add(room ?? selectedWorld);
      if (running.size) worlds.add(selectedWorld);
      for (const code of worlds) world.add(new Option(code ? `房间 ${code}` : '持久世界', code));
      if (worlds.has(selectedWorld)) world.value = selectedWorld;
      updateViews(); drawRoster();
    } catch (error) { status.textContent = error instanceof Error ? error.message : String(error); }
    finally {
      status.classList.remove('inkling-busy');
      reload.disabled = false;
    }
  }
  function stop(id: string) {
    const run = running.get(id);
    if (!run) return;
    joining.remove(id);
    viewport.remove(id); run.controls.remove(); running.delete(id);
    if (!running.size) { picker.open = true; if (watching && !lifetime.signal.aborted) show(); }
    updateViews(); drawRoster();
  }
  function show() {
    root.classList.remove('is-collapsed'); root.inert = false;
    root.removeAttribute('aria-hidden');
    viewport.picker(true);
    updateViews();
    root.querySelector<HTMLButtonElement>('[data-return]')!.focus();
    void load();
  }
  function hide() {
    if (watching && ![...running.values()].some(run => run.phase !== 'error')) return;
    root.classList.add('is-collapsed'); root.inert = true;
    root.setAttribute('aria-hidden', 'true');
    viewport.picker(false);
    updateViews();
  }
  root.querySelector<HTMLButtonElement>('[data-return]')!.onclick = () => {
    if (watching && !running.size) invitation.exit(); else hide();
  };
  root.querySelector<HTMLButtonElement>('[data-exit]')?.addEventListener('click', () => { if (watching) invitation.exit(); });
  world.onchange = () => { updateViews(); drawRoster(); };
  reload.onclick = () => void load();
  stopAll.onclick = () => { for (const id of [...running.keys()]) stop(id); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (inviting) return;
    inviting = true; submit.disabled = true; world.disabled = true; reload.disabled = true;
    try {
      const ids = new FormData(form).getAll('player').map(String);
      const party = selectAiParty(profiles, ids);
      if (party.length + running.size > MAX_AI_PARTY) throw Error(`最多同时运行 ${MAX_AI_PARTY} 位 AI`);
      const leader = watching ? undefined : invitation.host;
      if (party.some(profile => running.has(profile.id) || profile.room !== (leader?.room ?? world.value))) throw Error('请选择尚未加入同一世界的 AI');
      status.textContent = watching ? '正在准备观战…' : '正在邀请伙伴…';
      const grants = watching ? await invitation.authorize(party, lifetime.signal)
        : await aiRequest<Record<string, string>>('invite', lifetime.signal, {
          token: invitation.token, name: invitation.host.nickname, room: invitation.host.room, profiles: ids,
        });
      lifetime.signal.throwIfAborted();
      for (const profile of party) {
        profile.invitation = grants[profile.id];
        const name = document.createElement('strong'); name.textContent = profile.nickname;
        const label = document.createElement('span'); label.textContent = '正在进入世界';
        const controls = document.createElement('div'); controls.className = 'ai-party-member';
        const remove = document.createElement('button'); remove.textContent = '移出';
        remove.setAttribute('aria-label', `移出 ${profile.nickname}`); remove.onclick = () => stop(profile.id);
        controls.append(name, label, remove); members.append(controls);
        const frame = viewport.add(profile, leader);
        running.set(profile.id, { profile, frame, label, controls, phase: 'joining' });
        joining.start(profile.id, profile.nickname);
      }
      picker.open = false; updateViews(); drawRoster();
      hide();
    } catch (error) { status.textContent = error instanceof Error ? error.message : String(error); }
    finally { inviting = false; world.disabled = room !== undefined || running.size > 0; reload.disabled = false; updateSelection(); }
  };
  const notified = new Set<string>();
  window.addEventListener('message', event => {
    if (event.origin !== location.origin) return;
    const run = [...running.values()].find(run => run.frame.contentWindow === event.source);
    if (!run) return;
    if (event.data?.type === 'miralan:ai-conversation') {
      publishAiConversation(event.data.social);
      if (!Array.isArray(event.data.social)) return;
      for (const thread of event.data.social) {
        const last = Array.isArray(thread?.messages) && thread.messages.at(-1);
        if (!last || thread.closed || last.sender !== run.profile.id || typeof last.id !== 'string' || notified.has(last.id)) continue;
        notified.add(last.id);
        if (notified.size > 96) notified.delete(notified.values().next().value!);
        // The message itself stays on the authenticated decision channel.
        running.get(last.recipient)?.frame.contentWindow?.postMessage({type:'miralan:ai-inbox'},location.origin);
      }
      return;
    }
    if (event.data?.type !== 'miralan:ai-status') return;
    if (event.data.status === 'stopped') stop(run.profile.id);
    else if (typeof event.data.status === 'string') {
      const text = event.data.status.slice(0, 120);
      run.phase = event.data.phase === 'waiting' ? 'waiting'
        : event.data.phase === 'error' || text.startsWith('已停止') ? 'error'
        : event.data.phase === 'ready' || text.startsWith('正在游玩') ? 'ready' : 'joining';
      viewport.status(run.profile.id, run.phase);
      if (text.startsWith('正在游玩'))
        joining.update(run.profile.id, watching ? '已进入世界，正在自主探索' : text.includes('暂未能') ? '已加入世界 · 暂未能与你集合' : '已加入世界，与你一起探索', 'ready');
      else if (run.phase === 'error') joining.update(run.profile.id, text, 'error');
      else if (run.phase === 'waiting') joining.remove(run.profile.id);
      else joining.update(run.profile.id, text);
      if (run.label.textContent !== text) invitation.notify(`${run.profile.nickname}：${text}`);
      run.label.textContent = text;
      for (const detail of roster.querySelectorAll<HTMLElement>('small[data-profile]')) {
        if (detail.dataset.profile === run.profile.id) detail.textContent = text;
      }
      updateViews();
    }
  }, { signal: lifetime.signal });
  root.addEventListener('keydown', event => {
    if (event.code === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!watching || running.size) hide(); }
  }, { signal: lifetime.signal });
  window.addEventListener('pagehide', () => { lifetime.abort(); stopAll.click(); joining.dispose(); viewport.dispose(); }, { once: true });
  return { show, hide, watch() {
    if (!running.size) return false;
    if (viewport.watch()) { root.classList.add('is-collapsed'); root.inert = true; root.setAttribute('aria-hidden', 'true'); }
    else show();
    return true;
  } };
}
