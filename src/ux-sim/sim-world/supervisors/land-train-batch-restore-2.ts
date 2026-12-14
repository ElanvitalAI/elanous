import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { landOrderLedgerPath, recordBatchLandOrder } from '../../../task-agent/land-order-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'LAND-TRAIN-BATCH-RESTORE-2',
  title: 'Successful batch landing appears once in the ledger',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'batch-ledger-sim-'));
    try {
      const statePath = join(root, 'task-agent-actions.json');
      const event = { pr: ctx.seed, head: 'a'.repeat(40), base: 'b'.repeat(40), at: '2026-10-11T01:10:00.000Z' };
      recordBatchLandOrder(statePath, event);
      recordBatchLandOrder(statePath, { ...event, head: event.head.toUpperCase() });
      const rows = readFileSync(landOrderLedgerPath(statePath), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const row = rows[0];
      if (rows.length !== 1 || row.pr !== event.pr || row.head !== event.head || row.gateBase !== event.base || !row.landOk || row.landClass !== null || row.reviewVerdict !== 'missing' || row.mustFix !== null)
        return { ok: false, reason: 'ledger mismatch', diff: JSON.stringify(rows) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
