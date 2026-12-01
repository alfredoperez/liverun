import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { instrument } from '../src/instrument';

type Hit = { line: number; value?: string; error?: string };

/** A node that strips types natively: LIVERUN_NODE, else the first candidate on v22.18+. */
const NODE = (() => {
  const candidates = [process.env.LIVERUN_NODE, '/opt/homebrew/bin/node', 'node'].filter(Boolean) as string[];
  for (const bin of candidates) {
    if (bin.startsWith('/') && !existsSync(bin)) continue;
    try {
      const [major, minor] = execFileSync(bin, ['-p', 'process.versions.node']).toString().trim().split('.').map(Number);
      if (major > 22 || (major === 22 && minor >= 18)) return bin;
    } catch {
      continue;
    }
  }
  throw new Error('No node with native type stripping found. Set LIVERUN_NODE.');
})();

const dir = mkdtempSync(join(tmpdir(), 'liverun-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(fixture: string): { hits: Hit[]; status: number | null; stderr: string } {
  const source = readFileSync(join(__dirname, 'fixtures', fixture), 'utf8');
  const file = join(dir, fixture);
  writeFileSync(file, instrument(source, fixture));
  const res = spawnSync(NODE, ['--no-warnings', file], { cwd: dir, encoding: 'utf8', timeout: 10_000 });
  const lines = res.stdout.split('\n').filter((l) => l.length > 0);
  return { hits: lines.map((l) => JSON.parse(l) as Hit), status: res.status, stderr: res.stderr };
}

const v = (line: number, value: string): Hit => ({ line, value });

describe(`instrument (run with ${NODE})`, () => {
  it('reports plain top-level expressions, skips assignments and quiet calls', () => {
    const { hits, status } = run('01-expressions.ts');
    expect(status).toBe(0);
    expect(hits).toEqual([
      v(7, '[1, 1, 2, 3, 4, 5, 6, 9]'),
      v(8, '[4, 2, 6]'),
      v(9, '31'),
      v(10, '"kata"'),
      v(11, '"long"'),
      v(15, '10'),
      v(17, 'undefined'),
      v(18, '[Function (anonymous)]'),
    ]);
  });

  it('reports a //? line inside a loop once per iteration', () => {
    const { hits } = run('02-loop.ts');
    expect(hits).toEqual([v(6, '1'), v(6, '4'), v(6, '9'), v(6, '16'), v(6, '25'), v(10, '[1, 4, 9, 16, 25]')]);
  });

  it('turns console.log into reports, nested or top level, args joined by a space', () => {
    const { hits, stderr } = run('03-foreach-log.ts');
    expect(hits).toEqual([v(8, 'a 10'), v(8, 'b 5'), v(10, 'total: 15'), v(11, "{ category: 'a', amount: 10 }")]);
    expect(stderr).toBe('');
  });

  it('keeps top-level await working', () => {
    const { hits, status } = run('04-top-level-await.ts');
    expect(status).toBe(0);
    expect(hits).toEqual([v(11, '70'), v(12, '40'), v(13, '41')]);
  });

  it('reports //? inside a function on every call, strings unquoted', () => {
    const { hits } = run('05-probe-in-function.ts');
    expect(hits).toEqual([
      v(4, 'hello world'),
      v(5, 'hello-world'),
      v(8, '"hello-world"'),
      v(4, 'two  sums'),
      v(5, 'two-sums'),
      v(9, '"two-sums"'),
      v(4, 'kata'),
      v(5, 'kata'),
      v(10, '"kata"'),
    ]);
  });

  it('reports an uncaught TypeError on its original line and exits 1', () => {
    const { hits, status } = run('06-throw.ts');
    expect(status).toBe(1);
    expect(hits).toEqual([
      v(7, '"OK"'),
      { line: 4, error: "TypeError: Cannot read properties of undefined (reading 'toUpperCase')" },
    ]);
  });

  it('formats class instances and classes', () => {
    const { hits } = run('07-class.ts');
    expect(hits).toEqual([v(15, 'Stack { items: [1, 2] }'), v(16, '2'), v(17, '[class Stack]')]);
  });

  it('formats Map and Set', () => {
    const { hits } = run('08-map-set.ts');
    expect(hits).toEqual([
      v(16, "Map(2) { '/' => 2, '/a' => 1 }"),
      v(17, "Set(2) { 'x', 'y' }"),
      v(18, "Map(1) { 'odd' => Set(2) { 1, 3 } }"),
    ]);
  });

  it('handles cycles and cuts depth at 3', () => {
    const { hits } = run('09-cycle.ts');
    expect(hits).toEqual([
      v(7, '<ref *1> { id: 1, next: { id: 2, next: [Circular *1] } }'),
      v(9, '{ l1: { l2: { l3: { l4: [Object] } } } }'),
    ]);
  });

  it('keeps generics and type annotations, and lines still match', () => {
    const { hits, status } = run('10-types.ts');
    expect(status).toBe(0);
    expect(hits).toEqual([
      v(19, "{ first: 'one', second: 1 }"),
      v(21, '"fallback"'),
      v(22, 'true'),
      v(23, '[Function: first]'),
      v(24, '7'),
    ]);
  });
});

describe('instrument output shape', () => {
  it('keeps the line count of the original', () => {
    const source = readFileSync(join(__dirname, 'fixtures', '10-types.ts'), 'utf8');
    expect(instrument(source).split('\n').length).toBe(source.split('\n').length);
  });

  it('cuts long values at 200 chars with an ellipsis', () => {
    const file = join(dir, 'long.ts');
    writeFileSync(file, instrument("'x'.repeat(500);\n"));
    const out = execFileSync(NODE, [file]).toString().trim();
    const hit = JSON.parse(out) as Hit;
    expect(hit.value).toHaveLength(200);
    expect(hit.value!.endsWith('…')).toBe(true);
  });
});
