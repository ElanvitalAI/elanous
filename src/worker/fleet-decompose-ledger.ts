import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { childResultPr, outcomeState, parseOutcomeRows, type GoalOutcomeRow } from './fleet-decompose-outcomes.js';
import { expandHomePath, type FleetDecomposePolicy } from './fleet-decompose-policy.js';

export function readOutcomeRows(policy: Pick<FleetDecomposePolicy, 'outcomesLedger'>): GoalOutcomeRow[] {
  const path = expandHomePath(policy.outcomesLedger);
  try { return existsSync(path) ? parseOutcomeRows(readFileSync(path, 'utf8')) : []; } catch { return []; }
}

/** One row per finished batch envelope that names a cell (`eln fleet batch` calls this after every run). */
export function appendOutcomeRows(policy: Pick<FleetDecomposePolicy, 'outcomesLedger'>, rows: readonly { cell: string; state: string; summary: string; parent?: string }[], now = new Date()): void {
  if (rows.length === 0) return;
  const path = expandHomePath(policy.outcomesLedger);
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, rows.map((r) => JSON.stringify({ cell: r.cell, state: outcomeState(r.state, r.summary, r.cell), pr: childResultPr(r.summary, r.cell),
      summary: r.summary.split('\n').filter((l) => l.trim()).at(-1)?.slice(0, 400) ?? '', at: now.toISOString(), ...(r.parent ? { parent: r.parent } : {}) })).join('\n') + '\n');
  } catch { /* the ledger is observation — a write failure never fails the batch */ }
}

export function recordInfraRetry(policy: FleetDecomposePolicy, sub: string, cause: string): void {
  const path = expandHomePath(policy.outcomesLedger);
  const now = Date.now();
  try {
    mkdirSync(dirname(path), { recursive: true });
    const rows = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [];
    const count = rows.reduce((n, line) => {
      try { const row = JSON.parse(line); return n + (row.event === 'infra-retry' && Date.parse(row.at) > now - 60 * 60 * 1000 ? 1 : 0); } catch { return n; }
    }, 1); // 출처: current retry is included in the rolling hour
    appendFileSync(path, JSON.stringify({ event: 'infra-retry', cell: sub, at: new Date(now).toISOString(), cause, retriesPerHour: count,
      cap: policy.fanOut.infraRetryHourlyCap, tripped: count >= policy.fanOut.infraRetryHourlyCap }) + '\n');
  } catch (e) { process.stderr.write(`infra retry inspector failed: ${String(e)}\n`); }
}
