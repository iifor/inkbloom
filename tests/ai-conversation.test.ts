import { expect, it } from 'vitest';
import { ConversationLog } from '@/shell/ai-conversation-log';
import { aiPartyUrl } from '@/shell/ai-party';

const message = {
  id: 'one',
  sender: 'a',
  name: '甲',
  recipient: 'b',
  recipientName: '乙',
  peer: 1,
  text: '沿河走吧',
  at: 100,
  end: false,
};
it('merges both participants without duplicate speech, and never reopens a closed conversation', () => {
  const log = new ConversationLog();
  expect(log.merge([{ id: 't', messages: [message] }])).toHaveLength(1);
  expect(log.merge([{ id: 't', messages: [message] }])).toHaveLength(0);
  log.merge([{ id: 't', messages: [message], closed: 200, reason: 'resolved' }]);
  log.merge([{ id: 't', messages: [message] }]);
  expect(log.threads.get('t')?.closed).toBe(200);
});
it('rejects malformed chat and bounds displayed history', () => {
  const log = new ConversationLog();
  expect(log.merge({ messages: [message] })).toEqual([]);
  expect(log.merge([{ id: 't', messages: [{ ...message, text: '字'.repeat(161) }] }])).toEqual([]);
  for (let i = 0; i < 30; i++)
    log.merge([{ id: String(i), messages: [{ ...message, id: String(i), at: i }] }]);
  expect(log.threads.size).toBe(24);
});
it('keeps invitation credentials out of the HTTP query', () => {
  const url = new URL(
    aiPartyUrl('http://localhost', { id: 'a', nickname: '甲', room: '', invitation: 'signed-grant' }),
  );
  expect(url.search).not.toContain('signed-grant');
  expect(new URLSearchParams(url.hash.slice(1)).get('invitation')).toBe('signed-grant');
});
