import * as vscode from 'vscode';

type State = 'idle' | 'off';

const ENABLED_KEY = 'livets.enabled';

export function activate(context: vscode.ExtensionContext): void {
  let enabled = context.globalState.get<boolean>(ENABLED_KEY, true);
  const enabledFiles = new Set<string>();

  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  item.command = 'livets.toggle';
  context.subscriptions.push(item);

  const inScope = (editor: vscode.TextEditor | undefined): boolean => {
    if (!editor) return false;
    const doc = editor.document;
    if (enabledFiles.has(doc.uri.toString())) return true;
    if (doc.languageId !== 'typescript') return false;
    return matchesRegex(doc.uri.fsPath);
  };

  const render = (): void => {
    if (!inScope(vscode.window.activeTextEditor)) {
      item.hide();
      return;
    }
    const state: State = enabled ? 'idle' : 'off';
    item.text = state === 'off' ? '$(zap) livets off' : '$(zap) livets';
    item.tooltip = state === 'off' ? 'livets is off. Click to turn on.' : 'livets is idle. Click to turn off.';
    item.color = state === 'off' ? new vscode.ThemeColor('disabledForeground') : undefined;
    item.show();
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('livets.toggle', async () => {
      enabled = !enabled;
      await context.globalState.update(ENABLED_KEY, enabled);
      render();
    }),
    vscode.commands.registerCommand('livets.enableForFile', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      enabledFiles.add(editor.document.uri.toString());
      if (!enabled) {
        enabled = true;
        void context.globalState.update(ENABLED_KEY, enabled);
      }
      render();
    }),
    vscode.window.onDidChangeActiveTextEditor(render),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('livets')) render();
    }),
  );

  render();
}

export function deactivate(): void {}

function matchesRegex(path: string): boolean {
  const pattern = vscode.workspace.getConfiguration('livets').get<string>('fileRegex', 'coding-practice.*\\.ts$');
  try {
    return new RegExp(pattern).test(path.replace(/\\/g, '/'));
  } catch {
    return false;
  }
}
