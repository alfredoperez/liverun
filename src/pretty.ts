import type { ValueTree } from './valueTree';

/**
 * Text for a `ValueTree`: a one-line preview and a pretty-printed, indented form. Pure, no
 * VS Code, so the hover, the copy command and the side panel share it and tests drive it.
 *
 * The look follows the Hover board: keys unquoted when they are identifiers, strings in double
 * quotes, small containers kept on one line (`geo: { lat: 25.67, lng: -100.31 }`).
 */

/** Containers whose one-line form fits in this many columns (indent included) stay on one line. */
export const PRETTY_WIDTH = 72;

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function keyText(key: string): string {
  return IDENT.test(key) ? key : JSON.stringify(key);
}

/** `Array(3)`, `Map(2)`, `Stack`, `string`: what kind of value this is, for headers. */
export function typeSummary(t: ValueTree): string {
  switch (t.kind) {
    case 'array':
      return `${t.className ?? 'Array'}(${t.length})`;
    case 'object': {
      const keys = `${t.size} ${t.size === 1 ? 'key' : 'keys'}`;
      return t.className ? `${t.className} · ${keys}` : `Object · ${keys}`;
    }
    case 'map':
      return `Map(${t.size})`;
    case 'set':
      return `Set(${t.size})`;
    case 'string':
      return `string · ${t.length ?? t.value.length} chars`;
    case 'function':
      return t.isClass ? 'class' : 'function';
    case 'cut':
      return t.label ?? 'too big to show';
    case 'args':
      return `${t.items.length} arguments`;
    case 'circular':
      return 'circular';
    default:
      return t.kind;
  }
}

/** A leaf's text, or `undefined` for a container. */
export function leafText(t: ValueTree): string | undefined {
  switch (t.kind) {
    case 'undefined':
    case 'null':
      return t.kind;
    case 'boolean':
      return String(t.value);
    case 'number':
      return String(t.value);
    case 'bigint':
      return `${t.value}n`;
    case 'string':
      return t.length !== undefined ? `${JSON.stringify(t.value + '…')} (${t.length} chars)` : JSON.stringify(t.value);
    case 'symbol':
      return `Symbol(${t.description})`;
    case 'function':
      return t.isClass ? `class ${t.name || '(anonymous)'}` : `ƒ ${t.name || '(anonymous)'}()`;
    case 'date':
      return `Date(${t.value})`;
    case 'regexp':
      return t.value;
    case 'error':
      return `${t.name}: ${t.message}`;
    case 'circular':
      return '↺ circular';
    case 'getter':
      return '[getter]';
    case 'cut':
      return cutText(t);
    case 'unknown':
      return '[unreadable]';
    default:
      return undefined;
  }
}

function cutText(t: Extract<ValueTree, { kind: 'cut' }>): string {
  if (t.reason === 'size' || !t.label) return '… (too big to show)';
  if (t.label.startsWith('Array(')) return `${t.label} […]`;
  if (t.label === 'Object') return '{…}';
  return `${t.label} {…}`;
}

const more = (n: number) => `… ${n} more`;

/** The children of a container as `[label, tree]`, plus how many were left out. */
function parts(t: ValueTree): { open: string; close: string; items: { key?: string; value: ValueTree }[]; hidden: number } | undefined {
  switch (t.kind) {
    case 'array':
      return {
        open: (t.className ? `${t.className}(${t.length}) ` : '') + '[',
        close: ']',
        items: t.items.map((value) => ({ value })),
        hidden: t.length - t.items.length,
      };
    case 'object': {
      const named = t.className ? `${t.className} ` : '';
      return {
        open: named + '{',
        close: '}',
        items: t.entries.map((e) => ({ key: keyText(e.key), value: e.value })),
        hidden: t.size - t.entries.length,
      };
    }
    case 'map':
      return {
        open: `Map(${t.size}) {`,
        close: '}',
        items: t.entries.map((e) => ({ key: `${inline(e.key)} =>`, value: e.value })),
        hidden: t.size - t.entries.length,
      };
    case 'set':
      return { open: `Set(${t.size}) {`, close: '}', items: t.items.map((value) => ({ value })), hidden: t.size - t.items.length };
    default:
      return undefined;
  }
}

/** The value on one line, cut at `max` characters with `…`. */
export function inline(t: ValueTree, max = Infinity): string {
  const s = oneLine(t, max);
  return s.length > max ? s.slice(0, Math.max(0, max - 1)) + '…' : s;
}

function oneLine(t: ValueTree, budget: number): string {
  const leaf = leafText(t);
  if (leaf !== undefined) return leaf;
  if (t.kind === 'args') return t.items.map((x) => oneLine(x, budget)).join(' ');
  const p = parts(t)!;
  if (p.items.length === 0 && p.hidden === 0) return p.open + p.close;
  const pad = p.close === '}' ? ' ' : '';
  let out = p.open + pad;
  const bits: string[] = [];
  for (const it of p.items) {
    if (out.length + bits.join(', ').length > budget) break;
    bits.push((it.key !== undefined ? `${it.key}${it.key.endsWith('=>') ? ' ' : ': '}` : '') + oneLine(it.value, budget));
  }
  const left = p.items.length - bits.length + p.hidden;
  if (left > 0) bits.push(more(left));
  out += bits.join(', ') + pad + p.close;
  return out;
}

/**
 * The value pretty-printed, one string per line, indented by two spaces. A container whose
 * one-line form fits in `width` stays on one line.
 */
export function prettyLines(t: ValueTree, width = PRETTY_WIDTH): string[] {
  if (t.kind === 'args') return t.items.flatMap((x) => prettyLines(x, width));
  return block(t, '', '', width);
}

/** Lines for `prefix + value`, where `prefix` is `key: ` at `indent`. */
function block(t: ValueTree, indent: string, prefix: string, width: number): string[] {
  const one = oneLine(t, width);
  const p = parts(t);
  if (!p || indent.length + prefix.length + one.length <= width || (p.items.length === 0 && p.hidden === 0)) {
    return [indent + prefix + one];
  }
  const inner = indent + '  ';
  const lines = [indent + prefix + p.open];
  p.items.forEach((it, i) => {
    const key = it.key !== undefined ? `${it.key}${it.key.endsWith('=>') ? ' ' : ': '}` : '';
    const sub = block(it.value, inner, key, width);
    const last = i === p.items.length - 1 && p.hidden === 0;
    if (!last) sub[sub.length - 1] += ',';
    lines.push(...sub);
  });
  if (p.hidden > 0) lines.push(inner + more(p.hidden));
  lines.push(indent + p.close);
  return lines;
}

/** Turns a JSON value (a parsed `check()` side) into a tree, so it renders like any value. */
export function jsonToTree(v: unknown): ValueTree {
  if (v === null) return { kind: 'null' };
  if (v === undefined) return { kind: 'undefined' };
  if (typeof v === 'boolean') return { kind: 'boolean', value: v };
  if (typeof v === 'number') return { kind: 'number', value: v };
  if (typeof v === 'string') return { kind: 'string', value: v };
  if (Array.isArray(v)) return { kind: 'array', length: v.length, items: v.map(jsonToTree) };
  if (typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>).map(([key, value]) => ({ key, value: jsonToTree(value) }));
    return { kind: 'object', size: entries.length, entries };
  }
  return { kind: 'unknown' };
}
