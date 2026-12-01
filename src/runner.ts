import { type ChildProcess, execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import ts from 'typescript';
import { instrument } from './instrument';
import type { ValueTree } from './valueTree';

export type { ValueTree } from './valueTree';

/**
 * Runs a kata buffer and turns its JSON lines into values per line. No VS Code in here,
 * so all of it can be driven from a plain node script or a unit test.
 */

/**
 * One line's hits. `values[i]` is the one-line summary of hit i, `trees[i]` its structured
 * value (`undefined` when the run's tree budget was spent). Both are capped at
 * MAX_VALUES_PER_LINE, the last slot tracking the latest hit; `count` keeps counting.
 */
export type LineResult = { values: string[]; trees: (ValueTree | undefined)[]; count: number } | { error: string };
export type Results = Map<number, LineResult>;

export type RunOutcome =
  /** The file ran to the end. */
  | { kind: 'ok'; results: Results; ms: number }
  /** An uncaught error stopped it; `results` holds the values before it plus the error line. */
  | { kind: 'error'; results: Results; ms: number; line: number; message: string }
  /** Killed after the timeout; `results` holds whatever it reported before. */
  | { kind: 'timeout'; results: Results; ms: number }
  /** Node could not parse it. The caller keeps the last good results. */
  | { kind: 'compile'; ms: number; line: number; message: string }
  /** A newer run or a stop() replaced this one. */
  | { kind: 'cancelled' }
  /** Nothing ran: no node, or it could not be spawned. */
  | { kind: 'failed'; message: string };

export const TIMEOUT_MS = 5000;
/** Lines hit more often than this keep counting but stop storing values. */
export const MAX_VALUES_PER_LINE = 1000;
const MAX_STDERR = 64 * 1024;

// ── pure helpers ─────────────────────────────────────────────────────────

/** `.liverun-<name>.mts` next to the original, so relative imports resolve and it loads as ESM. */
export function tempPathFor(file: string): string {
  return join(dirname(file), `.liverun-${basename(file, extname(file))}.mts`);
}

type Hit = { line: number; value?: string; tree?: ValueTree; error?: string };

/** Collects JSON lines into results. Feed it chunks as they arrive. */
export class OutputParser {
  readonly results: Results = new Map();
  error?: { line: number; message: string };
  hits = 0;
  private rest = '';

  push(chunk: string): void {
    const text = this.rest + chunk;
    const lines = text.split('\n');
    this.rest = lines.pop() ?? '';
    for (const line of lines) this.line(line);
  }

  end(): this {
    if (this.rest) this.line(this.rest);
    this.rest = '';
    return this;
  }

  private line(raw: string): void {
    if (!raw.trim()) return;
    let hit: Hit;
    try {
      hit = JSON.parse(raw) as Hit;
    } catch {
      return;
    }
    if (typeof hit.line !== 'number') return;
    this.hits++;
    if (typeof hit.error === 'string') {
      this.error = { line: hit.line, message: hit.error };
      this.results.set(hit.line, { error: hit.error });
      return;
    }
    if (typeof hit.value !== 'string') return;
    const tree = hit.tree && typeof hit.tree === 'object' ? hit.tree : undefined;
    const prev = this.results.get(hit.line);
    if (prev && 'values' in prev) {
      prev.count++;
      if (prev.values.length < MAX_VALUES_PER_LINE) {
        prev.values.push(hit.value);
        prev.trees.push(tree);
      } else {
        // keep the last value current
        prev.values[prev.values.length - 1] = hit.value;
        prev.trees[prev.trees.length - 1] = tree;
      }
    } else if (!prev) {
      this.results.set(hit.line, { values: [hit.value], trees: [tree], count: 1 });
    }
  }
}

export function parseOutput(stdout: string): OutputParser {
  const p = new OutputParser();
  p.push(stdout);
  return p.end();
}

/** Strip-only mode refused an enum, namespace or parameter property. */
export function needsTypeTransform(stderr: string): boolean {
  return stderr.includes('ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX');
}

/**
 * Node failed to parse the file: a SyntaxError before any output.
 * Returns the line in the temp file (same as the original) and node's message.
 */
export function parseCompileError(stdout: string, stderr: string, tempFile: string): { line: number; message: string } | undefined {
  if (stdout.trim() !== '') return undefined;
  const m = /SyntaxError(?: \[[A-Z_]+\])?: (.+)/.exec(stderr);
  if (!m) return undefined;
  const name = basename(tempFile).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const at = new RegExp(`${name}:(\\d+)`).exec(stderr);
  return { line: at ? Number(at[1]) : 0, message: m[1].trim() };
}

/** The first line of stderr worth showing, for a crash that reported nothing itself. */
export function firstStderrLine(stderr: string): string {
  const lines = stderr.split('\n').map((l) => l.trim());
  return lines.find((l) => /^\w*Error\b/.test(l)) ?? lines.find((l) => l.length > 0) ?? 'node exited with an error';
}

// ── .env ─────────────────────────────────────────────────────────────────

/**
 * Parses a `.env` file: `KEY=value`, `export KEY=value`, `#` comments, single or double
 * quotes (double quotes understand `\n`), ` # comment` after an unquoted value.
 */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(rawLine);
    if (!m) continue;
    let value = m[2].trim();
    const q = value[0];
    if ((q === '"' || q === "'") && value.indexOf(q, 1) > 0) {
      value = value.slice(1, value.indexOf(q, 1));
      if (q === '"') value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t');
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    out[m[1]] = value;
  }
  return out;
}

/** Vars from `<fileDir>/.env`, then `<workspaceRoot>/.env`; the file's folder wins. Missing files are skipped. */
export function dotenvFor(fileDir: string, workspaceRoot?: string): Record<string, string> {
  const dirs = [fileDir];
  if (workspaceRoot && resolve(workspaceRoot) !== resolve(fileDir)) dirs.push(workspaceRoot);
  const out: Record<string, string> = {};
  for (const dir of dirs.reverse()) {
    try {
      Object.assign(out, parseDotenv(readFileSync(join(dir, '.env'), 'utf8')));
    } catch {
      // no .env there
    }
  }
  return out;
}

/** The child's env: `.env` vars under the existing env, which always wins. */
export function childEnv(base: NodeJS.ProcessEnv, fileVars: Record<string, string>): NodeJS.ProcessEnv {
  return { ...fileVars, ...base };
}

/** What resolveNodePath looks at, injectable so tests can pretend to be another OS. */
export interface NodeLookup {
  platform: NodeJS.Platform;
  exists: (path: string) => boolean;
  /** Runs a command and returns its stdout; throws when it fails. */
  exec: (cmd: string, args: string[]) => string;
}

const defaultLookup: NodeLookup = {
  platform: process.platform,
  exists: existsSync,
  exec: (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 3000, windowsHide: true }),
};

const MAC_NODES = ['/opt/homebrew/bin/node', '/usr/local/bin/node'];

/**
 * The setting first. On macOS, Homebrew's node (VS Code's PATH often points at an older nvm
 * one). Then `where node` on Windows or `which node` elsewhere, first line. Last, plain `node`,
 * so spawn resolves it from PATH.
 */
export function resolveNodePath(setting?: string, lookup: NodeLookup = defaultLookup): string {
  if (setting && setting.trim()) return setting.trim();
  if (lookup.platform === 'darwin') {
    const found = MAC_NODES.find((p) => lookup.exists(p));
    if (found) return found;
  }
  try {
    const out = lookup.exec(lookup.platform === 'win32' ? 'where' : 'which', ['node']);
    const first = out.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0);
    if (first) return first;
  } catch {
    // not on PATH as far as the shell knows; let spawn try
  }
  return 'node';
}

const transformFlagSupport = new Map<string, boolean>();

/** Node 22–25 accept `--experimental-transform-types`; Node 26 dropped it ("bad option"). */
export function supportsTransformTypesFlag(nodePath: string): boolean {
  let ok = transformFlagSupport.get(nodePath);
  if (ok === undefined) {
    const res = spawnSync(nodePath, ['--no-warnings', '--experimental-transform-types', '-e', '0'], { timeout: 5000 });
    ok = res.status === 0;
    transformFlagSupport.set(nodePath, ok);
  }
  return ok;
}

/**
 * The fallback when node cannot transform types itself: TypeScript emits plain JS with an
 * inline source map, and `--enable-source-maps` maps stack lines back to the original lines.
 * Probe line numbers are literals in the code, so values are unaffected.
 */
export function transpileTypes(instrumented: string, tempFile: string): string {
  return ts.transpileModule(instrumented, {
    fileName: basename(tempFile),
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ESNext,
      inlineSourceMap: true,
    },
  }).outputText;
}

// ── the runner ───────────────────────────────────────────────────────────

export interface RunOptions {
  file: string;
  source: string;
  nodePath: string;
  timeoutMs?: number;
  /** Where to look for a second `.env`, after the file's own folder. */
  workspaceRoot?: string;
}

interface Attempt {
  stdout: string;
  stderr: string;
  parser: OutputParser;
  code: number | null;
  timedOut: boolean;
  cancelled: boolean;
  ms: number;
  spawnError?: string;
}

export class Runner {
  private child?: ChildProcess;
  private generation = 0;
  /** Settles when the latest run() has finished, temp file deleted. Runs never overlap. */
  private last: Promise<unknown> = Promise.resolve();

  /** Kills the previous run, waits for it to clean up, then runs `source` as if it were `file`. */
  run(opts: RunOptions): Promise<RunOutcome> {
    const gen = ++this.generation;
    this.killChild();
    const p = this.last.then(() => (gen === this.generation ? this.exec(opts, gen) : CANCELLED));
    this.last = p.catch(() => undefined);
    return p;
  }

  /** Kills any run in flight and waits until it has cleaned up. */
  async stop(): Promise<void> {
    this.generation++;
    this.killChild();
    await this.last;
  }

  private killChild(): void {
    const c = this.child;
    if (c && c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
  }

  private async exec(opts: RunOptions, gen: number): Promise<RunOutcome> {
    const temp = tempPathFor(opts.file);
    const env = childEnv(process.env, dotenvFor(dirname(opts.file), opts.workspaceRoot));
    const timeout = opts.timeoutMs ?? TIMEOUT_MS;
    try {
      const instrumented = instrument(opts.source, basename(opts.file));
      writeFileSync(temp, instrumented);
      let a = await this.attempt(opts.nodePath, ['--no-warnings', temp], temp, timeout, gen, env);

      if (!a.cancelled && a.code !== 0 && a.parser.hits === 0 && needsTypeTransform(a.stderr)) {
        if (gen !== this.generation) return CANCELLED;
        if (supportsTransformTypesFlag(opts.nodePath)) {
          a = await this.attempt(opts.nodePath, ['--no-warnings', '--experimental-transform-types', temp], temp, timeout, gen, env);
        } else {
          writeFileSync(temp, transpileTypes(instrumented, temp));
          a = await this.attempt(opts.nodePath, ['--no-warnings', '--enable-source-maps', temp], temp, timeout, gen, env);
        }
      }
      return toOutcome(a, temp);
    } catch (e) {
      return { kind: 'failed', message: e instanceof Error ? e.message : String(e) };
    } finally {
      rmSync(temp, { force: true });
    }
  }

  private attempt(node: string, args: string[], temp: string, timeoutMs: number, gen: number, env: NodeJS.ProcessEnv): Promise<Attempt> {
    return new Promise((resolve) => {
      const started = Date.now();
      const parser = new OutputParser();
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let spawnError: string | undefined;
      const child = spawn(node, args, { cwd: dirname(temp), env, stdio: ['ignore', 'pipe', 'pipe'] });
      this.child = child;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);

      child.stdout!.setEncoding('utf8').on('data', (d: string) => {
        if (stdout.length < 4096) stdout += d;
        parser.push(d);
      });
      child.stderr!.setEncoding('utf8').on('data', (d: string) => {
        if (stderr.length < MAX_STDERR) stderr += d;
      });
      child.on('error', (e) => (spawnError = e.message));
      child.on('close', (code) => {
        clearTimeout(timer);
        parser.end();
        if (this.child === child) this.child = undefined;
        const cancelled = gen !== this.generation;
        resolve({ stdout, stderr, parser, code, timedOut, cancelled, ms: Date.now() - started, spawnError });
      });
    });
  }
}

const CANCELLED: RunOutcome = { kind: 'cancelled' };

function toOutcome(a: Attempt, temp: string): RunOutcome {
  if (a.cancelled) return { kind: 'cancelled' };
  if (a.spawnError && !a.timedOut) return { kind: 'failed', message: a.spawnError };
  const { results, error } = a.parser;
  if (a.timedOut) return { kind: 'timeout', results, ms: a.ms };
  if (error) return { kind: 'error', results, ms: a.ms, line: error.line, message: error.message };
  if (a.code !== 0) {
    const compile = parseCompileError(a.stdout, a.stderr, temp);
    if (compile) return { kind: 'compile', ms: a.ms, ...compile };
    return { kind: 'error', results, ms: a.ms, line: 0, message: firstStderrLine(a.stderr) };
  }
  return { kind: 'ok', results, ms: a.ms };
}

/** Lines that show a value (the status bar's "N values"). */
export function valueLineCount(results: Results): number {
  let n = 0;
  for (const r of results.values()) if ('values' in r) n++;
  return n;
}
