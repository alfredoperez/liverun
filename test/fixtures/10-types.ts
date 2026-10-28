import type { Whatever } from './does-not-exist.ts';

/**
 * Types survive the transform: node strips them, the probes still land on the right lines.
 */

interface Pair<A, B> {
  first: A;
  second: B;
}

type Maybe<T> = T | null;

function swap<A, B>(p: Pair<A, B>): Pair<B, A> {
  return { first: p.second, second: p.first };
}

const p = { first: 1, second: 'one' } satisfies Pair<number, string>;
swap<number, string>(p);
const maybe: Maybe<string> = null as Maybe<string>;
maybe ?? 'fallback';
(p as unknown as Whatever) !== undefined;
const first = <T,>(xs: readonly T[]): T | undefined => xs[0]; //?
first<number>([7, 8]);
