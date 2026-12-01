import { describe, expect, it } from 'vitest';
import { globToRegExp, inScope, matchesInclude } from '../src/scope';

const root = '/Users/me/dev/coding-practice';
const kata = `${root}/typescript/katas/2026-07-27.ts`;

describe('include globs', () => {
  it('is off by default: no globs, nothing runs', () => {
    expect(inScope({ path: kata, roots: [root], include: [], on: false, off: false })).toBe(false);
  });

  it('matches globs relative to the workspace folder or absolute', () => {
    expect(matchesInclude(kata, ['typescript/katas/*.ts'], [root])).toBe(true);
    expect(matchesInclude(kata, ['**/katas/**/*.ts'], [root])).toBe(true);
    expect(matchesInclude(kata, ['**/coding-practice/**/*.ts'])).toBe(true);
    expect(matchesInclude(kata, ['katas/*.ts'], [root])).toBe(false);
    expect(matchesInclude(kata, ['**/*.{js,mts}'], [root])).toBe(false);
    expect(matchesInclude(kata, ['**/*.{js,ts}'], [root])).toBe(true);
  });

  it('a glob with no slash matches the file name anywhere', () => {
    expect(matchesInclude(kata, ['2026-??-*.ts'], [root])).toBe(true);
    expect(matchesInclude(kata, ['*.test.ts'], [root])).toBe(false);
  });

  it('a single * stays inside one folder', () => {
    expect(globToRegExp('src/*.ts').test('src/a.ts')).toBe(true);
    expect(globToRegExp('src/*.ts').test('src/deep/a.ts')).toBe(false);
    expect(globToRegExp('src/**/*.ts').test('src/a.ts')).toBe(true);
    expect(globToRegExp('src/**/*.ts').test('src/deep/er/a.ts')).toBe(true);
  });

  it('turn on beats no match; turn off beats a match', () => {
    expect(inScope({ path: '/tmp/x.ts', roots: [], include: [], on: true, off: false })).toBe(true);
    expect(inScope({ path: kata, roots: [root], include: ['**/*.ts'], on: false, off: true })).toBe(false);
    expect(inScope({ path: kata, roots: [root], include: ['**/*.ts'], on: false, off: false })).toBe(true);
  });
});
