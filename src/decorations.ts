import * as vscode from 'vscode';
import { hitLabel, hoverMarkdown, truncate } from './labels';
import type { Results } from './runner';

/**
 * Ghost text after each line, per the L1 boards. Colours mirror the Quokka settings in
 * coding-practice/.vscode/settings.json: #ffcc33 on a 10% tint (dark), #b37700 on 18% (light).
 *
 * `after` has no padding, radius, opacity or font-size field; those ride in `textDecoration`,
 * which VS Code writes straight into the CSS rule.
 */

const PILL = 'none; padding: 0 6px; border-radius: 3px';
const SMALL = 'none; font-size: 11px';
const DIM = '; opacity: 0.4';
const MARGIN = '0 0 0 1.2em';

// The value is a `before` on a zero-width range at the end of the line, and the labels that
// follow it (hit count, "from the last run") are `after`s on the same range. At one spot VS Code
// draws every `before` ahead of every `after`, so the order holds whichever type was made first.
const value = (dim: boolean): vscode.DecorationRenderOptions => ({
  before: { fontWeight: 'bold', margin: MARGIN, textDecoration: PILL + (dim ? DIM : '') },
  dark: { before: { color: '#FFCC33', backgroundColor: 'rgba(255, 204, 51, 0.10)' } },
  light: { before: { color: '#B37700', backgroundColor: 'rgba(255, 204, 51, 0.18)' } },
});

const count = (dim: boolean): vscode.DecorationRenderOptions => ({
  after: { margin: '0 0 0 8px', textDecoration: SMALL + (dim ? DIM : '') },
  dark: { after: { color: '#8B7A3A' } },
  light: { after: { color: '#8A6D1F' } },
});

export interface View {
  results: Results;
  stale: boolean;
  /** Set while the buffer does not parse: the line and node's message. */
  compile?: { line: number; message: string };
}

export class Decorations implements vscode.Disposable {
  private readonly count = vscode.window.createTextEditorDecorationType(count(false));
  private readonly countStale = vscode.window.createTextEditorDecorationType(count(true));
  private readonly note = vscode.window.createTextEditorDecorationType({
    after: { margin: '0 0 0 8px', textDecoration: SMALL },
    dark: { after: { color: '#8B949E' } },
    light: { after: { color: '#6E7681' } },
  });
  private readonly value = vscode.window.createTextEditorDecorationType(value(false));
  private readonly valueStale = vscode.window.createTextEditorDecorationType(value(true));
  private readonly error = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    after: { fontWeight: 'bold', margin: MARGIN, textDecoration: PILL },
    dark: { backgroundColor: 'rgba(244, 71, 71, 0.10)', after: { color: '#FF8A80', backgroundColor: 'rgba(244, 71, 71, 0.16)' } },
    light: { backgroundColor: 'rgba(244, 71, 71, 0.08)', after: { color: '#C62828', backgroundColor: 'rgba(244, 71, 71, 0.12)' } },
  });
  private readonly compile = vscode.window.createTextEditorDecorationType({
    after: { margin: MARGIN, textDecoration: SMALL },
    dark: { after: { color: '#FF8A80' } },
    light: { after: { color: '#C62828' } },
  });

  private readonly all = [this.value, this.valueStale, this.error, this.compile, this.count, this.countStale, this.note];

  render(editor: vscode.TextEditor, view: View): void {
    const doc = editor.document;
    const values: vscode.DecorationOptions[] = [];
    const counts: vscode.DecorationOptions[] = [];
    const errors: vscode.DecorationOptions[] = [];
    const notes: vscode.DecorationOptions[] = [];
    const compiles: vscode.DecorationOptions[] = [];
    const endOf = (line: number) => doc.lineAt(line - 1).range.end;
    const fits = (line: number) => line >= 1 && line <= doc.lineCount;

    const lines = [...view.results.keys()].filter(fits).sort((a, b) => a - b);
    let noted = false;
    for (const line of lines) {
      const r = view.results.get(line)!;
      const at = new vscode.Range(endOf(line), endOf(line));
      if ('error' in r) {
        errors.push({
          range: doc.lineAt(line - 1).range,
          hoverMessage: new vscode.MarkdownString().appendCodeblock(r.error, 'text'),
          renderOptions: { after: { contentText: `⊘ ${truncate(r.error, 160)}` } },
        });
        continue;
      }
      const hover = new vscode.MarkdownString(hoverMarkdown(r.values, r.count));
      values.push({ range: at, hoverMessage: hover, renderOptions: { before: { contentText: r.values[r.values.length - 1] } } });
      if (r.count > 1) {
        counts.push({ range: at, renderOptions: { after: { contentText: hitLabel(r.values, r.count) } } });
      }
      if (view.stale && !noted && line !== view.compile?.line) {
        noted = true;
        notes.push({ range: at, renderOptions: { after: { contentText: view.compile ? 'last good run' : 'from the last run' } } });
      }
    }

    if (view.compile && fits(view.compile.line)) {
      const at = endOf(view.compile.line);
      compiles.push({
        range: new vscode.Range(at, at),
        hoverMessage: view.compile.message,
        renderOptions: { after: { contentText: truncate(view.compile.message, 120) } },
      });
    }

    editor.setDecorations(this.value, view.stale ? [] : values);
    editor.setDecorations(this.valueStale, view.stale ? values : []);
    editor.setDecorations(this.error, errors);
    editor.setDecorations(this.compile, compiles);
    editor.setDecorations(this.count, view.stale ? [] : counts);
    editor.setDecorations(this.countStale, view.stale ? counts : []);
    editor.setDecorations(this.note, notes);
  }

  clear(editor: vscode.TextEditor): void {
    for (const t of this.all) editor.setDecorations(t, []);
  }

  dispose(): void {
    for (const t of this.all) t.dispose();
  }
}
