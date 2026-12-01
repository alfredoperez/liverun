import * as vscode from 'vscode';
import { Decorations } from './decorations';
import { type Results, type RunOutcome, Runner, TIMEOUT_MS, resolveNodePath, valueLineCount } from './runner';

const ENABLED_KEY = 'liverun.enabled';
const STALE_AFTER_MS = 150;

type Status =
  | { kind: 'idle' }
  | { kind: 'done'; values: number; ms: number }
  | { kind: 'running' }
  | { kind: 'error'; line: number; message: string }
  | { kind: 'timeout' }
  | { kind: 'compile'; line: number; message: string }
  | { kind: 'failed'; message: string };

/** What LiveRun knows about one document. */
export interface DocState {
  results: Results;
  /** Values are from an older version of the buffer (a run is in flight, or the last one did not parse). */
  stale: boolean;
  compile?: { line: number; message: string };
  status: Status;
}

export function activate(context: vscode.ExtensionContext): void {
  let enabled = context.globalState.get<boolean>(ENABLED_KEY, true);
  const enabledFiles = new Set<string>();
  const states = new Map<string, DocState>();
  const runner = new Runner();
  let timer: NodeJS.Timeout | undefined;

  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  item.command = 'liverun.toggle';
  const decorations = new Decorations();
  context.subscriptions.push(item, decorations);

  const config = () => vscode.workspace.getConfiguration('liverun');

  const inScope = (doc: vscode.TextDocument | undefined): doc is vscode.TextDocument => {
    if (!doc || doc.uri.scheme !== 'file') return false;
    if (enabledFiles.has(doc.uri.toString())) return true;
    if (doc.languageId !== 'typescript') return false;
    return matchesRegex(doc.uri.fsPath, config().get<string>('fileRegex', 'coding-practice.*\\.ts$'));
  };

  const stateOf = (doc: vscode.TextDocument): DocState => {
    const key = doc.uri.toString();
    let s = states.get(key);
    if (!s) states.set(key, (s = { results: new Map(), stale: false, status: { kind: 'idle' } }));
    return s;
  };

  const render = (): void => {
    for (const editor of vscode.window.visibleTextEditors) {
      const s = enabled && inScope(editor.document) ? states.get(editor.document.uri.toString()) : undefined;
      if (s) decorations.render(editor, s);
      else decorations.clear(editor);
    }
    const doc = vscode.window.activeTextEditor?.document;
    if (!inScope(doc)) {
      item.hide();
      return;
    }
    const s = enabled ? states.get(doc.uri.toString()) : undefined;
    const view = statusView(enabled, s?.status ?? { kind: 'idle' });
    item.text = view.text;
    item.tooltip = view.tooltip;
    item.color = view.color;
    item.show();
  };

  const runNow = async (doc: vscode.TextDocument): Promise<void> => {
    if (!enabled || !inScope(doc) || doc.isClosed) return;
    const nodePath = resolveNodePath(config().get<string>('nodePath', ''));
    const s = stateOf(doc);
    if (!nodePath) {
      s.status = { kind: 'failed', message: 'node not found. Set liverun.nodePath.' };
      render();
      return;
    }
    s.status = { kind: 'running' };
    render();
    // Dim only runs you can notice; a 60 ms run should not flash the values on every pause.
    const dim = setTimeout(() => {
      s.stale = true;
      render();
    }, STALE_AFTER_MS);
    const out = await runner.run({ file: doc.uri.fsPath, source: doc.getText(), nodePath });
    clearTimeout(dim);
    apply(s, out);
    render();
  };

  const schedule = (doc: vscode.TextDocument, delay: number): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void runNow(doc);
    }, delay);
  };

  const runActive = (): void => {
    const doc = vscode.window.activeTextEditor?.document;
    render();
    if (enabled && inScope(doc)) schedule(doc, 0);
  };

  const turnOff = async (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    await runner.stop();
    states.clear();
    render();
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('liverun.toggle', async () => {
      enabled = !enabled;
      await context.globalState.update(ENABLED_KEY, enabled);
      if (enabled) runActive();
      else await turnOff();
    }),
    vscode.commands.registerCommand('liverun.enableForFile', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      enabledFiles.add(editor.document.uri.toString());
      if (!enabled) {
        enabled = true;
        await context.globalState.update(ENABLED_KEY, enabled);
      }
      runActive();
    }),
    vscode.window.onDidChangeActiveTextEditor(runActive),
    vscode.window.onDidChangeVisibleTextEditors(render),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (!enabled || e.contentChanges.length === 0 || !inScope(e.document)) return;
      schedule(e.document, Math.max(0, config().get<number>('debounceMs', 400)));
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => states.delete(doc.uri.toString())),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('liverun')) runActive();
    }),
    { dispose: () => void runner.stop() },
  );

  runActive();
}

export function deactivate(): void {}

function apply(s: DocState, out: RunOutcome): void {
  switch (out.kind) {
    case 'cancelled':
      return;
    case 'failed':
      s.stale = false;
      s.status = { kind: 'failed', message: out.message };
      return;
    case 'compile':
      // Keep the last good values, dimmed.
      s.stale = true;
      s.compile = { line: out.line, message: out.message };
      s.status = { kind: 'compile', line: out.line, message: out.message };
      return;
    default:
      s.results = out.results;
      s.stale = false;
      s.compile = undefined;
      s.status =
        out.kind === 'ok'
          ? { kind: 'done', values: valueLineCount(out.results), ms: out.ms }
          : out.kind === 'error'
            ? { kind: 'error', line: out.line, message: out.message }
            : { kind: 'timeout' };
  }
}

/** Status bar wording, per the StatusBar board. */
function statusView(enabled: boolean, status: Status): { text: string; tooltip: string; color?: vscode.ThemeColor } {
  if (!enabled) {
    return { text: '$(zap) LiveRun off', tooltip: 'LiveRun is off. Click to turn on.', color: new vscode.ThemeColor('disabledForeground') };
  }
  const error = new vscode.ThemeColor('errorForeground');
  switch (status.kind) {
    case 'idle':
      return { text: '$(zap) LiveRun', tooltip: 'LiveRun is on. Click to turn off.' };
    case 'done':
      return {
        text: `$(zap) LiveRun · ${status.values} ${status.values === 1 ? 'value' : 'values'} · ${status.ms} ms`,
        tooltip: 'LiveRun is on. Click to turn off.',
      };
    case 'running':
      return { text: '$(sync~spin) LiveRun · running…', tooltip: 'LiveRun is running this file. Click to turn off.' };
    case 'error':
      return {
        text: status.line > 0 ? `$(error) LiveRun · error on line ${status.line}` : '$(error) LiveRun · error',
        tooltip: status.message,
        color: error,
      };
    case 'timeout':
      return {
        text: `$(clock) LiveRun · stopped after ${TIMEOUT_MS / 1000} s`,
        tooltip: `The file ran longer than ${TIMEOUT_MS / 1000} s and was stopped. An endless loop?`,
        color: new vscode.ThemeColor('charts.orange'),
      };
    case 'compile':
      return {
        text: `$(error) LiveRun · syntax error on line ${status.line}, showing last good values`,
        tooltip: status.message,
        color: error,
      };
    case 'failed':
      return { text: '$(error) LiveRun · could not run', tooltip: status.message, color: error };
  }
}

function matchesRegex(path: string, pattern: string): boolean {
  try {
    return new RegExp(pattern).test(path.replace(/\\/g, '/'));
  } catch {
    return false;
  }
}
