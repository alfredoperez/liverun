import { type Literal, parseLiteral } from './checks';
import { PRETTY_WIDTH, inline, jsonToTree, keyText, prettyLines } from './pretty';

/**
 * Got vs want for a failing `check()`, with the first difference marked (Fail and FailObjStr
 * boards). Arrays are compared element by element, objects key by key, strings from the first
 * differing character. Pure, no VS Code.
 */

/** A run of text; `mark` is true where it differs from the other side. */
export interface Seg {
  text: string;
  mark?: boolean;
}
export type Line = Seg[];

export interface CheckDiff {
  /** `first difference at index 0`, `1 key differs, 1 missing`, `differs from character 7`. */
  summary: string;
  got: Line[];
  want: Line[];
  /** A footer: `Same 6 items, different order.` */
  note?: string;
}

export function diffCheck(gotText: string, wantText: string | undefined): CheckDiff {
  const got = parseLiteral(gotText);
  if (wantText === undefined) return { summary: 'no expected value', got: plainLines(got), want: [] };
  const want = parseLiteral(wantText);
  if (got.kind === 'json' && want.kind === 'json') {
    if (Array.isArray(got.value) && Array.isArray(want.value)) return diffArrays(got.value, want.value);
    if (isRecord(got.value) && isRecord(want.value)) return diffObjects(got.value, want.value);
  }
  if (got.kind === 'string' && want.kind === 'string') return diffStrings(got.value, want.value);
  const summary = kindName(got) === kindName(want) ? 'different values' : `got ${kindName(got)}, want ${kindName(want)}`;
  return { summary, got: markAll(plainLines(got)), want: markAll(plainLines(want)) };
}

// ── arrays ───────────────────────────────────────────────────────────────

function diffArrays(a: unknown[], b: unknown[]): CheckDiff {
  const n = Math.max(a.length, b.length);
  const differs = Array.from({ length: n }, (_, i) => i >= a.length || i >= b.length || !same(a[i], b[i]));
  const first = differs.indexOf(true);
  let summary = `first difference at index ${first}`;
  if (a.length !== b.length) summary += ` · got ${count(a.length, 'item')}, want ${b.length}`;
  const sorted = (x: unknown[]) => x.map((v) => JSON.stringify(v)).sort().join('\n');
  const note = a.length === b.length && sorted(a) === sorted(b) ? `Same ${count(a.length, 'item')}, different order.` : undefined;
  return { summary, got: listLines(a, differs), want: listLines(b, differs), note };
}

function listLines(items: unknown[], differs: boolean[]): Line[] {
  const texts = items.map((v) => inline(jsonToTree(v)));
  const oneLine = 2 + texts.reduce((s, t) => s + t.length + 2, 0);
  if (oneLine <= PRETTY_WIDTH) {
    // One line; neighbouring marked items share one mark, separator included.
    const segs: Seg[] = [{ text: '[' }];
    texts.forEach((t, i) => {
      if (i > 0) push(segs, { text: ', ', mark: differs[i - 1] && differs[i] });
      push(segs, { text: t, mark: differs[i] });
    });
    push(segs, { text: ']' });
    return [segs];
  }
  const lines: Line[] = [[{ text: '[' }]];
  items.forEach((v, i) => {
    const sub = prettyLines(jsonToTree(v)).map((l) => '  ' + l);
    sub.forEach((l, j) => {
      const comma = j === sub.length - 1 && i < items.length - 1 ? ',' : '';
      lines.push(differs[i] ? [{ text: '  ' }, { text: l.slice(2), mark: true }, { text: comma }] : [{ text: l + comma }]);
    });
  });
  lines.push([{ text: ']' }]);
  return lines;
}

// ── objects ──────────────────────────────────────────────────────────────

function diffObjects(a: Record<string, unknown>, b: Record<string, unknown>): CheckDiff {
  let differ = 0;
  let missing = 0;
  let extra = 0;
  for (const k of Object.keys(a)) {
    if (!(k in b)) extra++;
    else if (!same(a[k], b[k])) differ++;
  }
  for (const k of Object.keys(b)) if (!(k in a)) missing++;
  const bits = [
    differ ? `${differ} ${differ === 1 ? 'key differs' : 'keys differ'}` : '',
    missing ? `${missing} missing` : '',
    extra ? `${extra} extra` : '',
  ].filter(Boolean);
  return { summary: bits.join(', ') || 'different key order', got: objectLines(a, b), want: objectLines(b, a) };
}

/** `side` pretty-printed, marking values that differ from `other` and keys `other` lacks. */
function objectLines(side: Record<string, unknown>, other: Record<string, unknown>): Line[] {
  const keys = Object.keys(side);
  if (keys.length === 0) return [[{ text: '{}' }]];
  const lines: Line[] = [[{ text: '{' }]];
  keys.forEach((k, i) => {
    const comma = i < keys.length - 1 ? ',' : '';
    const key = `${keyText(k)}: `;
    const value = prettyLines(jsonToTree(side[k]));
    const lacking = !(k in other);
    const marked = lacking || !same(side[k], other[k]);
    value.forEach((v, j) => {
      const line: Line = [{ text: '  ' }];
      if (j === 0) push(line, { text: key, mark: lacking });
      else v = '  ' + v;
      push(line, { text: v, mark: marked });
      if (j === value.length - 1) push(line, { text: comma });
      lines.push(line);
    });
  });
  lines.push([{ text: '}' }]);
  return lines;
}

// ── strings ──────────────────────────────────────────────────────────────

function diffStrings(a: string, b: string): CheckDiff {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const onlySpace = a.replace(/\s/g, '') === b.replace(/\s/g, '');
  const show = (s: string) => (onlySpace ? s.replace(/ /g, '·') : s);
  const line = (s: string): Line => {
    const l: Line = [{ text: '"' + s.slice(0, i) }];
    if (i < s.length) l.push({ text: show(s.slice(i)), mark: true });
    l.push({ text: '"' });
    return l;
  };
  let summary = `differs from character ${i + 1}`;
  if (i === a.length) summary = `got is ${count(b.length - a.length, 'character')} short`;
  else if (i === b.length) summary = `got has ${count(a.length - b.length, 'extra character')}`;
  return { summary, got: [line(a)], want: [line(b)], note: onlySpace ? 'Whitespace shown as · ; it is the only difference.' : undefined };
}

// ── helpers ──────────────────────────────────────────────────────────────

function plainLines(l: Literal): Line[] {
  if (l.kind === 'string') return [[{ text: JSON.stringify(l.value) }]];
  if (l.kind === 'raw') return [[{ text: l.value }]];
  return prettyLines(jsonToTree(l.value)).map((text) => [{ text }]);
}

function markAll(lines: Line[]): Line[] {
  return lines.map((l) => l.map((s) => ({ text: s.text, mark: true })));
}

function kindName(l: Literal): string {
  if (l.kind === 'string') return 'a string';
  if (l.kind === 'raw') return l.value;
  const v = l.value;
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'an array';
  return typeof v === 'object' ? 'an object' : `a ${typeof v}`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function count(n: number, word: string): string {
  return `${n} ${n === 1 ? word : word + 's'}`;
}

/** Appends, merging into the last segment when the mark is the same. */
function push(line: Line, seg: Seg): void {
  const last = line[line.length - 1];
  if (last && Boolean(last.mark) === Boolean(seg.mark)) last.text += seg.text;
  else line.push(seg.mark ? seg : { text: seg.text });
}
