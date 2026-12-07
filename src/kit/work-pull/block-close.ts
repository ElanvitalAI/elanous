import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { openBlocks, readCellBlockRows, type CellBlockRow } from '../../steward/space/cell-block.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { recordAssign } from '../stage-ledger/assign.js';
import { pendingBlockReleaseNotices } from './block-answers.js';

/** Serialize block ledger mutations across processes. */
export function withCellBlockLedger<T>(path: string, mutate: (append: (row: CellBlockRow) => void) => T): T {
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(`${path}.lock`, () => mutate((row) => {
    appendFileSync(path, `${JSON.stringify(row)}\n`);
  }));
}

export interface CellBlockCloseOptions {
  /** Pool returns must clear the parked owner before the resume row becomes visible. */
  readonly disposition: 'pool' | 'close-only';
  readonly blockAt: string;
  readonly row: CellBlockRow & { readonly op: 'resume' };
}

/** Close a block. False leaves the caller free to retry. */
export function closeCellBlock(path: string, options: CellBlockCloseOptions): boolean {
  try {
    const { row, blockAt, disposition } = options;
    return withCellBlockLedger(path, (append) => {
      const rows = readCellBlockRows(path);
      const block = openBlocks(rows, row.version).get(row.cell);
      const release = pendingBlockReleaseNotices(join(dirname(path), 'block-answers.jsonl'))
        .find((answer) => answer.version === row.version && answer.cell === row.cell && answer.blockAt === blockAt);
      const recordRelease = (closed: CellBlockRow): boolean => {
        if (disposition !== 'pool' || !release?.auto || !release.releaseNotice || closed.park) return true;
        return recordAssign({
          version: row.version, cell: row.cell, via: 'swap', field: 'writer', actor: release.by,
          reason: `${release.source} ${closed.reason ?? 'Block released to the pool'}`,
          from: release.releaseNotice.to, to: null,
        }, 'done', { now: new Date(closed.at), id: `block-release:${row.version}:${row.cell}:${blockAt}` });
      };
      if (block?.at !== blockAt) {
        const closed = rows.find((entry) => entry.op === 'resume'
          && entry.version === row.version && entry.cell === row.cell && entry.blockAt === blockAt);
        return closed ? recordRelease(closed) : !block;
      }
      if (disposition === 'close-only' && release) return false;
      if (disposition === 'pool' && !block.park) {
        const { listChecklist, swapOwnerIf } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
        const item = listChecklist(row.version).items.find((cell) => cell.id === row.cell);
        if (item?.status === 'yellow' && item.owner) {
          const result = swapOwnerIf(row.version, row.cell, {
            expectedOwner: item.owner, to: null, actor: row.by, reason: row.reason ?? 'Block released to the pool',
            parkedAt: blockAt, parkedRevision: block.parkedRevision, parkedClaim: block,
          });
          if (result.ambiguousPark) {
            debug.log('work-pull', 'block-owner-ambiguous', { version: row.version, cell: row.cell, blockAt, owner: item.owner,
              recovery: 'Verify the current owner and clear or reassign it explicitly. The next sweep can close the block.' });
            return false;
          }
        }
      }
      const closed = { ...row, blockAt, ...(block.park ? { park: true } : {}) };
      append(closed);
      return recordRelease(closed);
    });
  } catch {
    return false;
  }
}
