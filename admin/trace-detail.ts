import { parseTraceJson, traceJson } from './trace-json';

export interface TraceSummary {
  ID: string;
  Seq?: number;
  Parent: string;
  Started: string;
  Mode: string;
  Model: string;
  World: string;
  Trail: string;
  DurationMS: number;
  FirstActionMS?: number;
  HTTP: number;
  Status: string;
  Issue?: boolean;
  Applied: string;
  Stop: number | null;
  Usage: { prompt_tokens: number; completion_tokens: number } | null;
}

interface Stop {
  kind: string;
  place?: string;
  metres: number;
  onward: boolean;
}

export interface TraceDetail extends TraceSummary {
  Input: { options: Stop[]; memory: { place: string; kind: string; at: number }[] } | null;
  Prompt: string;
  Reply: string;
  Replays?: TraceSummary[];
  MoreReplays?: boolean;
}

export type DetailSection = 'summary' | 'request' | 'reply' | 'result';

export function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = '',
  className = '',
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}

export const traceLabel = (trace: TraceSummary): string =>
  trace.Trail || trace.World || (trace.Mode === '调试' ? '调试调用' : '旅行者选站');
export const callNumber = (trace: TraceSummary): string =>
  trace.Seq ? '#' + trace.Seq : trace.ID.slice(0, 8);
export const traceDate = (value: string): string =>
  new Date(value).toLocaleString('zh-CN', { hour12: false });

export function traceBadge(trace: TraceSummary): HTMLElement {
  const tone = trace.Issue ? 'warning' : ['选站通过', '决策通过'].includes(trace.Status) ? 'good' : 'neutral';
  return node(
    'span',
    trace.Issue && trace.Status === '选站通过' ? trace.Applied : trace.Status,
    'state-badge ' + tone,
  );
}

export function renderTraceFacts(t: TraceDetail): HTMLElement {
  const list = node('dl');
  const facts = [
    ['来源', [t.Mode, t.World, t.Trail].filter(Boolean).join(' · ')],
    ['模型', t.Model],
    ['总耗时', t.DurationMS + ' ms'],
    ...(t.FirstActionMS != null ? [['首个动作下发', t.FirstActionMS + ' ms']] : []),
    ['HTTP', t.HTTP ? String(t.HTTP) : '无响应'],
    [
      'Token 输入 / 输出',
      t.Usage
        ? (t.Usage.prompt_tokens ?? '未报告') + ' / ' + (t.Usage.completion_tokens ?? '未报告')
        : '未报告',
    ],
    ['时间', traceDate(t.Started)],
  ];
  for (const [key, value] of facts) {
    const item = node('div');
    item.append(node('dt', key), node('dd', value || '—'));
    list.append(item);
  }
  const header = node('div', '', 'trace-call-id');
  const id = node('code', t.Seq ? callNumber(t) + ' · ' + t.ID : t.ID);
  id.title = t.ID;
  header.append(id, traceBadge(t));
  const wrapper = node('div');
  wrapper.append(header, list);
  return wrapper;
}

const locations: Record<string, string> = {
  peaceful: '明澜家园',
  infected: '玄墨聚落',
  recovering: '旧版村庄记录 · 归属未明',
  restored: '明澜 · 祭坛已修',
  bridge: '桥',
  spawn: '起点',
  ruin: '遗迹',
  roadside: '路边',
};
const location = (kind: string, place?: string): string =>
  [locations[kind] || kind, place].filter(Boolean).join(' · ');

function block(title: string, content: Node): HTMLElement {
  const container = node('section', '', 'trace-block');
  container.append(node('h3', title), content);
  return container;
}

function codeBlock(title: string, text: string): HTMLElement {
  return block(title, node('pre', text));
}

function summary(t: TraceDetail): HTMLElement {
  const steps = node('ol', '', 'trace-steps');
  const stop = t.Stop == null ? undefined : t.Input?.options?.[t.Stop];
  const stages = [
    [
      t.Mode === 'AI 玩家' ? '读取角色观察' : '组装选站上下文',
      t.Mode === 'AI 玩家'
        ? t.Trail
        : (t.Input?.options?.length ?? 0) + ' 个候选站点 · ' + (t.Input?.memory?.length ?? 0) + ' 条见闻',
    ],
    [
      '模型请求',
      t.Prompt
        ? [t.Model, t.HTTP ? 'HTTP ' + t.HTTP : '无 HTTP 响应', t.DurationMS + ' ms 总耗时']
            .filter(Boolean)
            .join(' · ')
        : '未发起模型请求',
    ],
    ['校验回复', t.Status + (stop ? ' · ' + location(stop.kind, stop.place) : '')],
    [t.Mode === 'AI 玩家' ? '返回动作' : '处理行程', t.Applied || '未返回结果'],
  ];
  for (const [title, description] of stages) {
    const step = node('li');
    step.append(node('strong', title), node('p', description));
    steps.append(step);
  }
  return block('处理经过', steps);
}

function request(t: TraceDetail): HTMLElement {
  const container = node('div', '', 'trace-blocks');
  container.append(
    t.Input ? traceJson('结构化输入', t.Input) : codeBlock('结构化输入', '无输入记录'),
    codeBlock('系统提示词', t.Prompt || '未保存系统提示词'),
  );
  return container;
}

function result(t: TraceDetail, open: (id: string) => void): HTMLElement {
  const container = node('div', '', 'trace-blocks');
  const disposition = node('div', '', 'trace-result');
  const stop = t.Stop == null ? undefined : t.Input?.options?.[t.Stop];
  disposition.append(traceBadge(t));
  if (t.Stop != null) {
    const description = stop ? ' · ' + location(stop.kind, stop.place) : '';
    disposition.append(node('p', '候选 ' + (t.Stop + 1) + '（索引 ' + t.Stop + '）' + description));
  }
  disposition.append(node('p', t.Applied || '未记录处理结果'));
  container.append(block(t.Mode === 'AI 玩家' ? '决策结果' : '校验与行程', disposition));
  if (t.Mode === 'AI 玩家') return container;

  const links = node('div', '', 'trace-related');
  function addLink(id: string, text: string) {
    const link = node('button', text, 'btn btn-outline-secondary btn-sm');
    link.type = 'button';
    link.onclick = () => open(id);
    links.append(link);
  }
  if (t.Parent) addLink(t.Parent, '打开原调用');
  for (const replay of t.Replays ?? [])
    addLink(replay.ID, [callNumber(replay), replay.Status, traceDate(replay.Started)].join(' · '));
  if (!t.Replays?.length) links.append(node('p', '此条调用暂无后续重放。'));
  else if (t.MoreReplays) links.append(node('p', '这里显示最近 20 条直接重放。'));
  container.append(block('关联重放', links));
  return container;
}

export function renderTraceContent(
  t: TraceDetail,
  section: DetailSection,
  open: (id: string) => void,
): HTMLElement {
  switch (section) {
    case 'summary':
      return summary(t);
    case 'request':
      return request(t);
    case 'reply': {
      const value = parseTraceJson(t.Reply);
      return value
        ? traceJson('模型回复', value, t.Reply)
        : codeBlock('模型回复原文', t.Reply || '无回复内容');
    }
    case 'result':
      return result(t, open);
  }
}
