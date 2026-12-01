import { describe, expect, it } from 'vitest';
import { lineCheck, parseCheck, parseLiteral } from '../src/checks';
import { diffCheck } from '../src/diff';

describe('parseCheck', () => {
  it('reads a pass', () => {
    expect(parseCheck(`✅ '3144'`)).toEqual({ pass: true, got: `'3144'` });
  });

  it('reads a fail as got and want', () => {
    expect(parseCheck(`❌ '3145'  ≠  '3144'`)).toEqual({ pass: false, got: `'3145'`, want: `'3144'` });
  });

  it('splits on the last separator when the value itself holds ≠', () => {
    expect(parseCheck(`❌ 'a  ≠  b'  ≠  'c'`)).toEqual({ pass: false, got: `'a  ≠  b'`, want: `'c'` });
    expect(parseCheck(`❌ 'a ≠ b'  ≠  'a'`)).toEqual({ pass: false, got: `'a ≠ b'`, want: `'a'` });
  });

  it('is undefined for a value that is not a check', () => {
    expect(parseCheck('[1, 2]')).toBeUndefined();
    expect(parseCheck('"✅ quoted"')).toBeUndefined();
    expect(parseCheck('✅')).toBeUndefined();
  });

  it('keeps a fail without a separator, with no want', () => {
    expect(parseCheck('❌ oops')).toEqual({ pass: false, got: 'oops' });
  });
});

describe('lineCheck', () => {
  it('uses the last hit of a line', () => {
    const r = { values: ['❌ 1  ≠  2', '✅ 2'], trees: [undefined, undefined], count: 2 };
    expect(lineCheck(r)).toEqual({ pass: true, got: '2' });
  });

  it('reads the full string from the tree, past the 200-char summary cut', () => {
    const long = `❌ '${'x'.repeat(300)}'  ≠  'y'`;
    const r = { values: [long.slice(0, 199) + '…'], trees: [{ kind: 'string' as const, value: long }], count: 1 };
    expect(lineCheck(r)).toMatchObject({ pass: false, want: `'y'` });
  });

  it('unquotes a check from a plain top-level expression', () => {
    const r = { values: [JSON.stringify(`✅ [1]`)], trees: [undefined], count: 1 };
    expect(lineCheck(r)).toEqual({ pass: true, got: '[1]' });
  });

  it('ignores error lines and non-checks', () => {
    expect(lineCheck({ error: 'boom' })).toBeUndefined();
    expect(lineCheck({ values: ['42'], trees: [{ kind: 'number', value: 42 }], count: 1 })).toBeUndefined();
  });
});

describe('parseLiteral', () => {
  it("reads check.ts's single-quoted strings, JSON and anything else", () => {
    expect(parseLiteral(`'it''s'`)).toEqual({ kind: 'string', value: `it''s` });
    expect(parseLiteral('[1,"a"]')).toEqual({ kind: 'json', value: [1, 'a'] });
    expect(parseLiteral('undefined')).toEqual({ kind: 'raw', value: 'undefined' });
  });
});

const text = (lines: { text: string }[][]) => lines.map((l) => l.map((s) => s.text).join(''));
const marked = (lines: { text: string; mark?: boolean }[][]) => lines.flatMap((l) => l.filter((s) => s.mark).map((s) => s.text));

describe('diffCheck', () => {
  it('marks differing array elements and spots a reorder', () => {
    const d = diffCheck('["ball","ball","doll","car","car","car"]', '["car","car","car","doll","ball","ball"]');
    expect(d.summary).toBe('first difference at index 0');
    expect(text(d.got)).toEqual(['["ball", "ball", "doll", "car", "car", "car"]']);
    expect(marked(d.got)).toEqual(['"ball", "ball", "doll", "car", "car", "car"']);
    expect(d.note).toBe('Same 6 items, different order.');
  });

  it('marks only the elements that differ, and length changes', () => {
    const d = diffCheck('[1,2,3]', '[1,9,3,4]');
    expect(d.summary).toBe('first difference at index 1 · got 3 items, want 4');
    expect(marked(d.got)).toEqual(['2']);
    expect(marked(d.want)).toEqual(['9', '4']);
    expect(d.note).toBeUndefined();
  });

  it('breaks a long array over lines, one element each', () => {
    const items = Array.from({ length: 12 }, (_, i) => `item-${i}`);
    const other = [...items];
    other[5] = 'changed';
    const d = diffCheck(JSON.stringify(items), JSON.stringify(other));
    expect(d.got).toHaveLength(14);
    expect(marked(d.got)).toEqual(['"item-5"']);
    expect(text(d.got)[6]).toBe('  "item-5",');
  });

  it('marks object keys that differ, are missing or are extra', () => {
    const d = diffCheck('{"pin":"5129","attempts":3,"valid":true}', '{"pin":"5129","attempts":2,"valid":true,"locked":false}');
    expect(d.summary).toBe('1 key differs, 1 missing');
    expect(text(d.got)).toEqual(['{', '  pin: "5129",', '  attempts: 3,', '  valid: true', '}']);
    expect(marked(d.got)).toEqual(['3']);
    expect(marked(d.want)).toEqual(['2', 'locked: false']);
  });

  it('marks a string from the first differing character', () => {
    const d = diffCheck(`'Santa pin: 5-1-2-9'`, `'Santa PIN 5129'`);
    expect(d.summary).toBe('differs from character 7');
    expect(text(d.got)).toEqual(['"Santa pin: 5-1-2-9"']);
    expect(marked(d.got)).toEqual(['pin: 5-1-2-9']);
    expect(marked(d.want)).toEqual(['PIN 5129']);
  });

  it('shows spaces as · when whitespace is the only difference', () => {
    const d = diffCheck(`'a b'`, `'a  b'`);
    expect(marked(d.got)).toEqual(['b']);
    expect(marked(d.want)).toEqual(['·b']);
    expect(d.note).toContain('only difference');
  });

  it('says when the types differ', () => {
    expect(diffCheck('3', `'3'`).summary).toBe('got a number, want a string');
    expect(diffCheck('3', '4').summary).toBe('different values');
  });
});
