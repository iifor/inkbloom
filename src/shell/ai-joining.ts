/** Lives outside the invitation dialog so returning to play keeps progress visible. */
export function mountAiJoining() {
  const root = document.createElement('aside');
  root.className = 'ai-joining';
  root.setAttribute('aria-label', 'AI 玩家加入状态');
  root.setAttribute('aria-live', 'polite');
  document.body.append(root);
  type Entry = { card: HTMLElement; title: HTMLElement; detail: HTMLElement; timer: ReturnType<typeof setTimeout> };
  const entries = new Map<string, Entry>();
  function remove(id: string) {
    const entry = entries.get(id);
    if (!entry) return;
    clearTimeout(entry.timer); entry.card.remove(); entries.delete(id);
  }
  function update(id: string, text: string, phase: 'joining' | 'ready' | 'error' = 'joining') {
    const entry = entries.get(id);
    if (!entry) return;
    entry.card.dataset.phase = phase;
    entry.card.setAttribute('aria-busy', String(phase === 'joining'));
    entry.detail.textContent = text;
    if (phase !== 'joining') {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => remove(id), phase === 'ready' ? 4500 : 12000);
    }
  }
  function start(id: string, name: string) {
    remove(id);
    const card = document.createElement('div'); card.className = 'ai-joining-card';
    const emblem = document.createElement('span'); emblem.className = 'ai-joining-emblem';
    emblem.setAttribute('aria-hidden', 'true');
    const copy = document.createElement('div');
    const title = document.createElement('strong'); title.textContent = `${name} · AI 伙伴`;
    const detail = document.createElement('span');
    copy.append(title, detail); card.append(emblem, copy); root.append(card);
    entries.set(id, { card, title, detail, timer: setTimeout(() => {
      update(id, '加入耗时较长，可在邀请菜单查看或重新邀请', 'error');
    }, 90000) });
    update(id, '正在加入你的世界…');
  }
  return { start, update, remove, dispose() {
    for (const id of entries.keys()) remove(id);
    root.remove();
  } };
}
