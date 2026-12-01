import { lineCheck } from './checks';
import type { Results } from './runner';

/** Status bar wording (StatusBar board, decided 2026-12-01): state only, no counts but failing checks. Pure. */

export type RunMode = 'auto' | 'manual';

export type Status =
  | { kind: 'idle' }
  | { kind: 'done'; failing: number; ms: number }
  | { kind: 'running' }
  | { kind: 'error'; line: number; message: string }
  | { kind: 'timeout' }
  | { kind: 'compile'; line: number; message: string }
  | { kind: 'failed'; message: string }
  /** Manual mode, and the buffer changed (or never ran) since the last run. */
  | { kind: 'manual' };

export interface StatusView {
  text: string;
  tooltip: string;
  /** A theme colour id, or none. */
  color?: string;
}

const CLICK = 'Click for LiveRun options.';

/** Lines whose last value is a failing check. */
export function failingCount(results: Results): number {
  let n = 0;
  for (const r of results.values()) if (lineCheck(r)?.pass === false) n++;
  return n;
}

export function statusView(enabled: boolean, status: Status, timeoutMs: number): StatusView {
  if (!enabled) return { text: '$(zap) LiveRun · off', tooltip: `LiveRun is off. ${CLICK}`, color: 'disabledForeground' };
  const secs = timeoutMs / 1000;
  switch (status.kind) {
    case 'idle':
      return { text: '$(zap) LiveRun', tooltip: `LiveRun is on. ${CLICK}` };
    case 'manual':
      return { text: '$(play) LiveRun · manual, click to run', tooltip: `Manual mode: nothing runs as you type. Run now with ⌥⏎. ${CLICK}` };
    case 'running':
      return { text: '$(sync~spin) LiveRun · running', tooltip: `LiveRun is running this file. ${CLICK}` };
    case 'done':
      if (status.failing > 0) {
        return {
          text: `$(error) LiveRun · ${status.failing} failing`,
          tooltip: `${status.failing} ${status.failing === 1 ? 'check fails' : 'checks fail'}. Ran in ${status.ms} ms. ${CLICK}`,
          color: 'errorForeground',
        };
      }
      return { text: '$(zap) LiveRun', tooltip: `Ran in ${status.ms} ms. ${CLICK}` };
    case 'error':
      return {
        text: status.line > 0 ? `$(error) LiveRun · error on line ${status.line}` : '$(error) LiveRun · error',
        tooltip: `${status.message}\n${CLICK}`,
        color: 'errorForeground',
      };
    case 'compile':
      return {
        text: status.line > 0 ? `$(error) LiveRun · error on line ${status.line}` : '$(error) LiveRun · error',
        tooltip: `Syntax error: ${status.message}\nShowing the values from the last good run. ${CLICK}`,
        color: 'errorForeground',
      };
    case 'timeout':
      return {
        text: `$(clock) LiveRun · stopped after ${secs} s`,
        tooltip: `The file ran longer than ${secs} s and was stopped. An endless loop? ${CLICK}`,
        color: 'charts.orange',
      };
    case 'failed':
      return { text: '$(error) LiveRun · error', tooltip: `Could not run: ${status.message}\n${CLICK}`, color: 'errorForeground' };
  }
}
