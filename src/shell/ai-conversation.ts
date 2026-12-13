import { Vector3 } from 'three';
import type { OpenWorld } from '@/modes/open-world';
import { ConversationLog, type ConversationMessage } from './ai-conversation-log';
import './ai-conversation.css';
export type { ConversationNotice } from './ai-conversation-log';

export function publishAiConversation(social: unknown) {
  window.dispatchEvent(new CustomEvent('miralan:conversation-feed', { detail: social }));
}

export function mountAiConversation(game?: OpenWorld, canvas?: HTMLCanvasElement, embedded = false) {
  const lifetime = new AbortController();
  const log = new ConversationLog();
  const panel = document.createElement('details');
  panel.className = 'ai-conversations';
  panel.hidden = true;
  panel.innerHTML =
    '<summary>伙伴交流 <span></span></summary><div class="ai-conversations-body"><p>伙伴之间的见闻与约定</p><ol aria-label="AI 交流记录"></ol></div>';
  // The parent owns the accessible log while viewing an inert AI frame.
  if (!embedded) document.body.append(panel);
  const list = panel.querySelector('ol')!;
  const bubbles = new Map<string, { element: HTMLElement; message: ConversationMessage; until: number }>();
  const point = new Vector3();
  const reasons: Record<string, string> = {
    resolved: '已结束',
    declined: '已结束',
    no_reply: '继续各自行动',
    model_failure: '暂时无法回复',
    turn_limit: '交流告一段落',
    expired: '交流告一段落',
    unavailable: '伙伴已离开',
    rate_limited: '继续各自行动',
  };
  function render() {
    panel.hidden = log.threads.size === 0;
    panel.querySelector('summary span')!.textContent = String(
      [...log.threads.values()].reduce((n, t) => n + t.messages.length, 0),
    );
    list.replaceChildren();
    for (const t of log.threads.values()) {
      const item = document.createElement('li');
      const state = document.createElement('small');
      state.textContent = t.closed ? (reasons[t.reason ?? ''] ?? '已结束') : '交流中';
      item.append(state);
      for (const m of t.messages) {
        const heading = document.createElement('strong');
        heading.textContent = `${m.name} → ${m.recipientName}`;
        const text = document.createElement('p');
        text.textContent = m.text;
        item.append(heading, text);
      }
      list.append(item);
    }
  }
  window.addEventListener(
    'miralan:conversation-feed',
    (event) => {
      for (const m of log.merge((event as CustomEvent).detail)) {
        if (!game || !canvas || Date.now() - m.at > 12000) continue;
        bubbles.get(m.sender)?.element.remove();
        const element = document.createElement('div');
        element.className = 'ai-speech-bubble';
        const name = document.createElement('strong');
        name.textContent = m.name;
        const text = document.createElement('span');
        text.textContent = m.text;
        element.append(name, text);
        document.body.append(element);
        bubbles.set(m.sender, { element, message: m, until: performance.now() + 9000 });
      }
      render();
    },
    { signal: lifetime.signal },
  );
  // A low-rate projection keeps these labels inexpensive even with four clients.
  const timer = window.setInterval(() => {
    if (!game || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    for (const [id, b] of bubbles) {
      if (performance.now() > b.until) {
        b.element.remove();
        bubbles.delete(id);
        continue;
      }
      const own = game.net?.me === b.message.peer;
      const peer = own
        ? game.ctx.player.position
        : game.net?.visiblePeers?.().find((p) => p.id === b.message.peer);
      b.element.hidden = !peer || document.hidden || rect.width < 10 || !!canvas.closest('[inert]');
      if (!peer || b.element.hidden) continue;
      point.set(peer.x, peer.y + 2.2, peer.z).project(game.ctx.renderer.camera);
      b.element.hidden = point.z < -1 || point.z > 1 || Math.abs(point.x) > 1 || Math.abs(point.y) > 1;
      b.element.style.left = `${rect.left + ((point.x + 1) * rect.width) / 2}px`;
      b.element.style.top = `${rect.top + ((1 - point.y) * rect.height) / 2}px`;
    }
  }, 100);
  panel.addEventListener('pointerdown', () => game?.ctx.input.exitLock());
  panel.addEventListener('keydown', (event) => event.stopPropagation());
  window.addEventListener(
    'pagehide',
    () => {
      lifetime.abort();
      clearInterval(timer);
      panel.remove();
      for (const b of bubbles.values()) b.element.remove();
    },
    { once: true },
  );
}
