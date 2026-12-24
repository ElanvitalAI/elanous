import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';

export const URGENT_ON = 'land-train.yaml#urgent_first.on';
export interface UrgentTrial { rev: number; since: number; judgeAt: number; deadline: number; before: number | null; after?: number | null; result?: 'pass' | 'rollback'; reason?: string; notified?: boolean }
export const urgentTrialFile = (root: string): string => join(root, 'land-graph', 'urgent-trial.json');
export function readUrgentTrial(root: string): UrgentTrial | null {
  try { const row = JSON.parse(readFileSync(urgentTrialFile(root), 'utf8')) as UrgentTrial; return Number.isFinite(row.rev) && Number.isFinite(row.since) && Number.isFinite(row.deadline) ? row : null; } catch { return null; }
}

/** A single switching-on, keyed by the operating-value revision. Count windows never move on a retry or restart. */
export async function judgeUrgentSwitch(o: {
  root: string; now: number; row: { rev: number; value: unknown; setAt: string; by: string; why: string } | undefined; compareMin: number;
  count(from: number, until: number): number | null; stop(rev: number, reason: string): Promise<boolean>;
  event(row: UrgentTrial): void; told(row: UrgentTrial): void;
}): Promise<UrgentTrial | null> {
  const release = tryAdvisoryFileLock(join(o.root, 'land-graph', 'urgent-trial.lock'));
  if (!release) return readUrgentTrial(o.root);
  try {
    const file = urgentTrialFile(o.root), save = (row: UrgentTrial) => writeJsonAtomic(file, row);
    let trial = readUrgentTrial(o.root), row = o.row;
    if (row?.value === 1 && trial?.rev !== row.rev) {
      const since = Date.parse(row.setAt); if (!Number.isFinite(since)) return trial;
      const width = o.compareMin * 60_000;
      trial = { rev: row.rev, since, judgeAt: since + width, deadline: since + 2 * width, before: o.count(since - width, since) };
      save(trial);
    }
    if (!trial || trial.result === 'pass' || trial.notified) return trial;
    const ours = row?.value === 1 && row.rev === trial.rev;
    const stoppedByUs = row?.value === 0 && row.by === 'TRAIN-MANAGER' && row.why === trial.reason;
    if (!ours && !stoppedByUs) return trial;
    if (!trial.reason && ours && o.now >= trial.judgeAt) {
      const width = trial.judgeAt - trial.since;
      trial.before ??= o.count(trial.since - width, trial.since);
      trial.after = o.count(trial.since, trial.judgeAt);
      if (trial.before !== null && trial.after !== null && trial.after >= trial.before) { trial.result = 'pass'; save(trial); return trial; }
      if (trial.before !== null && trial.after !== null || o.now >= trial.deadline) {
        trial.reason = `Urgent trial ${trial.rev}: before ${trial.before ?? 'unreadable'}, after ${trial.after ?? 'unreadable'}`;
        trial.result = 'rollback';
      }
      save(trial);
    }
    if (trial.reason && (stoppedByUs || ours && await o.stop(trial.rev, trial.reason))) {
      o.event(trial); o.told(trial); trial.notified = true; save(trial);
    }
    return trial;
  } finally { release(); }
}
