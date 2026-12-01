import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { instrument, transformText } from '../src/instrument';
import type { ValueTree } from '../src/valueTree';

type Hit = { line: number; value?: string; error?: string };
type RawHit = Hit & { tree?: ValueTree };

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

/** Runs a fixture. `hits` are the one-line summaries; `trees` the structured values, by hit. */
function run(fixture: string): { hits: Hit[]; trees: (ValueTree | undefined)[]; status: number | null; stderr: string; bytes: number[] } {
  const source = readFileSync(join(__dirname, 'fixtures', fixture), 'utf8');
  const file = join(dir, fixture);
  writeFileSync(file, instrument(source, fixture));
  const res = spawnSync(NODE, ['--no-warnings', file], { cwd: dir, encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
  const lines = res.stdout.split('\n').filter((l) => l.length > 0);
  const raw = lines.map((l) => JSON.parse(l) as RawHit);
  return {
    hits: raw.map(({ tree: _tree, ...hit }) => hit),
    trees: raw.map((h) => h.tree),
    status: res.status,
    stderr: res.stderr,
    bytes: lines.map((l) => l.length),
  };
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

describe('structured values', () => {
  const num = (value: number): ValueTree => ({ kind: 'number', value });

  it('carries a 50-key nested object whole', () => {
    const { trees, hits } = run('11-big-object.ts');
    expect(hits[0].line).toBe(7);
    const t = trees[0]!;
    expect(t.kind).toBe('object');
    if (t.kind !== 'object') return;
    expect(t.size).toBe(50);
    expect(t.entries).toHaveLength(50);
    expect(t.entries[49]).toEqual({
      key: 'key49',
      value: {
        kind: 'object',
        size: 3,
        entries: [
          { key: 'id', value: num(49) },
          { key: 'tags', value: { kind: 'array', length: 2, items: [{ kind: 'string', value: 'a' }, { kind: 'string', value: 'b' }] } },
          {
            key: 'meta',
            value: {
              kind: 'object',
              size: 2,
              entries: [
                { key: 'level', value: num(2) },
                {
                  key: 'inner',
                  value: {
                    kind: 'object',
                    size: 2,
                    entries: [
                      { key: 'level', value: num(3) },
                      {
                        key: 'leaf',
                        value: { kind: 'object', size: 2, entries: [{ key: 'level', value: num(4) }, { key: 'ok', value: { kind: 'boolean', value: true } }] },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    });
    // the one-line summary stays short
    expect(hits[0].value!.length).toBeLessThanOrEqual(200);
  });

  it('expands 8 levels, then cuts with a label', () => {
    const { trees } = run('11-big-object.ts');
    let t = trees[1]!;
    for (let level = 1; level <= 8; level++) {
      expect(t.kind).toBe('object');
      if (t.kind !== 'object') return;
      t = t.entries[0].value;
    }
    expect(t).toEqual({ kind: 'cut', reason: 'depth', label: 'Object' });
  });

  it('caps a huge value near 100 KB and says how much there was', () => {
    const { trees, bytes } = run('11-big-object.ts');
    const t = trees[2]!;
    expect(t.kind).toBe('array');
    if (t.kind !== 'array') return;
    expect(t.length).toBe(50_000);
    expect(t.items.length).toBeGreaterThan(100);
    expect(t.items.length).toBeLessThan(50_000);
    expect(bytes[2]).toBeLessThan(160_000);
  });

  it('marks a cycle with a ref to the ancestor', () => {
    const { trees } = run('09-cycle.ts');
    expect(trees[0]).toEqual({
      kind: 'object',
      size: 2,
      id: 1,
      entries: [
        { key: 'id', value: num(1) },
        {
          key: 'next',
          value: { kind: 'object', size: 2, entries: [{ key: 'id', value: num(2) }, { key: 'next', value: { kind: 'circular', ref: 1 } }] },
        },
      ],
    });
  });

  it('marks class instances, Map, Set and functions', () => {
    const cls = run('07-class.ts').trees;
    expect(cls[0]).toMatchObject({ kind: 'object', className: 'Stack', size: 1 });
    expect(cls[2]).toEqual({ kind: 'function', name: 'Stack', isClass: true });
    const ms = run('08-map-set.ts').trees;
    expect(ms[0]).toMatchObject({ kind: 'map', size: 2, entries: [{ key: { kind: 'string', value: '/' }, value: num(2) }, {}] });
    expect(ms[1]).toEqual({ kind: 'set', size: 2, items: [{ kind: 'string', value: 'x' }, { kind: 'string', value: 'y' }] });
  });

  it('gives console.log with several arguments one tree per argument', () => {
    const { trees } = run('03-foreach-log.ts');
    expect(trees[0]).toEqual({ kind: 'args', items: [{ kind: 'string', value: 'a' }, num(10)] });
  });
});

describe('$ transforms and /*?*/', () => {
  it('reports the //? expression with $ bound to the value; a note or a throw does not break the run', () => {
    const { hits, status } = run('12-transform.ts');
    expect(status).toBe(0);
    expect(hits).toEqual([
      v(7, "['Ann', 'Bo']"),
      v(8, '112'),
      v(9, '2'),
      v(10, "$ failed: TypeError: Cannot read properties of undefined (reading 'boom')"),
      v(11, "[{ name: 'Ann', age: 31 }, { name: 'Bo', age: 25 }]"),
    ]);
  });

  it('reports the expression after /*?*/, mid-line, instead of the statement', () => {
    const { hits, status } = run('13-inline-marker.ts');
    expect(status).toBe(0);
    expect(hits).toEqual([v(7, '2'), v(8, '5'), v(9, '30'), v(10, '6')]);
  });

  it('accepts only a single expression after the marker', () => {
    expect(transformText(' $.map(u => u.name) ')).toBe('$.map(u => u.name)');
    expect(transformText('$ * 2 // why')).toBe('$ * 2');
    expect(transformText('this is just a note')).toBeUndefined();
    expect(transformText('$; process.exit()')).toBeUndefined();
    expect(transformText('')).toBeUndefined();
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
