import { describe, expect, it } from 'vitest';
import type { Results } from '../src/runner';
import { failingCount, statusView } from '../src/status';

const text = (...a: Parameters<typeof statusView>) => statusView(...a).text.replace(/^\$\([^)]+\) /, '');

describe('statusView', () => {
  it('words every state as decided on the StatusBar board', () => {
    expect(text(true, { kind: 'running' }, 5000)).toBe('LiveRun · running');
    expect(text(true, { kind: 'done', failing: 0, ms: 40 }, 5000)).toBe('LiveRun');
    expect(text(true, { kind: 'done', failing: 2, ms: 40 }, 5000)).toBe('LiveRun · 2 failing');
    expect(text(true, { kind: 'error', line: 5, message: 'boom' }, 5000)).toBe('LiveRun · error on line 5');
    expect(text(true, { kind: 'compile', line: 3, message: 'Unexpected token' }, 5000)).toBe('LiveRun · error on line 3');
    expect(text(true, { kind: 'timeout' }, 5000)).toBe('LiveRun · stopped after 5 s');
    expect(text(true, { kind: 'manual' }, 5000)).toBe('LiveRun · manual, click to run');
    expect(text(false, { kind: 'done', failing: 1, ms: 1 }, 5000)).toBe('LiveRun · off');
  });

  it('colours failing and errors red', () => {
    expect(statusView(true, { kind: 'done', failing: 1, ms: 1 }, 5000).color).toBe('errorForeground');
    expect(statusView(true, { kind: 'done', failing: 0, ms: 1 }, 5000).color).toBeUndefined();
  });
});

describe('failingCount', () => {
  it('counts lines whose last value is a failing check', () => {
    const results: Results = new Map([
      [1, { values: ['❌ 1  ≠  2'], trees: [undefined], count: 1 }],
      [2, { values: ['❌ 1  ≠  2', '✅ 2'], trees: [undefined, undefined], count: 2 }],
      [3, { values: ['✅ 2'], trees: [undefined], count: 1 }],
      [4, { error: 'boom' }],
      [5, { values: ['❌ x  ≠  y'], trees: [undefined], count: 1 }],
    ]);
    expect(failingCount(results)).toBe(2);
  });
});
