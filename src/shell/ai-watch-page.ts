import type { KeyValue } from '@/world/store';
import { mountAiLobby } from './ai-lobby';
import { mountAiConversation } from './ai-conversation';
import { authorizeAiWatch } from './ai-watch-session';

/** The watch page has no human game loop or player save. AI cameras fill the page. */
export function mountAiWatchPage(kv: KeyValue, room: string | undefined, exit: () => void) {
  document.documentElement.classList.add('ai-watch-page');
  document.title = '观战 AI · 弥澜';
  const root = document.createElement('section');
  document.body.append(root);
  mountAiConversation();
  const lobby = mountAiLobby(root, room, {
    mode: 'watch',
    exit,
    authorize: (party, signal) => authorizeAiWatch(party, kv, signal),
    notify: () => {},
    onMode: (mode) => {
      if (mode === 'ai') document.querySelector<HTMLSelectElement>('.ai-game-switcher select')?.focus();
    },
  });
  lobby.show();
}
