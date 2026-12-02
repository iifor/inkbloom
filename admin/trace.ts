import './trace.css';
import {
  callNumber,
  node,
  renderTraceContent,
  renderTraceFacts,
  traceBadge,
  traceDate,
  traceLabel,
  type DetailSection,
  type TraceDetail,
  type TraceSummary,
} from './trace-detail';

type Request = <T>(path: string, body?: unknown, headers?: (headers: Headers) => void) => Promise<T>;
const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class TraceWorkspace {
  private active = false;
  private listVersion = 0;
  private detailVersion = 0;
  private pending: string | null = null;
  private cursors = [''];
  private next = '';
  private rows: TraceSummary[] = [];
  private selected = '';
  private detail: TraceDetail | null = null;
  private layout: 'timeline' | 'tree' = 'timeline';
  private replaying = false;
  private searchTimer?: number;

  constructor(
    private readonly api: Request,
    private readonly updated: (value: string) => void,
  ) {
    get('trace-timeline').onclick = () => this.setLayout('timeline');
    get('trace-tree').onclick = () => this.setLayout('tree');
    get('mode').onchange = () => this.filtersChanged();
    get('trace-issues').onchange = () => this.filtersChanged();
    get('trace-query').oninput = () => this.filtersChanged(250);
    get('trace-query').onkeydown = (event) => {
      if (event.key === 'Enter') this.filtersChanged();
    };
    get('trace-clear').onclick = () => {
      get<HTMLInputElement>('trace-query').value = '';
      get<HTMLSelectElement>('mode').value = '';
      get<HTMLInputElement>('trace-issues').checked = false;
      this.filtersChanged();
    };
    get('older').onclick = () => {
      if (this.next) this.page([...this.cursors, this.next]);
    };
    get('newer').onclick = () => {
      if (this.cursors.length > 1) this.page(this.cursors.slice(0, -1));
    };
    get('trace-link').onclick = () => void this.copyLink();
    get('replay').onclick = () => void this.replay();
    document.querySelectorAll<HTMLButtonElement>('.trace-tabs button').forEach((button) => {
      button.onclick = () => this.renderSection(button.dataset.section as DetailSection);
    });
  }

  enter(deepLink: string | null) {
    this.active = true;
    if (deepLink && deepLink !== this.detail?.ID) void this.open(deepLink);
    else if (!this.selected) this.detailStatus('选择一条调用查看详情。');
    else if (!deepLink) this.setCallLocation(this.selected);
  }

  leave(reset = false) {
    this.active = false;
    this.listVersion++;
    this.detailVersion++;
    this.pending = null;
    window.clearTimeout(this.searchTimer);
    if (!this.detail) this.selected = '';
    if (reset) {
      this.selected = '';
      this.detail = null;
      this.cursors = [''];
      this.next = '';
      this.rows = [];
      get('calls').replaceChildren();
      get('trace-record').hidden = true;
      get('trace-actions').hidden = true;
      get('trace-detail-title').textContent = '调用详情';
      this.detailStatus('');
    }
  }

  private filtersChanged(delay = 0) {
    get('trace-clear').hidden = !(
      get<HTMLInputElement>('trace-query').value.trim() ||
      get<HTMLSelectElement>('mode').value ||
      get<HTMLInputElement>('trace-issues').checked
    );
    window.clearTimeout(this.searchTimer);
    this.listVersion++;
    this.pending = null;
    this.searchTimer = window.setTimeout(() => this.page(['']), delay);
  }

  private page(cursors: string[]) {
    this.cursors = cursors;
    this.next = '';
    get<HTMLButtonElement>('older').disabled = true;
    get<HTMLButtonElement>('newer').disabled = true;
    get('calls').scrollTop = 0;
    void this.refresh();
  }

  async refresh(): Promise<void> {
    if (!this.active) return;
    const query = new URLSearchParams({
      mode: get<HTMLSelectElement>('mode').value,
      before: this.cursors.at(-1)!,
      q: get<HTMLInputElement>('trace-query').value.trim(),
      issues: get<HTMLInputElement>('trace-issues').checked ? '1' : '',
    }).toString();
    if (this.pending === query) return;
    this.pending = query;
    const version = ++this.listVersion;
    const status = get('trace-list-status');
    if (!this.rows.length) status.textContent = '正在读取调用…';
    get('calls').setAttribute('aria-busy', 'true');
    try {
      let next = '';
      const rows = await this.api<TraceSummary[]>('traces?' + query, undefined, (headers) => {
        next = headers.get('X-Next-Cursor') ?? '';
      });
      if (version !== this.listVersion) return;
      this.next = next;
      get<HTMLButtonElement>('older').disabled = !next;
      get<HTMLButtonElement>('newer').disabled = this.cursors.length <= 1;
      get('page-number').textContent = '第 ' + this.cursors.length + ' 页';
      status.textContent = rows.length ? '' : '暂无符合条件的调用记录。';
      if (JSON.stringify(this.rows) !== JSON.stringify(rows)) {
        this.rows = rows;
        this.renderList();
      }
      this.updated(new Date().toISOString());
      if (!this.selected && rows[0]) void this.open(rows[0].ID);
    } catch (error) {
      if (version !== this.listVersion) return;
      get<HTMLButtonElement>('newer').disabled = this.cursors.length <= 1;
      status.textContent = '无法读取调用。' + errorText(error);
    } finally {
      if (version === this.listVersion) {
        this.pending = null;
        get('calls').removeAttribute('aria-busy');
      }
    }
  }

  private setLayout(layout: 'timeline' | 'tree') {
    this.layout = layout;
    get('trace-tree').setAttribute('aria-pressed', String(layout === 'tree'));
    get('trace-timeline').setAttribute('aria-pressed', String(layout === 'timeline'));
    this.renderList();
  }

  private renderList() {
    const list = get('calls');
    const focused = list.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.call
      : undefined;
    const scroll = list.scrollTop;
    const sequence = [...this.rows];
    const grouped = new Map<string, TraceSummary[]>();
    const byID = new Map(this.rows.map((trace) => [trace.ID, trace]));
    const roots =
      this.layout === 'timeline'
        ? sequence
        : sequence.filter((trace) => {
            const parent = byID.get(trace.Parent);
            if (!parent?.Seq || !trace.Seq || parent.Seq >= trace.Seq) return true;
            const children = grouped.get(parent.ID) ?? [];
            children.push(trace);
            grouped.set(parent.ID, children);
            return false;
          });
    const items = node('ol', '', 'trace-rows');
    let focus: HTMLButtonElement | undefined;
    const append = (trace: TraceSummary, depth = 0) => {
      const item = node('li');
      const button = node('button', '', 'btn trace-row');
      button.type = 'button';
      button.dataset.call = trace.ID;
      button.dataset.depth = String(Math.min(depth, 3));
      if (trace.ID === this.selected) button.setAttribute('aria-current', 'true');
      const heading = node('span', '', 'trace-row-heading');
      heading.append(
        node('span', callNumber(trace), 'trace-num'),
        node('strong', traceLabel(trace)),
        traceBadge(trace),
      );
      const meta = [trace.Mode, trace.Model, traceDate(trace.Started), trace.DurationMS + ' ms'].filter(
        Boolean,
      );
      button.append(heading, node('span', meta.join(' · '), 'trace-row-meta'));
      button.onclick = () => void this.open(trace.ID, true);
      item.append(button);
      items.append(item);
      if (trace.ID === focused) focus = button;
      for (const child of grouped.get(trace.ID) ?? []) append(child, depth + 1);
    };
    for (const root of roots) append(root);
    list.replaceChildren(items);
    list.scrollTop = scroll;
    focus?.focus({ preventScroll: true });
  }

  private async open(id: string, focus = false): Promise<void> {
    const detailTitle = get('trace-detail-title');
    const selected = this.detail?.ID === id;
    if (selected) {
      this.focusDetails(focus);
      return;
    }
    this.selected = id;
    this.detail = null;
    const version = ++this.detailVersion;
    this.setCallLocation(id);
    get('calls')
      .querySelectorAll<HTMLButtonElement>('button[data-call]')
      .forEach((button) => {
        if (button.dataset.call === id) button.setAttribute('aria-current', 'true');
        else button.removeAttribute('aria-current');
      });
    get('trace-actions').hidden = true;
    get('trace-record').hidden = true;
    detailTitle.textContent = '调用详情';
    this.detailStatus('正在读取调用详情…');
    try {
      const detail = await this.api<TraceDetail>('traces/' + encodeURIComponent(id));
      if (version !== this.detailVersion) return;
      this.detail = detail;
      detailTitle.textContent = traceLabel(detail);
      get('trace-facts').replaceChildren(renderTraceFacts(detail));
      get('trace-actions').hidden = false;
      get('replay').hidden = detail.Mode === 'AI 玩家';
      get('trace-record').hidden = false;
      this.detailStatus('');
      this.renderSection('summary');
      this.focusDetails(focus);
    } catch (error) {
      if (version === this.detailVersion) this.detailStatus('无法读取调用详情。' + errorText(error));
    }
  }

  private setCallLocation(id: string) {
    const url = new URL(location.href);
    url.searchParams.set('call', id);
    history.replaceState(null, '', url);
  }

  private focusDetails(focus: boolean) {
    if (focus && window.matchMedia('(max-width: 900px)').matches) get('trace-detail-title').focus();
  }

  private renderSection(section: DetailSection) {
    const detail = this.detail;
    if (!detail) return;
    document.querySelectorAll<HTMLButtonElement>('.trace-tabs button').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.section === section));
    });
    get('trace-content').replaceChildren(renderTraceContent(detail, section, (id) => void this.open(id)));
  }

  private detailStatus(message: string) {
    get('trace-detail-status').textContent = message;
  }

  private async copyLink() {
    try {
      await navigator.clipboard.writeText(location.href);
      this.detailStatus('已复制调用链接。');
    } catch {
      this.detailStatus('无法自动复制，请复制地址栏中的链接。');
    }
  }

  private async replay() {
    const original = this.detail;
    if (!original || this.replaying) return;
    this.replaying = true;
    const button = get<HTMLButtonElement>('replay');
    button.disabled = true;
    this.detailStatus('正在用保存的上下文重新调用模型…');
    try {
      const result = await this.api<{ id: string }>('replay', { target: original.ID });
      if (this.active && this.detail?.ID === original.ID) await this.open(result.id);
      if (this.active) void this.refresh();
    } catch (error) {
      if (this.active && this.detail?.ID === original.ID) this.detailStatus(errorText(error));
    } finally {
      this.replaying = false;
      button.disabled = false;
    }
  }
}
