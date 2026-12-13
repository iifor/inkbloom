import type { AiRun } from './ai-session';
import { aiPartyUrl } from './ai-party';
import { canViewAi, nextAiView, resolveAiView, type AiClientPhase } from './ai-view-selection';

export type AiViewMode = 'player' | 'ai' | 'invite';

/** AI clients stay alive; only the selected camera occupies the game viewport. */
export function mountAiViewport(onMode: (mode: AiViewMode) => void, invite: () => void,
  watch?: { exit: () => void }) {
  const lifetime = new AbortController();
  const views = document.createElement('section');
  views.className = 'ai-game-views is-background';
  views.setAttribute('aria-label', 'AI 玩家游戏画面');
  const dock = document.createElement('nav');
  dock.className = 'ai-game-switcher';
  dock.setAttribute('aria-label', '游戏内视角切换');
  dock.innerHTML = `<label>${watch ? '观战' : '视角'} <select aria-label="游戏视角">${watch ? '' : '<option value="">我的角色</option>'}</select></label>
    <button type="button" data-self hidden>${watch ? '退出观战' : '回到自己'}</button><button type="button" data-invite>${watch ? '管理 AI' : '邀请 AI'}</button>
    <small>F6 切换视角 · Esc ${watch ? '管理 AI' : '回到自己'}</small>`;
  dock.hidden = true;
  document.body.append(views, dock);
  const placeReadout = () => {
    const bounds = dock.getBoundingClientRect();
    // Allow the switcher to wrap without covering the player's name or health.
    views.style.setProperty('--dock-offset', bounds.left < 342 ? `${bounds.bottom + 8}px` : '12px');
  };
  const dockResize = new ResizeObserver(placeReadout);
  dockResize.observe(dock);
  window.addEventListener('resize', placeReadout, { signal: lifetime.signal });
  const select = dock.querySelector('select')!;
  const self = dock.querySelector<HTMLButtonElement>('[data-self]')!;
  const clients = new Map<string, { frame: HTMLIFrameElement; host: HTMLElement; option: HTMLOptionElement; profile: AiRun; phase: AiClientPhase }>();
  const choices = () => [...clients].map(([id, client]) => ({ id, phase: client.phase }));
  let active = '';
  let picker = true;

  function render() {
    const watching = !picker && active !== '';
    views.classList.toggle('is-background', !watching);
    views.setAttribute('aria-hidden', String(!watching));
    dock.hidden = picker || clients.size === 0;
    self.hidden = !watching;
    select.value = active;
    for (const [id, client] of clients) {
      const selected = watching && active === id;
      client.host.hidden = !selected;
      client.frame.classList.toggle('is-unwatched', !selected);
      client.frame.setAttribute('aria-hidden', String(!selected));
      client.frame.contentWindow?.postMessage({ type: 'miralan:ai-view', active: selected }, location.origin);
    }
  }

  function choose(id = '') {
    active = resolveAiView(id, choices(), !!watch);
    render();
    onMode(picker || watch && !active ? 'invite' : active ? 'ai' : 'player');
  }
  select.onchange = () => choose(select.value);
  self.onclick = () => watch ? watch.exit() : choose();
  dock.querySelector<HTMLButtonElement>('[data-invite]')!.onclick = invite;
  window.addEventListener('keydown', event => {
    if (picker || !clients.size || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.code !== 'F6' && !(event.code === 'Escape' && (active || watch))) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.code === 'Escape') { if (watch) invite(); else choose(); }
    else choose(nextAiView(active, choices(), !!watch));
  }, { capture: true, signal: lifetime.signal });

  return {
    add(profile: AiRun, leader?: AiRun) {
      const frame = document.createElement('iframe');
      frame.title = `${profile.nickname} 的游戏视角`;
      // Only the sibling readout accepts scrolling. Never forward input to the AI.
      frame.inert = true;
      frame.tabIndex = -1;
      const host = document.createElement('div');
      host.className = 'ai-watch-host ai-embedded';
      frame.allow = 'autoplay; fullscreen';
      frame.className = 'is-unwatched';
      frame.src = aiPartyUrl(location.origin, profile, leader);
      const option = new Option(`${profile.nickname} · 加入中`, profile.id);
      option.disabled = !watch;
      clients.set(profile.id, { frame, host, option, profile, phase: 'joining' });
      select.add(option); views.append(frame, host);
      frame.addEventListener('load', render, { signal: lifetime.signal });
      render();
      return frame;
    },
    status(id: string, phase: AiClientPhase) {
      const client = clients.get(id);
      if (!client) return;
      client.phase = phase;
      client.option.disabled = !canViewAi(phase, !!watch);
      const suffix = { ready: '', error: ' · 已停止', waiting: ' · 等待重试', joining: ' · 加入中' };
      client.option.textContent = client.profile.nickname + suffix[phase];
      if (resolveAiView(active, choices(), !!watch) !== active) choose(active);
      else render();
      if (watch && !active && !picker) invite();
    },
    remove(id: string) {
      const client = clients.get(id);
      if (!client) return;
      client.frame.src = 'about:blank'; client.frame.remove(); client.host.remove(); client.option.remove(); clients.delete(id);
      if (active === id) choose();
      else render();
    },
    picker(open: boolean) {
      picker = open;
      choose(active);
    },
    watch() {
      const id = choices().find(client => client.phase === 'ready')?.id ?? choices().find(client => client.phase === 'waiting')?.id;
      if (!id) return false;
      picker = false;
      choose(id);
      return true;
    },
    dispose() {
      lifetime.abort();
      dockResize.disconnect();
      views.remove(); dock.remove(); clients.clear();
    },
  };
}
