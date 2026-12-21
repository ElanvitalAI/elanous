// SPOT-SUPPLY-PROPOSAL-INTAKE — the spot-supply calculation for cell decomposition and authoring (author depth) hands its
// result on as kind=cell-proposal rows, and the author ledger takes exactly those rows in (no shadow: the ledger is written).
// Drives the REAL collectAuthorDepth against a fake seat/queue/checklist in ctx.universeRoot; expectations are literals.
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { collectAuthorDepth, type AuthorCell } from '../../../loops/orchestrator/author-depth.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cells: AuthorCell[] = [
  { id: 'A-CELL', title: 'First cell', owner: 'MK', status: 'yellow', version: '0.4.23' },
  { id: 'DONE-CELL', title: 'Closed cell', owner: 'MK', status: 'green', version: '0.4.23' },
  { id: 'B-CELL', title: 'Second cell', owner: 'MK', status: 'yellow', version: '0.4.24' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-SUPPLY-PROPOSAL-INTAKE',
    title: 'Spot-supply author depth emits kind=cell-proposal results that the author ledger takes in',
    async run(ctx) {
      const logged: Array<{ event: string; data: Record<string, unknown> }> = [];
      const result = collectAuthorDepth({
        root: ctx.universeRoot, seats: ['MK'], now: new Date('2026-12-21T07:00:00Z'),
        caps: () => ({ MK: 2 }), running: () => ({ MK: 0 }), queued: () => [],
        cells: version => cells.filter(cell => cell.version === version), overlaps: () => [],
        versions: () => ['0.4.23', '0.4.24'],
        log: (_category, event, data) => { logged.push({ event, data }); },
      });
      const proposals = (result as { proposals?: unknown }).proposals;
      ctx.recorder.event('proposals', { proposals, unreadable: result.unreadable });
      const want = [
        { kind: 'cell-proposal', seat: 'MK', cellId: 'A-CELL', version: '0.4.23', title: 'First cell' },
        { kind: 'cell-proposal', seat: 'MK', cellId: 'B-CELL', version: '0.4.24', title: 'Second cell' },
      ];
      if (JSON.stringify(proposals) !== JSON.stringify(want))
        return simWorldFailure(`Expected two kind=cell-proposal results (A-CELL, B-CELL), got ${JSON.stringify(proposals)}`);
      if (result.unreadable.length) return simWorldFailure(`Expected every source readable, got ${JSON.stringify(result.unreadable)}`);
      const rows = logged.filter(row => row.event === 'cell-proposal').map(row => [row.data.kind, row.data.cellId]);
      if (JSON.stringify(rows) !== JSON.stringify([['cell-proposal', 'A-CELL'], ['cell-proposal', 'B-CELL']]))
        return simWorldFailure(`Expected one logged cell-proposal row per proposal, got ${JSON.stringify(rows)}`);
      const db = new Database(join(ctx.universeRoot, 'orchestrator', 'author-ledger.sqlite'), { readonly: true });
      try {
        const stored = (db.query('SELECT seat, cellId, version FROM requests ORDER BY cellId').all() as Array<Record<string, string>>)
          .map(row => `${row.seat}:${row.cellId}:${row.version}`);
        if (JSON.stringify(stored) !== JSON.stringify(['MK:A-CELL:0.4.23', 'MK:B-CELL:0.4.24']))
          return simWorldFailure(`Expected the author ledger to hold exactly the two proposals, got ${JSON.stringify(stored)}`);
      } finally { db.close(); }
      if (result.receiptFailures !== 0 || (result.receiptCounts?.held ?? 0) + (result.receiptCounts?.queuedForAuthor ?? 0) !== 2)
        return simWorldFailure(`Expected two ledger receipts and no failures, got ${JSON.stringify(result.receiptCounts)} / ${result.receiptFailures}`);
      return { ok: true };
    },
  },
];
