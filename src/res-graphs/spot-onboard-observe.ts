import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withFileLockSync } from '../storage/file-lock.js';
import { tryAdvisoryFileLock } from '../storage/advisory-file-lock.js';

type Row = Record<string, unknown>;
export function readStepRows(file: string): Row[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(line => {
    try { const row = JSON.parse(line); return row && typeof row === 'object' && !Array.isArray(row) ? [row as Row] : []; } catch { return []; }
  });
}
function pending(rows: Row[]): Map<string, Row> {
  const open = new Map<string, Row>();
  for (const row of rows) {
    if (row.kind !== 'onboard-step' && row.kind !== 'onboard-step-emit-failed') continue;
    const key = String(row.attempt ?? `${row.host}:${row.step}`);
    if (row.phase === 'start') open.set(key, row);
    else if (row.phase === 'end') open.delete(key);
  }
  return open;
}
/** Preserve unmatched starts before trimming history, so retention cannot hide a stalled step. */
export function appendSpotEvent(file: string, row: Row, maxRows: number): void {
  mkdirSync(dirname(file), { recursive: true });
  withFileLockSync(file + '.lock', () => {
    const rows = [...readStepRows(file), row];
    if (rows.length <= maxRows) { appendFileSync(file, JSON.stringify(row) + '\n'); return; }
    const starts = new Set(pending(rows).values());
    const keep = [...starts].slice(-maxRows);
    const recent = rows.filter(r => !starts.has(r)).slice(-Math.max(0, maxRows - keep.length));
    const selected = new Set([...keep, ...(keep.length < maxRows ? recent : [])]);
    const tmp = file + '.' + process.pid + '.tmp';
    writeFileSync(tmp, rows.filter(r => selected.has(r)).map(r => JSON.stringify(r)).join('\n') + '\n');
    renameSync(tmp, file);
  });
}
export function onboardProgress(file: string, now: number, timeoutMs: (step: string) => number) {
  const rows = readStepRows(file);
  return {
    unfinished: [...pending(rows).values()].map(row => {
      const elapsedMs = Math.max(0, now - Date.parse(String(row.at)));
      return { host: row.host, step: row.step, at: row.at, elapsedMs,
        status: elapsedMs >= timeoutMs(String(row.step)) ? 'overdue' : 'running' };
    }),
    emitFailures: rows.filter(r => r.kind === 'onboard-step-emit-failed'),
    catchup: rows.filter(r => r.kind === 'onboard-step' && r.step === 'catchup' && r.phase === 'end').slice(-1)
      .map(({ host, at, ms, rc }) => ({ host, at, ms, rc })),
  };
}
/** Shared by graph, CLI and lifecycle callers. Kernel locks release on owner exit; no stale-age stealing. */
export async function withOnboardSlot<T>(dir: string, cap: number, run: () => Promise<T>): Promise<T> {
  for (;;) {
    for (let slot = 0; slot < cap; slot++) {
      const release = tryAdvisoryFileLock(join(dir, `onboard-slot-${slot}.lock`));
      if (!release) continue;
      try { return await run(); } finally { release(); }
    }
    await Bun.sleep(100);
  }
}
