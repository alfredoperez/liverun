// LiveRun side panel. Plain JS, no framework: draws the rows the extension sends
// (see src/panelModel.ts for their shape) and keeps them lined up with the editor.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const rowsEl = document.getElementById('rows');
  const emptyEl = document.getElementById('empty');
  const fileEl = document.getElementById('file');
  const root = document.documentElement;

  /** Paths of open nodes, `line/0/key`, kept across updates. */
  let open = new Set((vscode.getState() || {}).open || []);
  let lineHeight = 20;
  let top = 0;
  let data = { rows: [] };

  const save = () => vscode.setState({ open: [...open] });

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  /** One tree node; children are drawn only while open. */
  function nodeEl(node, path, depth) {
    const wrap = el('div', 'node');
    wrap.setAttribute('role', 'treeitem');
    const head = el('div', 'head');
    head.style.paddingLeft = depth * 14 + 'px';
    const isContainer = Array.isArray(node.children);
    const canOpen = isContainer && node.children.length > 0;
    const isOpen = canOpen && open.has(path);
    if (canOpen) {
      wrap.setAttribute('aria-expanded', String(isOpen));
      const twisty = el('button', 'twisty', isOpen ? '▾' : '▸');
      twisty.type = 'button';
      twisty.setAttribute('aria-label', isOpen ? 'Collapse' : 'Expand');
      twisty.addEventListener('click', () => toggle(path));
      head.appendChild(twisty);
    } else if (depth > 0) {
      head.appendChild(el('span', 'twisty spacer'));
    }
    if (node.key !== undefined) head.appendChild(el('span', 'key', node.key));
    const text = el('span', 'v ' + node.cls, node.text);
    if (canOpen) {
      text.classList.add('clickable');
      text.addEventListener('click', () => toggle(path));
    }
    head.appendChild(text);
    if (isContainer && !isOpen && node.preview) head.appendChild(el('span', 'preview', node.preview));
    wrap.appendChild(head);
    if (isOpen) {
      const kids = el('div', 'kids');
      kids.setAttribute('role', 'group');
      node.children.forEach((c, i) => kids.appendChild(nodeEl(c, path + '/' + i, depth + 1)));
      wrap.appendChild(kids);
    }
    return wrap;
  }

  function rowEl(row) {
    const r = el('div', 'row' + (row.status ? ' ' + row.status : ''));
    r.dataset.line = String(row.line);
    const gutter = el('div', 'gutter');
    const ln = el('button', 'ln', String(row.line));
    ln.type = 'button';
    ln.title = 'Go to line ' + row.line;
    ln.addEventListener('click', () => vscode.postMessage({ type: 'reveal', line: row.line }));
    gutter.appendChild(ln);
    const dot = el('span', 'dot');
    if (row.status === 'pass' || row.status === 'fail') {
      dot.setAttribute('role', 'img');
      dot.setAttribute('aria-label', row.status === 'pass' ? 'Passing' : 'Failing');
    }
    gutter.appendChild(dot);
    r.appendChild(gutter);

    const body = el('div', 'body');
    const main = nodeEl(row.node, String(row.line), 0);
    const mark = row.status === 'pass' ? '✅ ' : row.status === 'fail' ? '❌ ' : '';
    if (mark) main.querySelector('.head').insertBefore(el('span', 'mark', mark), main.querySelector('.head').firstChild);
    if (row.hits) main.querySelector('.head').appendChild(el('span', 'hits', '×' + row.hits));
    body.appendChild(main);
    if (row.want) {
      const want = nodeEl(row.want, row.line + '/want', 0);
      want.classList.add('want');
      want.querySelector('.head').insertBefore(el('span', 'mark', '≠ want '), want.querySelector('.head').firstChild);
      body.appendChild(want);
    }
    r.appendChild(body);
    return r;
  }

  function render() {
    rowsEl.textContent = '';
    for (const row of data.rows) rowsEl.appendChild(rowEl(row));
    emptyEl.hidden = data.rows.length > 0;
    rowsEl.classList.toggle('stale', !!data.stale);
    layout();
  }

  /** Each row sits at its line, or right under the row above when that one is taller. */
  function layout() {
    let floor = 0;
    for (const r of rowsEl.children) {
      const want = (Number(r.dataset.line) - 1) * lineHeight;
      const y = Math.max(want, floor);
      r.style.top = y + 'px';
      floor = y + r.offsetHeight;
    }
    rowsEl.style.height = floor + 'px';
    scroll();
  }

  function scroll() {
    rowsEl.style.transform = 'translateY(' + -top * lineHeight + 'px)';
  }

  function toggle(path) {
    if (open.has(path)) open.delete(path);
    else open.add(path);
    save();
    render();
  }

  document.getElementById('collapse').addEventListener('click', () => {
    open = new Set();
    save();
    render();
  });

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m.type === 'rows') {
      data = m;
      lineHeight = m.lineHeight;
      root.style.setProperty('--line', m.lineHeight + 'px');
      root.style.setProperty('--code-size', m.fontSize + 'px');
      root.style.setProperty('--offset', (m.offset || 0) + 'px');
      fileEl.textContent = m.file;
      render();
    } else if (m.type === 'scroll') {
      top = m.top;
      scroll();
    } else if (m.type === 'focus') {
      open.add(String(m.line));
      save();
      render();
      const r = rowsEl.querySelector('[data-line="' + m.line + '"]');
      if (r) {
        r.classList.remove('flash');
        void r.offsetWidth;
        r.classList.add('flash');
      }
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
