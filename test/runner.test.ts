import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  MAX_VALUES_PER_LINE,
  Runner,
  childEnv,
  dotenvFor,
  firstStderrLine,
  needsTypeTransform,
  parseCompileError,
  parseDotenv,
  parseOutput,
  resolveNodePath,
  tempPathFor,
  valueLineCount,
} from '../src/runner';

const ENUM_STDERR = `file:///k/.liverun-kata.mts:1
enum C { A, B }
^^^^^^^^^^^^^^^

SyntaxError [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]: TypeScript enum is not supported in strip-only mode
    at parseTypeScript (node:internal/modules/typescript:57:40) {
  code: 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX'
}`;

const SYNTAX_STDERR = `node:internal/modules/run_main:107
    triggerUncaughtException(
    ^

file:///k/.liverun-kata.mts:2
words.map((w) => w.toUpperCase();
                                ^

SyntaxError [ERR_INVALID_TYPESCRIPT_SYNTAX]: Expected ',', got ';'
    at parseTypeScript (node:internal/modules/typescript:61:36)`;

describe('parseOutput', () => {
  it('groups hits by line, in order, and counts repeats', () => {
    const p = parseOutput('{"line":3,"value":"1"}\n{"line":3,"value":"5"}\n{"line":8,"value":"✅ 2"}\n');
    expect(p.results.get(3)).toMatchObject({ values: ['1', '5'], count: 2 });
    expect(p.results.get(8)).toMatchObject({ values: ['✅ 2'], count: 1 });
    expect(valueLineCount(p.results)).toBe(2);
  });

  it('keeps each hit\'s structured value next to its summary', () => {
    const p = parseOutput('{"line":2,"value":"[1]","tree":{"kind":"array","length":1,"items":[{"kind":"number","value":1}]}}\n{"line":2,"value":"2"}\n');
    expect(p.results.get(2)).toEqual({
      values: ['[1]', '2'],
      trees: [{ kind: 'array', length: 1, items: [{ kind: 'number', value: 1 }] }, undefined],
      count: 2,
    });
  });

  it('records an error on its line and keeps earlier values', () => {
    const p = parseOutput('{"line":4,"value":"\\"Lima\\""}\n{"line":5,"error":"TypeError: boom"}\n');
    expect(p.results.get(4)).toMatchObject({ values: ['"Lima"'], count: 1 });
    expect(p.results.get(5)).toEqual({ error: 'TypeError: boom' });
    expect(p.error).toEqual({ line: 5, message: 'TypeError: boom' });
  });

  it('copes with lines split across chunks and ignores junk', () => {
    const p = parseOutput('');
    p.push('{"line":1,"va');
    p.push('lue":"42"}\nnot json\n{"line":2,');
    p.push('"value":"x"}');
    p.end();
    expect([...p.results.keys()]).toEqual([1, 2]);
  });

  it('caps stored values per line but keeps counting and keeps the last value', () => {
    const out = Array.from({ length: MAX_VALUES_PER_LINE + 10 }, (_, i) => `{"line":1,"value":"${i}"}`).join('\n');
    const r = parseOutput(out).results.get(1) as { values: string[]; count: number };
    expect(r.count).toBe(MAX_VALUES_PER_LINE + 10);
    expect(r.values).toHaveLength(MAX_VALUES_PER_LINE);
    expect(r.values.at(-1)).toBe(String(MAX_VALUES_PER_LINE + 9));
  });
});

describe('.env', () => {
  it('parses keys, export, quotes, comments and inline comments', () => {
    const text = '# comment\nA=1\nexport B = two words # note\nC="line\\nnext"\nD=\'single # kept\'\nbad line\nE=\n';
    expect(parseDotenv(text)).toEqual({ A: '1', B: 'two words', C: 'line\nnext', D: 'single # kept', E: '' });
  });

  it('reads the file folder over the workspace root, and never overrides the real env', () => {
    const root = mkdtempSync(join(tmpdir(), 'liverun-env-'));
    try {
      const sub = join(root, 'katas');
      mkdirSync(sub);
      writeFileSync(join(root, '.env'), 'ROOT_ONLY=root\nSHARED=root\nHOME=from-file\n');
      writeFileSync(join(sub, '.env'), 'SHARED=folder\n');
      const vars = dotenvFor(sub, root);
      expect(vars).toEqual({ ROOT_ONLY: 'root', SHARED: 'folder', HOME: 'from-file' });
      const env = childEnv({ HOME: '/real' }, vars);
      expect(env).toEqual({ ROOT_ONLY: 'root', SHARED: 'folder', HOME: '/real' });
      expect(dotenvFor(join(root, 'nowhere'))).toEqual({});
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('retry and compile decisions', () => {
  it('retries only on unsupported TypeScript syntax', () => {
    expect(needsTypeTransform(ENUM_STDERR)).toBe(true);
    expect(needsTypeTransform(SYNTAX_STDERR)).toBe(false);
  });

  it('reads a compile error line and message from stderr', () => {
    expect(parseCompileError('', SYNTAX_STDERR, '/k/.liverun-kata.mts')).toEqual({ line: 2, message: "Expected ',', got ';'" });
  });

  it('is not a compile error once the file printed something', () => {
    expect(parseCompileError('{"line":1,"value":"1"}\n', SYNTAX_STDERR, '/k/.liverun-kata.mts')).toBeUndefined();
  });

  it('picks the error line out of a raw crash', () => {
    expect(firstStderrLine('\nfile:///x:1\n\nRangeError: Maximum call stack size exceeded\n    at f')).toBe(
      'RangeError: Maximum call stack size exceeded',
    );
  });

  it('names the temp file after the kata, next to it', () => {
    expect(tempPathFor('/k/katas/2026-07-27.ts')).toBe('/k/katas/.liverun-2026-07-27.mts');
  });
});

describe('resolveNodePath', () => {
  type Call = { cmd: string; args: string[] };
  const lookup = (platform: NodeJS.Platform, files: string[], out: string | Error, calls: Call[] = []) => ({
    platform,
    exists: (p: string) => files.includes(p),
    exec: (cmd: string, args: string[]) => {
      calls.push({ cmd, args });
      if (out instanceof Error) throw out;
      return out;
    },
  });

  it('uses the setting first, trimmed, without looking further', () => {
    const calls: Call[] = [];
    expect(resolveNodePath('  /x/node ', lookup('darwin', ['/opt/homebrew/bin/node'], '/y/node', calls))).toBe('/x/node');
    expect(calls).toEqual([]);
  });

  it('on macOS prefers Homebrew, then /usr/local, before PATH', () => {
    expect(resolveNodePath('', lookup('darwin', ['/opt/homebrew/bin/node', '/usr/local/bin/node'], '/nvm/node'))).toBe('/opt/homebrew/bin/node');
    expect(resolveNodePath('', lookup('darwin', ['/usr/local/bin/node'], '/nvm/node'))).toBe('/usr/local/bin/node');
    expect(resolveNodePath('', lookup('darwin', [], '/nvm/node\n'))).toBe('/nvm/node');
  });

  it('on Windows asks `where node` and takes the first line', () => {
    const calls: Call[] = [];
    const out = 'C:\\Program Files\\nodejs\\node.exe\r\nC:\\other\\node.exe\r\n';
    expect(resolveNodePath(undefined, lookup('win32', ['/opt/homebrew/bin/node'], out, calls))).toBe('C:\\Program Files\\nodejs\\node.exe');
    expect(calls).toEqual([{ cmd: 'where', args: ['node'] }]);
  });

  it('on Linux skips the macOS paths and asks `which node`', () => {
    const calls: Call[] = [];
    expect(resolveNodePath(undefined, lookup('linux', ['/opt/homebrew/bin/node'], '/usr/bin/node\n', calls))).toBe('/usr/bin/node');
    expect(calls).toEqual([{ cmd: 'which', args: ['node'] }]);
  });

  it('falls back to plain `node` when the lookup fails or prints nothing', () => {
    expect(resolveNodePath('', lookup('linux', [], new Error('not found')))).toBe('node');
    expect(resolveNodePath('', lookup('win32', [], '\r\n'))).toBe('node');
  });
});

describe('Runner (spawns node)', () => {
  const node = resolveNodePath(process.env.LIVERUN_NODE)!;
  const dir = mkdtempSync(join(tmpdir(), 'liverun-runner-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'kata.ts');
  const leftovers = () => readdirSync(dir).filter((f) => f.startsWith('.liverun-'));

  it('renders console.log strings unquoted and expression strings quoted', async () => {
    const out = await new Runner().run({ file, nodePath: node, source: 'console.log("✅ 2");\n"kata";\nconst s = "x"; //?\n' });
    expect(out.kind).toBe('ok');
    if (out.kind !== 'ok') return;
    expect(out.results.get(1)).toMatchObject({ values: ['✅ 2'], count: 1 });
    expect(out.results.get(2)).toMatchObject({ values: ['"kata"'], count: 1 });
    expect(out.results.get(3)).toMatchObject({ values: ['x'], count: 1 });
    expect(leftovers()).toEqual([]);
  });

  it('carries the structured value through Results', async () => {
    const out = await new Runner().run({ file, nodePath: node, source: 'const o = { a: [1, { b: new Set([2]) }] };\no;\n' });
    expect(out.kind).toBe('ok');
    if (out.kind !== 'ok') return;
    const r = out.results.get(2);
    expect(r).toEqual({
      values: ['{ a: [1, { b: Set(1) { 2 } }] }'],
      trees: [
        {
          kind: 'object',
          size: 1,
          entries: [
            {
              key: 'a',
              value: {
                kind: 'array',
                length: 2,
                items: [
                  { kind: 'number', value: 1 },
                  { kind: 'object', size: 1, entries: [{ key: 'b', value: { kind: 'set', size: 1, items: [{ kind: 'number', value: 2 }] } }] },
                ],
              },
            },
          ],
        },
      ],
      count: 1,
    });
  });

  it('passes .env vars from the file folder and the workspace root to the run', async () => {
    const root = mkdtempSync(join(tmpdir(), 'liverun-envrun-'));
    try {
      const sub = join(root, 'katas');
      mkdirSync(sub);
      writeFileSync(join(root, '.env'), 'LR_ROOT=root\nLR_SHARED=root\n');
      writeFileSync(join(sub, '.env'), 'LR_SHARED=folder\nPATH=/nowhere\n');
      const out = await new Runner().run({
        file: join(sub, 'kata.ts'),
        workspaceRoot: root,
        nodePath: node,
        source: 'process.env.LR_ROOT;\nprocess.env.LR_SHARED;\nprocess.env.PATH === "/nowhere";\n',
      });
      expect(out.kind).toBe('ok');
      if (out.kind !== 'ok') return;
      expect(out.results.get(1)).toMatchObject({ values: ['"root"'] });
      expect(out.results.get(2)).toMatchObject({ values: ['"folder"'] });
      expect(out.results.get(3)).toMatchObject({ values: ['false'] });
      expect(readdirSync(sub).filter((f) => f.startsWith('.liverun-'))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('runs a file with an enum through the retry', async () => {
    const out = await new Runner().run({ file, nodePath: node, source: 'enum C { A, B }\nC.B;\nconst o: any = undefined;\no.boom;\n' });
    expect(out.kind).toBe('error');
    if (out.kind !== 'error') return;
    expect(out.results.get(2)).toMatchObject({ values: ['1'], count: 1 });
    expect(out.line).toBe(4);
    expect(leftovers()).toEqual([]);
  });

  it('reports a syntax error as a compile error', async () => {
    const out = await new Runner().run({ file, nodePath: node, source: 'const a = 1;\nconst b = ;\n' });
    expect(out).toMatchObject({ kind: 'compile', line: 2 });
  });

  it('kills an endless loop at the timeout and keeps earlier values', async () => {
    const out = await new Runner().run({ file, nodePath: node, timeoutMs: 1000, source: '1 + 1;\nwhile (true) {}\n' });
    expect(out.kind).toBe('timeout');
    if (out.kind !== 'timeout') return;
    expect(out.results.get(1)).toMatchObject({ values: ['2'], count: 1 });
    expect(leftovers()).toEqual([]);
  });

  it('a new run cancels the one in flight, leaving one node process', async () => {
    const r = new Runner();
    const first = r.run({ file, nodePath: node, source: 'while (true) {}\n' });
    const second = r.run({ file, nodePath: node, source: '40 + 2;\n' });
    expect((await first).kind).toBe('cancelled');
    const out = await second;
    expect(out.kind).toBe('ok');
    expect(leftovers()).toEqual([]);
    expect(pgrep(dir)).toBe('');
  });

  it('fails cleanly when node is missing', async () => {
    const out = await new Runner().run({ file, nodePath: join(dir, 'no-node'), source: '1;\n' });
    expect(out.kind).toBe('failed');
    expect(existsSync(tempPathFor(file))).toBe(false);
  });
});

function pgrep(pattern: string): string {
  try {
    return execFileSync('pgrep', ['-f', pattern], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}
