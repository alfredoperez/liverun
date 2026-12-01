import type { LineResult } from './runner';

/**
 * Pass/fail from `check()` in coding-practice/typescript/check.ts, which returns
 * `✅ <got>` or `❌ <got>  ≠  <want>` (two spaces each side of `≠`). Pure, no VS Code.
 */

export type Check = { pass: true; got: string } | { pass: false; got: string; want?: string };

export const PASS = '✅ ';
export const FAIL = '❌ ';
export const SEPARATOR = '  ≠  ';

/** Reads a check from a value's text; `undefined` when it is not one. A value may itself hold `≠`, so it splits on the last separator. */
export function parseCheck(text: string): Check | undefined {
  if (text.startsWith(PASS)) return { pass: true, got: text.slice(PASS.length) };
  if (!text.startsWith(FAIL)) return undefined;
  const body = text.slice(FAIL.length);
  const at = body.lastIndexOf(SEPARATOR);
  if (at < 0) return { pass: false, got: body };
  return { pass: false, got: body.slice(0, at), want: body.slice(at + SEPARATOR.length) };
}

/**
 * The full text of a line's last value. The tree holds the whole string; the one-line summary
 * is cut at 200 characters, and quoted when it came from a plain top-level expression.
 */
export function lastText(r: LineResult): string | undefined {
  if (!('values' in r) || r.values.length === 0) return undefined;
  const tree = r.trees[r.trees.length - 1];
  if (tree?.kind === 'string' && tree.length === undefined) return tree.value;
  const summary = r.values[r.values.length - 1];
  if (summary.startsWith('"') && summary.endsWith('"')) {
    try {
      const s: unknown = JSON.parse(summary);
      if (typeof s === 'string') return s;
    } catch {
      // not JSON: keep it as it is
    }
  }
  return summary;
}

/** The check a line ends on: its last value, when that value is one. */
export function lineCheck(r: LineResult | undefined): Check | undefined {
  if (!r) return undefined;
  const text = lastText(r);
  return text === undefined ? undefined : parseCheck(text);
}

/** A side of a check as check.ts wrote it: `'text'` for strings, JSON for the rest. */
export type Literal = { kind: 'string'; value: string } | { kind: 'json'; value: unknown } | { kind: 'raw'; value: string };

export function parseLiteral(text: string): Literal {
  const s = text.trim();
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) return { kind: 'string', value: s.slice(1, -1) };
  try {
    return { kind: 'json', value: JSON.parse(s) as unknown };
  } catch {
    return { kind: 'raw', value: s };
  }
}
