import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import * as vscode from 'vscode';
import { type PanelRow, editorLineHeight, panelRows } from './panelModel';
import type { Results } from './runner';

/** Height of VS Code's breadcrumb bar above the editor's first line. */
const BREADCRUMB_HEIGHT = 22;

/**
 * The side panel (Panel board): a webview beside the editor with one row per source line that
 * has a value, lined up with the editor and scrolled with it. The webview is plain HTML/CSS/JS
 * in `media/`; this side only builds the rows (see panelModel.ts) and passes messages.
 */

type ToWebview =
  | { type: 'rows'; file: string; rows: PanelRow[]; stale: boolean; lineHeight: number; fontSize: number; offset: number }
  | { type: 'scroll'; top: number }
  | { type: 'focus'; line: number };

type FromWebview = { type: 'reveal'; line: number } | { type: 'ready' };

export class SidePanel implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private uri?: vscode.Uri;
  private last?: ToWebview & { type: 'rows' };
  private top = 0;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    /** Called when the owner closes the panel by hand. */
    private readonly onClosed: () => void,
  ) {}

  get isOpen(): boolean {
    return this.panel !== undefined;
  }

  /** Opens the panel beside the editor, keeping focus in the editor. */
  open(): void {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Beside, true);
      return;
    }
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    const panel = vscode.window.createWebviewPanel(
      'liverun.panel',
      'LiveRun',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, localResourceRoots: [media], retainContextWhenHidden: true },
    );
    panel.iconPath = vscode.Uri.joinPath(media, 'pass-light.svg');
    panel.webview.html = this.html(panel.webview, media);
    panel.webview.onDidReceiveMessage((m: FromWebview) => this.receive(m), undefined, this.disposables);
    panel.onDidDispose(
      () => {
        const byHand = this.panel !== undefined;
        this.panel = undefined;
        if (byHand) this.onClosed();
      },
      undefined,
      this.disposables,
    );
    this.panel = panel;
  }

  close(): void {
    const p = this.panel;
    this.panel = undefined;
    p?.dispose();
  }

  /** Shows `results` for the document at `uri`. */
  show(uri: vscode.Uri, results: Results, stale: boolean): void {
    this.uri = uri;
    const editor = vscode.workspace.getConfiguration('editor', uri);
    const fontSize = editor.get<number>('fontSize', 13);
    this.last = {
      type: 'rows',
      file: basename(uri.path),
      rows: panelRows(results),
      stale,
      fontSize,
      lineHeight: editorLineHeight(fontSize, editor.get<number>('lineHeight', 0), process.platform),
      // The editor's first line sits under its breadcrumb bar when that is on; rows start level with it.
      offset: vscode.workspace.getConfiguration('breadcrumbs').get<boolean>('enabled', true) ? BREADCRUMB_HEIGHT : 0,
    };
    this.post(this.last);
  }

  /** The editor's first visible line (0-based) moved. */
  scrollTo(top: number): void {
    this.top = top;
    this.post({ type: 'scroll', top });
  }

  /** Flashes a line's row, opening its tree. */
  focus(line: number): void {
    this.post({ type: 'focus', line });
  }

  private post(m: ToWebview): void {
    void this.panel?.webview.postMessage(m);
  }

  private receive(m: FromWebview): void {
    if (m.type === 'ready') {
      if (this.last) this.post(this.last);
      this.post({ type: 'scroll', top: this.top });
      return;
    }
    if (m.type === 'reveal' && this.uri && Number.isInteger(m.line)) void this.reveal(this.uri, m.line);
  }

  /** Puts the cursor on `line` in the editor showing `uri`, scrolled into view. */
  private async reveal(uri: vscode.Uri, line: number): Promise<void> {
    const shown = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === uri.toString());
    const doc = shown?.document ?? (await vscode.workspace.openTextDocument(uri));
    const at = new vscode.Position(Math.min(Math.max(0, line - 1), doc.lineCount - 1), 0);
    const editor = await vscode.window.showTextDocument(doc, { viewColumn: shown?.viewColumn, selection: new vscode.Range(at, at) });
    editor.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = randomBytes(16).toString('base64');
    const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'panel.css'));
    const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'panel.js'));
    const csp = `default-src 'none'; style-src ${webview.cspSource}; img-src ${webview.cspSource}; script-src 'nonce-${nonce}';`;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${css}">
<title>LiveRun</title>
</head>
<body>
<div class="bar">
  <span class="tools"><span class="file" id="file"></span><button id="collapse" type="button" title="Collapse all" aria-label="Collapse all">⊟</button></span>
</div>
<main id="viewport"><div id="rows" role="tree" aria-label="Values by line"></div><p id="empty" class="empty" hidden>No values yet. Values from top-level expressions, console.log and //? lines show up here.</p></main>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }

  dispose(): void {
    this.close();
    for (const d of this.disposables) d.dispose();
  }
}
