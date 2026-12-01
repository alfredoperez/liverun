/** Text for the decorations. Pure, so it is tested without VS Code. */

export const HIT_PREVIEW = 5;
export const HIT_LABEL_MAX = 80;

/** The grey label after a line hit more than once: `×5 · 1, 5, 14, 30, 55`, `×12 · 1, 2, 3, 4, 5…`. */
export function hitLabel(values: string[], count: number): string {
  const shown = values.slice(0, HIT_PREVIEW).join(', ');
  const more = count > HIT_PREVIEW ? '…' : '';
  return truncate(`×${count} · ${shown}${more}`, HIT_LABEL_MAX);
}

export function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
