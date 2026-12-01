import type { Check } from './checks';
import { type CheckDiff, type Line, diffCheck } from './diff';
import { prettyLines, typeSummary } from './pretty';
import type { ValueTree } from './valueTree';

/**
 * Markdown for the hovers (Hover, Fail and FailObjStr boards). Pure, so tests read the exact
 * text. The extension wraps it in a `MarkdownString` trusted for `HOVER_COMMANDS` only, with
 * `supportHtml` on for the marked spans of a failing check.
 */

/** Lines of a value shown in a hover before "… N more lines". */
export const HOVER_LINES = 40;
/** Hits listed under a loop line's value. */
export const HOVER_HITS = 20;

export const COPY_COMMAND = 'liverun.copyValue';
export const PANEL_COMMAND = 'liverun.openPanel';
export const HOVER_COMMANDS = [COPY_COMMAND, PANEL_COMMAND];

export type CopyWhat = 'value' | 'got';

export function commandLink(label: string, command: string, args: unknown[]): string {
  return `[${label}](command:${command}?${encodeURIComponent(JSON.stringify(args))} "${label}")`;
}

/** The full value as text: what Copy puts on the clipboard. No line cap. */
export function valueText(tree: ValueTree | undefined, summary: string): string {
  if (!tree) return summary;
  if (tree.kind === 'string' && tree.length === undefined) return tree.value;
  return prettyLines(tree).join('\n');
}

export interface ValueHoverInput {
  /** 1-based. */
  line: number;
  uri: string;
  values: string[];
  trees: (ValueTree | undefined)[];
  count: number;
}

/** Hover on a value: header, Copy and Open in panel, the last value pretty-printed (capped), then the hits of a loop line. */
export function valueHover(h: ValueHoverInput): string {
  const last = h.values.length - 1;
  const tree = h.trees[last];
  const type = tree ? typeSummary(tree) : 'value';
  const hits = h.count > 1 ? ` · ×${h.count} hits` : '';
  const links = [commandLink('Copy', COPY_COMMAND, [h.uri, h.line, 'value']), commandLink('Open in panel', PANEL_COMMAND, [h.uri, h.line])];
  const head = `**LiveRun** · line ${h.line} · ${escapeMd(type)}${hits} &nbsp;&nbsp; ${links.join(' · ')}`;

  const all = tree ? prettyLines(tree) : [h.values[last]];
  const shown = all.slice(0, HOVER_LINES);
  let out = `${head}\n\n${fence(shown.join('\n'), 'js')}`;
  if (all.length > shown.length) out += `\n\n*… ${all.length - shown.length} more lines. Open in panel to explore the rest.*`;

  if (h.count > 1) {
    const list = h.values.slice(0, HOVER_HITS);
    const width = String(list.length).length;
    const rows = list.map((v, i) => `${String(i + 1).padStart(width)}  ${v}`);
    const rest = h.count - list.length;
    if (rest > 0) rows.push(`… ${rest} more`);
    out += `\n\n**Every hit**\n\n${fence(rows.join('\n'), 'text')}`;
  }
  return out;
}

/** Hover on a failing check: got above want, first difference marked. */
export function failHover(line: number, uri: string, check: Extract<Check, { pass: false }>): string {
  const d = diffCheck(check.got, check.want);
  const copy = commandLink('Copy got', COPY_COMMAND, [uri, line, 'got']);
  let out = `**Failing** · line ${line} · ${escapeMd(d.summary)} &nbsp;&nbsp; ${copy}\n\n`;
  out += diffHtml(d);
  if (d.note) out += `\n\n*${escapeMd(d.note)}*`;
  return out;
}

const GOT_STYLE = 'color:var(--vscode-gitDecoration-deletedResourceForeground);background-color:var(--vscode-diffEditor-removedTextBackground);';
const WANT_STYLE = 'color:var(--vscode-gitDecoration-addedResourceForeground);background-color:var(--vscode-diffEditor-insertedTextBackground);';

/** got and want in one `<pre>`: side by side with their labels when each is one line, else one block under the other. */
export function diffHtml(d: CheckDiff): string {
  const got = capLines(d.got);
  const want = capLines(d.want);
  const rows: string[] = [];
  if (got.length === 1 && want.length <= 1) {
    rows.push(`<b>got </b>  ${lineHtml(got[0], GOT_STYLE)}`);
    if (want.length) rows.push(`<b>want</b>  ${lineHtml(want[0], WANT_STYLE)}`);
  } else {
    rows.push('<b>got</b>', ...got.map((l) => lineHtml(l, GOT_STYLE)));
    if (want.length) rows.push('<b>want</b>', ...want.map((l) => lineHtml(l, WANT_STYLE)));
  }
  return `<pre>${rows.join('\n')}</pre>`;
}

function capLines(lines: Line[]): Line[] {
  if (lines.length <= HOVER_LINES) return lines;
  return [...lines.slice(0, HOVER_LINES), [{ text: `… ${lines.length - HOVER_LINES} more lines` }]];
}

function lineHtml(line: Line, style: string): string {
  return line.map((s) => (s.mark ? `<span style="${style}">${escapeHtml(s.text)}</span>` : escapeHtml(s.text))).join('');
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeMd(s: string): string {
  return s.replace(/[\\`*_[\]<>|]/g, '\\$&');
}

/** A fenced block whose fence is longer than any run of backticks inside. */
export function fence(body: string, lang: string): string {
  const runs = body.match(/`+/g) ?? [];
  const n = Math.max(3, ...runs.map((r) => r.length + 1));
  const f = '`'.repeat(n);
  return `${f}${lang}\n${body}\n${f}`;
}
