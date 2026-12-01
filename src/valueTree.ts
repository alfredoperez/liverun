/**
 * The structured value each hit carries next to its one-line summary. Built in the child
 * process (see `TREE` in instrument.ts), sent as JSON, so every field is JSON-safe.
 *
 * Containers say how big they really are (`length` / `size`); when the byte budget ran out,
 * they hold fewer `items` / `entries` than that, and a long string carries its full `length`.
 * Nesting deeper than `TREE_DEPTH` becomes a `cut` node.
 */
export type ValueTree =
  | { kind: 'undefined' }
  | { kind: 'null' }
  | { kind: 'boolean'; value: boolean }
  /** Finite numbers as numbers; `'NaN'`, `'Infinity'`, `'-Infinity'` and `'-0'` as strings. */
  | { kind: 'number'; value: number | 'NaN' | 'Infinity' | '-Infinity' | '-0' }
  /** Decimal digits, no `n`. */
  | { kind: 'bigint'; value: string }
  /** `length` is set only when `value` was cut short: it is the full length. */
  | { kind: 'string'; value: string; length?: number }
  | { kind: 'symbol'; description: string }
  | { kind: 'function'; name: string; isClass?: true }
  /** ISO string, or `'Invalid Date'`. */
  | { kind: 'date'; value: string }
  /** As written: `/ab+c/gi`. */
  | { kind: 'regexp'; value: string }
  | { kind: 'error'; name: string; message: string }
  /** `className` only for typed arrays (`Uint8Array`). `items.length < length` means cut. */
  | { kind: 'array'; length: number; items: ValueTree[]; className?: string; id?: number }
  /** `className` for class instances (`Stack`), or `'null prototype'`; absent for plain objects. */
  | { kind: 'object'; className?: string; size: number; entries: { key: string; value: ValueTree }[]; id?: number }
  | { kind: 'map'; size: number; entries: { key: ValueTree; value: ValueTree }[]; id?: number }
  | { kind: 'set'; size: number; items: ValueTree[]; id?: number }
  /** Points back at the ancestor container whose `id` is `ref`. */
  | { kind: 'circular'; ref: number }
  /** An accessor property; not called, so reading the value has no side effects. */
  | { kind: 'getter' }
  /** Not expanded: `depth` past TREE_DEPTH (`label` like `Array(3)`, `Map(2)`, `Stack`), or `size` past the cap. */
  | { kind: 'cut'; reason: 'depth' | 'size'; label?: string }
  /** `console.log(a, b)`: one tree per argument. */
  | { kind: 'args'; items: ValueTree[] }
  /** Reading it threw (a hostile Proxy, say). */
  | { kind: 'unknown' };

/** Levels of nesting expanded below the value itself. */
export const TREE_DEPTH = 8;
/** Rough byte budget per value; past it, containers stop adding children. */
export const TREE_BYTES = 100_000;
/** Bytes of trees per run; past it, hits carry only the one-line summary (no `tree`). */
export const TREE_TOTAL = 8_000_000;
