import { describe, expect, it } from 'vitest';
import { type TreeNode, buildNode, editorLineHeight, panelRows } from '../src/panelModel';
import type { Results } from '../src/runner';
import type { ValueTree } from '../src/valueTree';

const n = (value: number): ValueTree => ({ kind: 'number', value });
const s = (value: string): ValueTree => ({ kind: 'string', value });
const obj = (o: Record<string, ValueTree>, extra: Partial<Extract<ValueTree, { kind: 'object' }>> = {}): ValueTree => ({
  kind: 'object',
  size: Object.keys(o).length,
  entries: Object.entries(o).map(([key, value]) => ({ key, value })),
  ...extra,
});

/** 50 keys, each nested four levels deep, like fixture 11. */
const big = obj(
  Object.fromEntries(
    Array.from({ length: 50 }, (_, i) => [
      `key${i}`,
      obj({ id: n(i), meta: obj({ level: n(2), inner: obj({ level: n(3), leaf: obj({ level: n(4), ok: { kind: 'boolean', value: true } }) }) }) }),
    ]),
  ),
);

const depth = (node: TreeNode): number => 1 + Math.max(0, ...(node.children ?? []).map(depth));

describe('buildNode', () => {
  it('turns a 50-key nested object into a tree with every key', () => {
    const node = buildNode(big);
    expect(node).toMatchObject({ text: 'Object', cls: 'meta' });
    expect(node.children).toHaveLength(50);
    expect(node.children![49].key).toBe('key49');
    expect(node.preview!.length).toBeLessThanOrEqual(80);
    expect(depth(node)).toBe(6);
    const leaf = node.children![7].children![1].children![1].children![1].children![1];
    expect(leaf).toEqual({ key: 'ok', text: 'true', cls: 'bool' });
  });

  it('shows a cycle as ↺ circular, without children', () => {
    const cyc: ValueTree = { kind: 'object', size: 2, id: 1, entries: [{ key: 'name', value: s('a') }, { key: 'self', value: { kind: 'circular', ref: 1 } }] };
    expect(buildNode(cyc).children).toEqual([
      { key: 'name', text: '"a"', cls: 'str' },
      { key: 'self', text: '↺ circular', cls: 'circular' },
    ]);
  });

  it('keys a Map by its keys, with an arrow', () => {
    const map: ValueTree = { kind: 'map', size: 2, entries: [{ key: s('a'), value: n(1) }, { key: obj({ id: n(2) }), value: n(2) }] };
    const node = buildNode(map);
    expect(node.text).toBe('Map(2)');
    expect(node.children!.map((c) => c.key)).toEqual(['"a" =>', '{ id: 2 } =>']);
    expect(node.preview).toBe('{ "a" => 1, { id: 2 } => 2 }');
  });

  it('ends a cut container with "… N more", and shows a depth cut as a leaf', () => {
    const cut: ValueTree = { kind: 'array', length: 50_000, items: [n(0), n(1)] };
    expect(buildNode(cut).children!.at(-1)).toEqual({ text: '… 49998 more', cls: 'more' });
    expect(buildNode({ kind: 'cut', reason: 'depth', label: 'Array(3)' })).toEqual({ text: 'Array(3) […]', cls: 'more' });
    expect(buildNode({ kind: 'set', size: 2, items: [n(1), n(2)] }).children).toHaveLength(2);
  });

  it('names class instances', () => {
    expect(buildNode(obj({ items: { kind: 'array', length: 0, items: [] } }, { className: 'Stack' }))).toMatchObject({ text: 'Stack', children: [{ key: 'items', text: '[]', children: [] }] });
  });
});

describe('panelRows', () => {
  it('makes one row per line, in order, with checks parsed into trees', () => {
    const results: Results = new Map([
      [73, { values: ['✅ []'], trees: [s('✅ []')], count: 1 }],
      [62, { values: ['❌ ["a","b"]  ≠  ["b"]'], trees: [s('❌ ["a","b"]  ≠  ["b"]')], count: 1 }],
      [5, { error: 'boom' }],
      [3, { values: ['1', '2'], trees: [n(1), n(2)], count: 2 }],
    ]);
    const rows = panelRows(results);
    expect(rows.map((r) => [r.line, r.status])).toEqual([
      [3, undefined],
      [5, 'error'],
      [62, 'fail'],
      [73, 'pass'],
    ]);
    expect(rows[0]).toEqual({ line: 3, node: { text: '2', cls: 'num' }, hits: 2 });
    expect(rows[2].node).toMatchObject({ text: 'Array(2)', children: [{ key: '0', text: '"a"' }, { key: '1', text: '"b"' }] });
    expect(rows[2].want).toMatchObject({ text: 'Array(1)' });
    expect(rows[3].node).toEqual({ text: '[]', cls: 'meta', children: [] });
  });

  it('falls back to the summary when a hit has no tree', () => {
    const rows = panelRows(new Map([[1, { values: ['{ a: 1 }'], trees: [undefined], count: 1 }]]));
    expect(rows[0].node).toEqual({ text: '{ a: 1 }', cls: 'meta' });
  });
});

describe('editorLineHeight', () => {
  it('follows VS Code: 0 is automatic, under 8 is a multiple, else pixels', () => {
    expect(editorLineHeight(12, 0, 'darwin')).toBe(18);
    expect(editorLineHeight(14, 0, 'linux')).toBe(19);
    expect(editorLineHeight(13, 1.6, 'darwin')).toBe(21);
    expect(editorLineHeight(13, 22, 'darwin')).toBe(22);
  });
});
