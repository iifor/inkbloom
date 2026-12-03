import '@alenaksu/json-viewer';

type JsonViewer = HTMLElement & { data: unknown; expandAll(): void; collapseAll(): void };

export function traceJson(title: string, data: object, raw = JSON.stringify(data, null, 2)): HTMLElement {
  const section = document.createElement('section');
  section.className = 'trace-block';
  const heading = document.createElement('h3');
  heading.textContent = title;
  const header = document.createElement('div');
  header.className = 'trace-json-toolbar';
  const actions = document.createElement('div');
  actions.className = 'trace-json-actions';
  const status = document.createElement('small');
  status.setAttribute('role', 'status');

  const tree = document.createElement('json-viewer') as JsonViewer;
  tree.className = 'trace-json-tree';
  tree.setAttribute('aria-label', title);
  tree.data = data;
  const source = document.createElement('pre');
  source.textContent = raw;
  source.hidden = true;

  function action(label: string, run: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-outline-secondary btn-sm';
    button.textContent = label;
    button.onclick = run;
    return button;
  }

  const expand = action('全部展开', () => tree.expandAll());
  const collapse = action('全部折叠', () => tree.collapseAll());
  const toggle = action('原文', () => {
    source.hidden = !source.hidden;
    tree.hidden = expand.hidden = collapse.hidden = !source.hidden;
    toggle.setAttribute('aria-pressed', String(!source.hidden));
  });
  toggle.setAttribute('aria-pressed', 'false');
  const copy = action('复制', () => {
    void (async () => {
      try {
        await navigator.clipboard.writeText(raw);
        status.textContent = '已复制';
      } catch {
        status.textContent = '复制失败，请从原文中选取文本。';
      }
    })();
  });
  actions.append(expand, collapse, toggle, copy);
  header.append(heading, actions);
  section.append(header, tree, source, status);
  return section;
}

export function parseTraceJson(text: string): object | null {
  const fenced = /^\s*```(?:json)?[^\S\n]*\n([\s\S]*?)\n```\s*$/i.exec(text);
  try {
    const parsed: unknown = JSON.parse(fenced?.[1] ?? text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}
