import { expect, test } from 'bun:test';
import { formatReleaseClaim, releaseHand, type HandClaim, type HandReleaseDeps, type HandReleasePolicy } from './index.js';

const policy: HandReleasePolicy = { on: ['released'], seats: ['HAND-*'], seatsDir: 'seats', worktreeDepth: 1, archivePrefix: 'archive', reset: {}, secretGlobs: [] };

test('release clears the hand owner, never assigning its coordinator; a concurrent owner wins', () => {
  for (const [race, coordinator] of [[false, 'OP'], [true, 'OP'], [false, '']] as const) {
    let row: HandClaim = { cell: 'CELL-A', status: 'yellow', owner: 'HAND-1', writer: 'HAND-1' };
    const deps: HandReleaseDeps = {
      now: () => new Date(0), claim: () => row,
      clearWriter: () => { row = { ...row, writer: null }; return 'swapped'; },
      returnOwner: (claim, to) => {
        if (race) row = { ...row, owner: 'OTHER' };
        if (row.owner !== claim.owner) return 'lost';
        row = { ...row, owner: to }; return 'swapped';
      },
      heldCells: () => [], coordinatorOf: () => coordinator, seatDir: () => '/seat', worktrees: () => [],
      archive: () => '', removeWorktree: () => {}, processesUnder: () => [], stop: () => true,
      unreadMail: () => [], forwardMail: () => 0, runtimeOf: () => undefined, requestReset: () => true,
      listDir: () => [], record: () => {},
    };
    const report = releaseHand({ seat: 'HAND-1', cell: 'CELL-A', event: 'released' }, policy, deps);
    expect(row.owner).toBe(race ? 'OTHER' : null);
    expect(report.claim?.owner).toBe(race ? 'lost' : 'swapped');
    expect(formatReleaseClaim(report).trim()).toBe(
      `① claim writer=swapped owner=${race ? 'lost' : 'cleared'} · tags dropped 0`,
    );
    expect(row.writer).toBeNull();
  }
});
