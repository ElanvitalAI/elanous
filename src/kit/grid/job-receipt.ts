// GRID-OF-GRIDS: HQ writes exactly one receipt when all goals of a shared job are finished without duplicate work.
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { withFileLockSync } from '../../storage/file-lock.js';
import { appendReceiptRow, readReceiptRows } from '../receipt/index.js';
import type { ChunkRow } from '../fleet-conductor/lend-policy.js';

export interface JobReceiptResult {
  readonly written: boolean;
  readonly reason?: string;
}

export function writeJobReceiptIfComplete(input: {
  readonly ledgerPath: string;
  readonly job: string;
  readonly expectedGoals: readonly string[];
  readonly rows: readonly ChunkRow[];
  readonly now: number;
}): JobReceiptResult {
  const expected = [...new Set(input.expectedGoals)];
  if (!input.job || !expected.length) return { written: false, reason: 'no goals' };
  const jobRows = input.rows.filter(r => r.job === input.job);
  if (!jobRows.length) return { written: false, reason: 'no chunks for job' };
  if (jobRows.some(r => !r.end)) return { written: false, reason: 'active chunks remain' };

  const finishedGoals: Record<string, string | null> = {};
  for (const row of jobRows) {
    for (const [goal, head] of Object.entries(row.ended ?? {})) {
      if (goal in finishedGoals) return { written: false, reason: `duplicate goal completion: ${goal}` };
      finishedGoals[goal] = head;
    }
  }
  const missing = expected.filter(g => !(g in finishedGoals));
  if (missing.length) return { written: false, reason: `incomplete goals: ${missing.join(', ')}` };

  const batches = [...new Set(jobRows.map(r => r.batch))];
  const captains = [...new Set(jobRows.map(r => r.captain))];
  const servers = [...new Set(jobRows.flatMap(r => r.servers ?? []))];
  const subscriptions = [...new Set(jobRows.flatMap(r => r.subscriptions ?? []))];

  mkdirSync(dirname(input.ledgerPath), { recursive: true });
  return withFileLockSync(`${input.ledgerPath}.job.lock`, () => {
    const existing = readReceiptRows<{ kind?: string; job?: string }>(input.ledgerPath);
    if (existing.some(r => r.kind === 'grid-job' && r.job === input.job)) {
      return { written: false, reason: 'already recorded' };
    }
    appendReceiptRow(input.ledgerPath, {
      kind: 'grid-job',
      job: input.job,
      at: new Date(input.now).toISOString(),
      status: 'PASS',
      goals: finishedGoals,
      batches,
      captains,
      servers,
      subscriptions,
    });
    return { written: true };
  });
}
