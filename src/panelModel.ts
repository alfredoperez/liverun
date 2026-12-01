import { lineCheck, parseLiteral } from './checks';
import { inline, jsonToTree, keyText, leafText, typeSummary } from './pretty';
import type { Results } from './runner';
import type { ValueTree } from './valueTree';

/**
 * What the side panel draws (Panel board), as plain JSON the webview renders without knowing
 * about `ValueTree`. Pure, no VS Code, so the shapes are unit-tested.
 */

/** Colour class of a node's text in the webview. */
export type NodeClass = 'str' | 'num' | 'bool' | 'nil' | 'fn' | 'meta' | 'circular' | 'more' | 'error';

export interface TreeNode {
  /** Index, key, or a Map key with `=>`; absent at the root. */
  key?: string;
  /** A leaf's value, or a container's type (`Array(6)`, `Map(2)`, `Stack`). */
  text: string;
  cls: NodeClass;
  /** A container's one-line preview, shown while it is collapsed. */
  preview?: string;
  /** Present (maybe empty) only on containers. */
  children?: TreeNode[];
}

export interface PanelRow {
  /** 1-based source line. */
  line: number;
  status?: 'pass' | 'fail' | 'error';
  node: TreeNode;
  /** The want side of a failing check. */
  want?: TreeNode;
  /** How many times the line ran, when more than once. */
  hits?: number;
}

/** Longest one-line preview next to a collapsed container. */
export const PREVIEW_MAX = 80;

const more = (n: number): TreeNode => ({ text: `… ${n} more`, cls: 'more' });

export function buildNode(t: ValueTree, key?: string): TreeNode {
  const withKey = <T extends TreeNode>(n: T): T => (key === undefined ? n : { key, ...n });
  const leaf = leafText(t);
  if (leaf !== undefined) return withKey({ text: leaf, cls: classOf(t) });
  const container = (children: TreeNode[], hidden: number): TreeNode => {
    // Empty: just `[]` or `{}`, as the Panel board shows `✅ []`.
    if (children.length === 0 && hidden === 0) return withKey({ text: inline(t), cls: 'meta', children: [] });
    const text = label(t);
    let preview = inline(t, PREVIEW_MAX + text.length + 1);
    if (preview.startsWith(text + ' ')) preview = preview.slice(text.length + 1);
    if (preview.length > PREVIEW_MAX) preview = preview.slice(0, PREVIEW_MAX - 1) + '…';
    return withKey({ text, cls: 'meta', preview, children: hidden > 0 ? [...children, more(hidden)] : children });
  };
  switch (t.kind) {
    case 'array':
      return container(t.items.map((v, i) => buildNode(v, String(i))), t.length - t.items.length);
    case 'object':
      return container(t.entries.map((e) => buildNode(e.value, keyText(e.key))), t.size - t.entries.length);
    case 'map':
      return container(t.entries.map((e) => buildNode(e.value, `${inline(e.key, 40)} =>`)), t.size - t.entries.length);
    case 'set':
      return container(t.items.map((v, i) => buildNode(v, String(i))), t.size - t.items.length);
    case 'args':
      return container(t.items.map((v, i) => buildNode(v, `arg ${i}`)), 0);
    default:
      return withKey({ text: '[unreadable]', cls: 'meta' });
  }
}

function label(t: ValueTree): string {
  if (t.kind === 'object') return t.className ?? 'Object';
  return typeSummary(t);
}

function classOf(t: ValueTree): NodeClass {
  switch (t.kind) {
    case 'string':
      return 'str';
    case 'number':
    case 'bigint':
      return 'num';
    case 'boolean':
      return 'bool';
    case 'null':
    case 'undefined':
      return 'nil';
    case 'function':
      return 'fn';
    case 'circular':
      return 'circular';
    case 'error':
      return 'error';
    case 'cut':
      return 'more';
    default:
      return 'meta';
  }
}

/** A check's side, as `check.ts` wrote it, turned into a node. */
function sideNode(text: string): TreeNode {
  const l = parseLiteral(text);
  if (l.kind === 'raw') return { text: l.value, cls: 'meta' };
  return buildNode(jsonToTree(l.value));
}

/** One row per line that has a value or an error, in line order. Check lines show their got value as a tree. */
export function panelRows(results: Results): PanelRow[] {
  const rows: PanelRow[] = [];
  for (const line of [...results.keys()].sort((a, b) => a - b)) {
    const r = results.get(line)!;
    if ('error' in r) {
      rows.push({ line, status: 'error', node: { text: `⊘ ${r.error}`, cls: 'error' } });
      continue;
    }
    const last = r.values.length - 1;
    const hits = r.count > 1 ? r.count : undefined;
    const check = lineCheck(r);
    if (check) {
      const row: PanelRow = { line, status: check.pass ? 'pass' : 'fail', node: sideNode(check.got), hits };
      if (!check.pass && check.want !== undefined) row.want = sideNode(check.want);
      rows.push(row);
      continue;
    }
    const tree = r.trees[last];
    rows.push({ line, node: tree ? buildNode(tree) : { text: r.values[last], cls: 'meta' }, hits });
  }
  return rows;
}

/**
 * The editor's line height in pixels, as VS Code works it out: `editor.lineHeight` 0 means
 * fontSize × 1.5 on macOS (× 1.35 elsewhere); a value under 8 is a multiple of the font size.
 */
export function editorLineHeight(fontSize: number, lineHeight: number, platform: string): number {
  if (lineHeight <= 0) return Math.round(fontSize * (platform === 'darwin' ? 1.5 : 1.35));
  if (lineHeight < 8) return Math.round(fontSize * lineHeight);
  return Math.round(lineHeight);
}
