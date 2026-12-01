/** Text for the decorations. Pure, so it is tested without VS Code. */

export const HIT_PREVIEW = 5;
export const HIT_LABEL_MAX = 80;
export const HOVER_MAX = 100;

/** The grey label after a line hit more than once: `×5 · 1, 5, 14, 30, 55`, `×12 · 1, 2, 3, 4, 5…`. */
export function hitLabel(values: string[], count: number): string {
  const shown = values.slice(0, HIT_PREVIEW).join(', ');
  const more = count > HIT_PREVIEW ? '…' : '';
  return truncate(`×${count} · ${shown}${more}`, HIT_LABEL_MAX);
}

/** Markdown for the hover on a value: every value, one per line (capped). */
export function hoverMarkdown(values: string[], count: number): string {
  const head = count > 1 ? `**LiveRun** · ${count} hits\n\n` : '**LiveRun**\n\n';
  const list = values.slice(0, HOVER_MAX);
  const lines = list.map((v, i) => (count > 1 ? `${String(i + 1).padStart(String(list.length).length)}  ${v}` : v));
  const rest = count - list.length;
  const tail = rest > 0 ? `\n… ${rest} more` : '';
  return `${head}\`\`\`text\n${lines.join('\n').replace(/```/g, '`​``')}${tail}\n\`\`\``;
}

export function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
