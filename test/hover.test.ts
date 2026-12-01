import { describe, expect, it } from 'vitest';
import { diffCheck } from '../src/diff';
import { HOVER_LINES, diffHtml, failHover, fence, valueHover, valueText } from '../src/hover';
import { inline, prettyLines, typeSummary } from '../src/pretty';
import type { ValueTree } from '../src/valueTree';

const n = (value: number): ValueTree => ({ kind: 'number', value });
const s = (value: string): ValueTree => ({ kind: 'string', value });
const obj = (o: Record<string, ValueTree>, className?: string): ValueTree => ({
  kind: 'object',
  size: Object.keys(o).length,
  entries: Object.entries(o).map(([key, value]) => ({ key, value })),
  ...(className ? { className } : {}),
});
const arr = (...items: ValueTree[]): ValueTree => ({ kind: 'array', length: items.length, items });

/** 50 keys, each nested four levels deep, like fixture 11. */
const big = obj(
  Object.fromEntries(
    Array.from({ length: 50 }, (_, i) => [
      `key${i}`,
      obj({ id: n(i), tags: arr(s('a'), s('b')), meta: obj({ level: n(2), inner: obj({ level: n(3), leaf: obj({ level: n(4), ok: { kind: 'boolean', value: true } }) }) }) }),
    ]),
  ),
);

describe('prettyLines', () => {
  it('keeps small containers on one line and unquotes identifier keys', () => {
    const user = obj({ id: n(1), name: s('Ana'), geo: obj({ lat: n(25.67), lng: n(-100.31) }), 'first-name': s('A') });
    expect(prettyLines(user)).toEqual(['{', '  id: 1,', '  name: "Ana",', '  geo: { lat: 25.67, lng: -100.31 },', '  "first-name": "A"', '}']);
    expect(prettyLines(obj({ id: n(1), name: s('Ana') }))).toEqual(['{ id: 1, name: "Ana" }']);
  });

  it('breaks a big object over indented lines', () => {
    const lines = prettyLines(big);
    expect(lines[0]).toBe('{');
    expect(lines[1]).toBe('  key0: {');
    expect(lines).toContain('    tags: ["a", "b"],');
    expect(lines[lines.length - 1]).toBe('}');
  });

  it('renders cycles, Maps, Sets, cuts and hidden items', () => {
    const cyc: ValueTree = { kind: 'object', size: 2, id: 1, entries: [{ key: 'name', value: s('a') }, { key: 'self', value: { kind: 'circular', ref: 1 } }] };
    expect(inline(cyc)).toBe('{ name: "a", self: ↺ circular }');
    const map: ValueTree = { kind: 'map', size: 2, entries: [{ key: s('a'), value: n(1) }, { key: s('b'), value: n(2) }] };
    expect(inline(map)).toBe('Map(2) { "a" => 1, "b" => 2 }');
    expect(inline({ kind: 'set', size: 3, items: [n(1)] })).toBe('Set(3) { 1, … 2 more }');
    expect(inline({ kind: 'cut', reason: 'depth', label: 'Array(3)' })).toBe('Array(3) […]');
    expect(inline({ kind: 'cut', reason: 'depth', label: 'Stack' })).toBe('Stack {…}');
    expect(inline({ kind: 'array', length: 50_000, items: [n(0), n(1)] })).toBe('[0, 1, … 49998 more]');
  });

  it('cuts a one-line preview', () => {
    expect(inline(big, 30)).toHaveLength(30);
    expect(inline(big, 30).endsWith('…')).toBe(true);
  });
});

describe('typeSummary', () => {
  it('names the value for the hover header', () => {
    expect(typeSummary(arr(n(1), n(2), n(3)))).toBe('Array(3)');
    expect(typeSummary(big)).toBe('Object · 50 keys');
    expect(typeSummary(obj({ a: n(1) }, 'Stack'))).toBe('Stack · 1 key');
    expect(typeSummary({ kind: 'map', size: 2, entries: [] })).toBe('Map(2)');
  });
});

describe('valueHover', () => {
  const uri = 'file:///k.ts';

  it('has the header, both command links and the value in a js block', () => {
    const md = valueHover({ line: 3, uri, values: ['[1, 2, 3]'], trees: [arr(n(1), n(2), n(3))], count: 1 });
    const args = encodeURIComponent(JSON.stringify([uri, 3, 'value']));
    expect(md).toBe(
      `**LiveRun** · line 3 · Array(3) &nbsp;&nbsp; [Copy](command:liverun.copyValue?${args} "Copy") · ` +
        `[Open in panel](command:liverun.openPanel?${encodeURIComponent(JSON.stringify([uri, 3]))} "Open in panel")` +
        '\n\n```js\n[1, 2, 3]\n```',
    );
  });

  it('caps a big value at 40 lines and points at the panel', () => {
    const md = valueHover({ line: 7, uri, values: ['{…}'], trees: [big], count: 1 });
    const block = md.split('```js\n')[1].split('\n```')[0];
    expect(block.split('\n')).toHaveLength(HOVER_LINES);
    const total = prettyLines(big).length;
    expect(md).toContain(`*… ${total - HOVER_LINES} more lines. Open in panel to explore the rest.*`);
  });

  it('lists every hit under a loop line, capped', () => {
    const values = Array.from({ length: 30 }, (_, i) => String(i));
    const md = valueHover({ line: 2, uri, values, trees: values.map(() => undefined), count: 500 });
    expect(md).toContain('· ×500 hits');
    expect(md).toContain('**Every hit**');
    expect(md).toContain('… 480 more');
  });

  it('falls back to the summary without a tree', () => {
    expect(valueHover({ line: 1, uri, values: ['42'], trees: [undefined], count: 1 })).toContain('```js\n42\n```');
  });

  it('copies the full value, uncapped', () => {
    expect(valueText(big, '{…}').split('\n').length).toBe(prettyLines(big).length);
    expect(valueText(s('a\nb'), '"a\\nb"')).toBe('a\nb');
  });
});

describe('failHover', () => {
  it('shows got above want with the marks as spans, and Copy got', () => {
    const md = failHover(62, 'file:///k.ts', { pass: false, got: '[1,2]', want: '[1,3]' });
    expect(md.startsWith('**Failing** · line 62 · first difference at index 1 &nbsp;&nbsp; [Copy got](command:liverun.copyValue?')).toBe(true);
    expect(md).toContain('<pre><b>got </b>  [1, <span style="color:var(--vscode-gitDecoration-deletedResourceForeground);');
    expect(md).toContain('>2</span>]\n<b>want</b>  [1, <span style="color:var(--vscode-gitDecoration-addedResourceForeground);');
  });

  it('escapes html in values', () => {
    expect(diffHtml(diffCheck(`'<b>'`, `'<i>'`))).toContain('&lt;');
    expect(diffHtml(diffCheck(`'<b>'`, `'<i>'`))).not.toContain('<b>"');
  });

  it('puts multi-line sides one under the other', () => {
    const html = diffHtml(diffCheck('{"a":1,"b":2}', '{"a":1,"b":3}'));
    expect(html.split('\n').slice(0, 2)).toEqual(['<pre><b>got</b>', '{']);
  });
});

describe('fence', () => {
  it('outgrows backticks inside the value', () => {
    expect(fence('a ``` b', 'js')).toBe('````js\na ``` b\n````');
  });
});
