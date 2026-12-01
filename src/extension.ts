import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { lineCheck } from './checks';
import { Decorations } from './decorations';
import { COPY_COMMAND, type CopyWhat, PANEL_COMMAND, valueText } from './hover';
import { SidePanel } from './panel';
import { type Results, type RunOutcome, Runner, TIMEOUT_MS, resolveNodePath, valueLineCount } from './runner';
import { inScope as scopeAllows } from './scope';

const ENABLED_KEY = 'liverun.enabled';
/** Workspace state: uris turned on, and turned off, by hand. */
const ON_KEY = 'liverun.onFiles';
const OFF_KEY = 'liverun.offFiles';
const SCRATCH_STARTER = "// LiveRun scratch: values show up as you type.\nconst words = ['live', 'run'];\nwords.map((w) => w.toUpperCase());\n";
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
  const ws = context.workspaceState;
  const listed = (key: string) => new Set(ws.get<string[]>(key, []));
  const setListed = (key: string, uri: string, present: boolean) => {
    const set = listed(key);
    if (present) set.add(uri);
    else set.delete(uri);
    return ws.update(key, [...set]);
  };
  /** Untitled buffers from "new scratch file": uri → the path they run as, inside `scratchDir`. */
  const scratch = new Map<string, string>();
  let scratchDir: string | undefined;
  let scratchCount = 0;
  const states = new Map<string, DocState>();
  const runner = new Runner();
  let timer: NodeJS.Timeout | undefined;

  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  item.command = 'liverun.toggle';
  const decorations = new Decorations(context.extensionUri);
  context.subscriptions.push(item, decorations);

  const config = () => vscode.workspace.getConfiguration('liverun');

  /** The side panel opens with LiveRun while this is true; closing it by hand sets it false for the session. */
  let panelWanted = config().get<boolean>('sidePanel', true);
  const panel = new SidePanel(context.extensionUri, () => (panelWanted = false));
  context.subscriptions.push(panel);

  const inScope = (doc: vscode.TextDocument | undefined): doc is vscode.TextDocument => {
    if (!doc) return false;
    const key = doc.uri.toString();
    if (scratch.has(key)) return true;
    if (doc.uri.scheme !== 'file') return false;
    return scopeAllows({
      path: doc.uri.fsPath,
      roots: (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
      include: doc.languageId === 'typescript' ? config().get<string[]>('include', []) : [],
      on: listed(ON_KEY).has(key),
      off: listed(OFF_KEY).has(key),
    });
  };

  const workspaceRootOf = (doc: vscode.TextDocument): string | undefined =>
    (vscode.workspace.getWorkspaceFolder(doc.uri) ?? vscode.workspace.workspaceFolders?.[0])?.uri.fsPath;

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
    const active = vscode.window.activeTextEditor;
    const doc = active?.document;
    if (!inScope(doc)) {
      item.hide();
      return;
    }
    const s = enabled ? states.get(doc.uri.toString()) : undefined;
    if (panel.isOpen && enabled) {
      panel.show(doc.uri, s?.results ?? new Map(), s?.stale ?? false);
      panel.scrollTo(active!.visibleRanges[0]?.start.line ?? 0);
    }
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
    const file = scratch.get(doc.uri.toString()) ?? doc.uri.fsPath;
    const out = await runner.run({ file, source: doc.getText(), nodePath, workspaceRoot: workspaceRootOf(doc) });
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
    if (enabled && panelWanted && !panel.isOpen && inScope(doc)) panel.open();
    render();
    if (enabled && inScope(doc)) schedule(doc, 0);
  };

  const turnOff = async (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    await runner.stop();
    states.clear();
    panel.close();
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
      const key = editor.document.uri.toString();
      await setListed(OFF_KEY, key, false);
      await setListed(ON_KEY, key, true);
      await ensureEnabled();
      runActive();
    }),
    vscode.commands.registerCommand('liverun.disableForFile', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const key = editor.document.uri.toString();
      if (timer) clearTimeout(timer);
      timer = undefined;
      await runner.stop();
      scratch.delete(key);
      await setListed(ON_KEY, key, false);
      if (editor.document.uri.scheme === 'file') await setListed(OFF_KEY, key, true);
      states.delete(key);
      render();
    }),
    vscode.commands.registerCommand('liverun.newScratch', async () => {
      if (!scratchDir) scratchDir = mkdtempSync(join(tmpdir(), 'liverun-scratch-'));
      const doc = await vscode.workspace.openTextDocument({ language: 'typescript', content: SCRATCH_STARTER });
      scratch.set(doc.uri.toString(), join(scratchDir, `scratch-${++scratchCount}.ts`));
      await vscode.window.showTextDocument(doc);
      await ensureEnabled();
      runActive();
    }),
    vscode.commands.registerCommand(COPY_COMMAND, async (uri: string, line: number, what: CopyWhat = 'value') => {
      const r = states.get(uri)?.results.get(line);
      if (!r || !('values' in r)) return;
      const last = r.values.length - 1;
      const check = what === 'got' ? lineCheck(r) : undefined;
      const text = check ? check.got : valueText(r.trees[last], r.values[last]);
      await vscode.env.clipboard.writeText(text);
      void vscode.window.setStatusBarMessage(`LiveRun: copied line ${line}`, 2000);
    }),
    vscode.commands.registerCommand('liverun.togglePanel', () => {
      if (panel.isOpen) {
        panelWanted = false;
        panel.close();
        return;
      }
      panelWanted = true;
      panel.open();
      render();
    }),
    vscode.commands.registerCommand(PANEL_COMMAND, (_uri?: string, line?: number) => {
      panelWanted = true;
      panel.open();
      render();
      if (typeof line === 'number') panel.focus(line);
    }),
    vscode.window.onDidChangeTextEditorVisibleRanges((e) => {
      if (!panel.isOpen || e.textEditor !== vscode.window.activeTextEditor) return;
      panel.scrollTo(e.visibleRanges[0]?.start.line ?? 0);
    }),
    vscode.window.onDidChangeActiveTextEditor(runActive),
    vscode.window.onDidChangeVisibleTextEditors(render),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (!enabled || e.contentChanges.length === 0 || !inScope(e.document)) return;
      schedule(e.document, Math.max(0, config().get<number>('debounceMs', 400)));
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      states.delete(doc.uri.toString());
      scratch.delete(doc.uri.toString());
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('liverun.sidePanel')) {
        panelWanted = config().get<boolean>('sidePanel', true);
        if (!panelWanted) panel.close();
      }
      if (e.affectsConfiguration('liverun')) runActive();
    }),
    {
      dispose: () => {
        void runner.stop().finally(() => {
          if (scratchDir) rmSync(scratchDir, { recursive: true, force: true });
        });
      },
    },
  );

  async function ensureEnabled(): Promise<void> {
    if (enabled) return;
    enabled = true;
    await context.globalState.update(ENABLED_KEY, enabled);
  }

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
