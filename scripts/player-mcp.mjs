import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'inkbloom-player', version: '1.0.0' });
const base = new URL(process.env.INKBLOOM_GAME_URL || 'http://127.0.0.1:5190/');
const chrome =
  process.env.INKBLOOM_CHROME ||
  [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].find(existsSync);
let browser, context, page;
const text = (value) => ({ type: 'text', text: JSON.stringify(value) });
let busy = false;
function tool(name, description, inputSchema, run) {
  server.registerTool(name, { description, inputSchema }, async (args) => {
    if (busy) return { isError: true, content: [text('上次操作仍在进行')] };
    busy = true;
    try {
      return { content: await run(args) };
    } finally {
      busy = false;
    }
  });
}
async function observation() {
  if (!page) throw Error('请先加入联机世界');
  const state = await page.evaluate(() => window.inkPlayer.observe());
  return [text(state)];
}
tool(
  'join_room',
  '作为独立玩家加入。省略房间号进入持久世界。',
  {
    nickname: z.string().trim().min(1).max(12),
    room: z
      .string()
      .regex(/^[a-f0-9]{6}$/i)
      .optional(),
  },
  async ({ nickname, room }) => {
    if (page) throw Error('请先离开当前世界');
    if (!browser?.isConnected()) {
      browser = await chromium.launch({
        executablePath: chrome,
        headless: true,
        args: ['--enable-webgl', '--enable-unsafe-swiftshader'],
      });
      context = await browser.newContext({ viewport: { width: 960, height: 540 } });
    }
    const url = new URL('/', base);
    url.searchParams.set('aiPlayer', nickname);
    const socket = new URL('/multiplayer', base);
    socket.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    if (room) url.searchParams.set('room', room.toUpperCase());
    else url.searchParams.set('server', socket.href);
    page = await context.newPage();
    try {
      await page.addInitScript(
        ({ origin, socket, room, password, roomPassword }) => {
          if (location.origin !== origin) return;
          if (password) localStorage.setItem('inkbloom:pw:' + socket, password);
          if (room && roomPassword) sessionStorage.setItem('inkbloom:room-pw:' + room, roomPassword);
        },
        {
          origin: base.origin,
          socket: socket.href,
          room: room?.toUpperCase(),
          password: process.env.INKBLOOM_PASSWORD,
          roomPassword: process.env.INKBLOOM_ROOM_PASSWORD,
        },
      );
      await page.goto(url.href, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.inkPlayer || document.querySelector('#retry,#reload'), null, {
        timeout: 90000,
      });
      if (!(await page.evaluate(() => !!window.inkPlayer)))
        throw Error(await page.locator('#overlay').innerText());
      return await observation();
    } catch (err) {
      await page.close();
      page = undefined;
      throw err;
    }
  },
);
tool('observe', '读取引擎中的可见对象、坐标、相对方位、地形采样、角色状态和可用动作。', {}, observation);
tool(
  'act',
  '按 observe.actions 中的动作名执行一次。right 向右、up 向上，单位为度。ms 为持续毫秒。',
  {
    action: z.string().max(24),
    intent: z.string().max(240).optional().describe('给观战者看的一句话行动目标'),
    right: z.number().min(-180).max(180).optional(),
    up: z.number().min(-85).max(85).optional(),
    ms: z.number().int().min(0).max(12000).optional(),
  },
  async (command) => {
    if (!page) throw Error('请先加入联机世界');
    return [text(await page.evaluate((command) => window.inkPlayer.act(command), command))];
  },
);
tool('leave_room', '离开当前世界并释放玩家席位。', {}, async () => {
  await page?.close();
  page = undefined;
  return [text('已离开')];
});
server.server.onclose = () => {
  void browser?.close();
};
await server.connect(new StdioServerTransport());
