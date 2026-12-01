import { describe, expect, it } from 'vitest';
import { hitLabel, hoverMarkdown } from '../src/labels';

describe('hitLabel', () => {
  it('shows the count and every value when there are five or fewer', () => {
    expect(hitLabel(['1', '5', '14', '30', '55'], 5)).toBe('×5 · 1, 5, 14, 30, 55');
  });

  it('shows the first five and an ellipsis when there are more', () => {
    expect(hitLabel(['1', '2', '3', '4', '5', '6', '7'], 7)).toBe('×7 · 1, 2, 3, 4, 5…');
  });

  it('cuts long values at 80 chars', () => {
    const label = hitLabel(['x'.repeat(50), 'y'.repeat(50)], 2);
    expect(label).toHaveLength(80);
    expect(label.endsWith('…')).toBe(true);
  });
});

describe('hoverMarkdown', () => {
  it('lists every value, numbered, for a line hit many times', () => {
    expect(hoverMarkdown(['1', '5'], 2)).toBe('**LiveRun** · 2 hits\n\n```text\n1  1\n2  5\n```');
  });

  it('says how many more when capped', () => {
    const values = Array.from({ length: 150 }, (_, i) => String(i));
    expect(hoverMarkdown(values, 5000)).toContain('… 4900 more');
  });
});
