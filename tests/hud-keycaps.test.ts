import { expect, it } from 'vitest';
import { keycaps } from '@/shell/hud';

it('draws the key that starts a prompt as a keycap, on every line', () => {
  expect(keycaps('E 采集浆果\nF 打听附近村况')).toBe('<kbd>E</kbd> 采集浆果\n<kbd>F</kbd> 打听附近村况');
  expect(keycaps('E · 进入墨境「潮声」')).toBe('<kbd>E</kbd> 进入墨境「潮声」');
  expect(keycaps('按住 E 修复祭坛')).toBe('按住 <kbd>E</kbd> 修复祭坛');
});

it('leaves other words alone and never lets a name become markup', () => {
  expect(keycaps('AI 玩家')).toBe('AI 玩家');
  expect(keycaps('E 与 <b>旅人</b> 交谈')).toBe('<kbd>E</kbd> 与 &lt;b&gt;旅人&lt;/b&gt; 交谈');
});
