// CELL-CLAIM-BLOCKS-FLEET-PICK C2 — the live writer-lease facts of the busy check (the fleet conductor's ports ⊕ a hand's `work next`).
// Its own file: the conductor imports it without the steward modules src/kit/cell-busy/live.ts reads.
import { existsSync, readFileSync } from 'node:fs';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { liveLeasesByCell, type CellLease, type LeaseRowLike } from './index.js';

/** CELL-CLAIM-BLOCKS-FLEET-PICK C2 — cell id → its live writer lease, read once from `<stateRoot>/nexus/cell-writer-leases.jsonl` (the
 *  ledger's own silence window · a fleet-batch holder on this host whose pid is gone holds nothing) · unreadable = empty (fail open:
 *  the claim rows and the open-PR check still apply). */
export function liveCellLeases(stateRoot: string = effectiveInstanceRoot(), nowMs = Date.now()): Map<string, CellLease> {
  try {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { cellWriterLeasePath, writerLeaseSilenceMin } = require('../../nexus/cell-writer-lease.js') as typeof import('../../nexus/cell-writer-lease.js');
    const { localFleetBatchLiveness } = require('../../worker/assign.js') as typeof import('../../worker/assign.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const path = cellWriterLeasePath(stateRoot);
    if (!existsSync(path)) return new Map();
    const rows = readFileSync(path, 'utf8').split('\n').flatMap((l) => { try { return l ? [JSON.parse(l) as LeaseRowLike] : []; } catch { return []; } });
    const batch = localFleetBatchLiveness(); const here = batch.host.toUpperCase();
    const gone = (seat: string): boolean => {
      const m = /^FLEET-BATCH@([^#]+)#(\d+)$/u.exec(seat.toUpperCase());
      return !!m && m[1] === here && batch.isGone(Number(m[2]));
    };
    return liveLeasesByCell(rows, nowMs, writerLeaseSilenceMin(), gone);
  } catch { return new Map(); }
}
