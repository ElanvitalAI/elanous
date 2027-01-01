import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { opsNumber } from '../kit/ops-values/reader.js';

export interface RecoveryRun { old: string; at: string; role?: string; tries: number; triedAt?: string }

/** An unresolved autopsy owns both machines until it has a live or successful cleanup record. */
export function outstandingRecovery(root: string): Map<string, RecoveryRun> {
  const runs = new Map<string, RecoveryRun>();
  let text: string;
  try { text = readFileSync(join(root, 'machine-lifecycle', 'ledger.jsonl'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return runs; throw error; }
  for (const line of text.split('\n')) {
    if (!line) continue;
    const { old, fresh, at, reason, step, outcome, fault } = JSON.parse(line);
    if (step === 'autopsy' && fresh && ['join', 'verify', 'live'].includes(fault))
      runs.set(fresh, { old, at, role: reason?.role, tries: 0 });
    if (step === 'retry' && runs.has(fresh)) { const run = runs.get(fresh)!; run.tries += 1; run.triedAt = at; }
    if ((step === 'live' && !fault) || (step === 'cleanup' && outcome === 'ok')) runs.delete(fresh || old);
  }
  return runs;
}

/** Unknown identity, time or work is not permission to delete a paid machine. */
export function recoveryRetirementHold(root: string, runs: ReadonlyMap<string, RecoveryRun>, worker: { host: string; launchedAt: string }, now: Date, noWork: boolean): boolean {
  if ([...runs.values()].some(run => run.old === worker.host)) return true;
  const run = runs.get(worker.host);
  if (!run) return false;
  const at = Date.parse(run.at), launch = Date.parse(worker.launchedAt);
  return !Number.isFinite(at) || !Number.isFinite(launch) || launch > at || !Number.isFinite(now.getTime())
    || now.getTime() < at + opsNumber('machine-lifecycle.yaml#recovery_min', root) * 60_000 || !noWork;
}
