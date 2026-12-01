import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { lineCheck } from './checks';
import { Decorations, hoverFor } from './decorations';
import { COPY_COMMAND, type CopyWhat, PANEL_COMMAND, valueText } from './hover';
import { SidePanel } from './panel';
import { type Results, type RunOutcome, Runner, TIMEOUT_MS, resolveNodePath } from './runner';
import { inScope as scopeAllows } from './scope';
import { type RunMode, type Status, failingCount, statusView } from './status';

const ENABLED_KEY = 'liverun.enabled';
/** Workspace state: uris turned on, and turned off, by hand. */
const ON_KEY = 'liverun.onFiles';
const OFF_KEY = 'liverun.offFiles';
const SCRATCH_STARTER = "// LiveRun scratch: values show up as you type.\nconst words = ['live', 'run'];\nwords.map((w) => w.toUpperCase());\n";
const STALE_AFTER_MS = 150;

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
  item.command = 'liverun.menu';
  const decorations = new Decorations(context.extensionUri);
  context.subscriptions.push(item, decorations);

  const config = () => vscode.workspace.getConfiguration('liverun');
  /** Auto runs on edit; manual only on Run now. The status bar menu switches it for the session. */
  let runMode: RunMode = config().get<RunMode>('runMode', 'auto') === 'manual' ? 'manual' : 'auto';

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
    const scoped = inScope(doc);
    void vscode.commands.executeCommand('setContext', 'liverun.inScope', enabled && scoped);
    if (!scoped) {
      item.hide();
      return;
    }
    const s = enabled ? states.get(doc.uri.toString()) : undefined;
    if (panel.isOpen && enabled) {
      panel.show(doc.uri, s?.results ?? new Map(), s?.stale ?? false);
      panel.scrollTo(active!.visibleRanges[0]?.start.line ?? 0);
    }
    let status: Status = s?.status ?? { kind: 'idle' };
    if (runMode === 'manual' && status.kind === 'idle') status = { kind: 'manual' };
    const view = statusView(enabled, status, TIMEOUT_MS);
    item.text = view.text;
    item.tooltip = view.tooltip;
    item.color = view.color ? new vscode.ThemeColor(view.color) : undefined;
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
    if (enabled && runMode === 'auto' && inScope(doc)) schedule(doc, 0);
  };

  /** Run now: the active buffer, whatever the run mode; turns LiveRun on if it was off. */
  const runNowActive = async (): Promise<void> => {
    const doc = vscode.window.activeTextEditor?.document;
    if (!inScope(doc)) return;
    await ensureEnabled();
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!panel.isOpen && panelWanted) panel.open();
    await runNow(doc);
  };

  const menu = async (): Promise<void> => {
    type Pick = vscode.QuickPickItem & { run?: () => unknown };
    const mode = (m: RunMode, label: string): Pick => ({
      label: `${runMode === m ? '$(check)' : '$(blank)'} ${label}`,
      run: () => {
        runMode = m;
        if (m === 'auto') runActive();
        else render();
      },
    });
    const items: Pick[] = [
      ...(enabled ? [] : [{ label: '$(zap) Turn LiveRun on', run: () => vscode.commands.executeCommand('liverun.toggle') }]),
      { label: '$(play) Run now', description: '⌥⏎', run: runNowActive },
      { label: '$(layout-sidebar-right) Open side panel', run: () => vscode.commands.executeCommand(PANEL_COMMAND) },
      { label: 'Run mode', kind: vscode.QuickPickItemKind.Separator },
      mode('auto', 'Auto, as you type'),
      mode('manual', 'Manual, run on click'),
      { label: '', kind: vscode.QuickPickItemKind.Separator },
      { label: '$(circle-slash) Turn off for this file', run: () => vscode.commands.executeCommand('liverun.disableForFile') },
    ];
    const picked = await vscode.window.showQuickPick(items, { title: 'LiveRun', placeHolder: 'LiveRun options' });
    await picked?.run?.();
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
    vscode.languages.registerHoverProvider(
      { language: 'typescript' },
      {
        provideHover(doc, pos) {
          if (!enabled || !inScope(doc)) return undefined;
          const s = states.get(doc.uri.toString());
          const md = s && hoverFor(s.results, pos.line + 1, doc.uri.toString());
          return md ? new vscode.Hover(md, doc.lineAt(pos.line).range) : undefined;
        },
      },
    ),
    vscode.commands.registerCommand('liverun.menu', menu),
    vscode.commands.registerCommand('liverun.runNow', runNowActive),
    vscode.window.onDidChangeTextEditorVisibleRanges((e) => {
      if (!panel.isOpen || e.textEditor !== vscode.window.activeTextEditor) return;
      panel.scrollTo(e.visibleRanges[0]?.start.line ?? 0);
    }),
    vscode.window.onDidChangeActiveTextEditor(runActive),
    vscode.window.onDidChangeVisibleTextEditors(render),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (!enabled || e.contentChanges.length === 0 || !inScope(e.document)) return;
      if (runMode === 'manual') {
        const s = stateOf(e.document);
        if (s.status.kind !== 'running') {
          s.stale = s.results.size > 0;
          s.status = { kind: 'manual' };
          render();
        }
        return;
      }
      schedule(e.document, Math.max(0, config().get<number>('debounceMs', 400)));
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      states.delete(doc.uri.toString());
      scratch.delete(doc.uri.toString());
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('liverun.runMode')) runMode = config().get<RunMode>('runMode', 'auto') === 'manual' ? 'manual' : 'auto';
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
          ? { kind: 'done', failing: failingCount(out.results), ms: out.ms }
          : out.kind === 'error'
            ? { kind: 'error', line: out.line, message: out.message }
            : { kind: 'timeout' };
  }
}
