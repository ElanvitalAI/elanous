// WORK-NEXT-KNOWN-PR-COPY: a pull may rank cells on an open-PR copy up to stale_max_sec old. Right before a claim, the PRs opened
// after that copy are read once (one page, newest first) and judged by the same rules: a cell one of them names is not claimed.
import { debug } from '../../debug/log.js';
import { liveGhGovernorPolicy } from '../gh-governor/index.js';
import { liveBusyOf } from '../cell-busy/live.js';
import { authorOfBranch, type PrView } from '../../steward/space/model.js';
import type { BoardCell } from '../../steward/space/work-next.js';
import { openPrHolder, type PullPolicy } from './index.js';
import type { WorkNextContext } from './board-walk-live.js';

export interface ClaimRecheckInput {
  readonly seat: string; readonly version: string; readonly now: number; readonly ctx: WorkNextContext;
  readonly policy: PullPolicy; readonly stateRoot?: string;
  /** The newest open PRs, at most `limit`. */
  readonly newest: (limit: number) => readonly PrView[];
}

/** Why a cell must not be claimed now (an open PR newer than the copy names it) · null = free. A fresh copy asks nothing. */
export function claimRecheck(i: ClaimRecheckInput): (cell: BoardCell) => string | null {
  let judge: ((cell: BoardCell) => string | null) | undefined;
  const build = (): ((cell: BoardCell) => string | null) => {
    const facts = i.ctx.prFacts?.();
    if (!facts || facts.mode === 'fresh') return () => null;
    try {
      const limit = liveGhGovernorPolicy()?.snapshot.claimRecheckLimit;
      if (!limit) throw new Error('gh-governor policy unreadable');
      const known = Math.max(0, ...i.ctx.openPrs().map((pr) => pr.number));
      // One more than the limit is asked for: exactly `limit` new PRs are all read, one more says the page did not reach the copy.
      const opened = i.newest(limit + 1).filter((pr) => pr.number > known);
      // A page that is too short still names cells that are taken; only a cell it does not name goes out on the old copy.
      if (opened.length > limit) debug.log('pool', 'claim-recheck-short', { seat: i.seat, version: i.version, ageSec: facts.ageSec, limit }, { level: 'warn' });
      const busy = liveBusyOf(i.seat, i.version, i.now, { ...i.ctx, openPrs: () => opened }, i.stateRoot);
      const authored = opened.map((pr) => ({ ...pr, author: authorOfBranch(pr.branch, i.ctx.knownSeats()) }));
      return (cell) => {
        const held = openPrHolder(cell.id, i.seat, authored, i.now, i.policy);
        return held ? `open PR ${held.ref} of ${held.holder}` : busy?.(cell, i.seat) ?? null;
      };
    } catch (error) {
      // GitHub out of reach is the usual reason for an old copy: hands keep working on it, and the log says the check was missed.
      debug.log('pool', 'claim-recheck-unread', { seat: i.seat, version: i.version, ageSec: facts.ageSec, why: error instanceof Error ? error.message.slice(0, 200) : String(error) }, { level: 'warn' });
      return () => null;
    }
  };
  return (cell) => (judge ??= build())(cell);
}
