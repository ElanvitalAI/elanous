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

test('previous owner and printed claim line after release', () => {
  for (const [previous, expected] of [['UX', 'UX'], ['ALICE', 'ALICE'], ['HAND-2', null], ['', null], ['HAND-1', null], ['OP', null], [null, null]] as const) {
    let row: HandClaim = { cell: 'CELL-A', status: 'yellow', owner: 'HAND-1', writer: null, previousOwner: previous };
    const deps: HandReleaseDeps = {
      now: () => new Date(0), claim: () => row, clearWriter: () => 'missing',
      returnOwner: (_claim, to) => { row = { ...row, owner: to }; return 'swapped'; },
      heldCells: () => [], coordinatorOf: () => 'OP', seatDir: () => '', worktrees: () => [],
      archive: () => '', removeWorktree: () => {}, processesUnder: () => [], stop: () => true,
      unreadMail: () => [], forwardMail: () => 0, runtimeOf: () => undefined, requestReset: () => true,
      listDir: () => [], record: () => {},
    };
    const report = releaseHand({ seat: 'HAND-1', cell: 'CELL-A', event: 'released' }, policy, deps);
    expect(row.owner).toBe(expected);
    expect(formatReleaseClaim(report)).toContain(`owner=${expected ?? 'cleared'} ·`);
  }
});

test('missing seat directory leaves the claim and other state unchanged and records the reason', () => {
  let writes = 0;
  const records: string[] = [];
  const deps: HandReleaseDeps = {
    now: () => new Date(0), claim: () => ({ cell: 'CELL-A', status: 'yellow', owner: 'HAND-1', writer: 'HAND-1' }),
    clearWriter: () => { writes++; return 'swapped'; }, returnOwner: () => { writes++; return 'swapped'; },
    heldCells: () => [], coordinatorOf: () => 'OP', seatDir: () => { throw new Error('seat missing'); }, worktrees: () => [],
    archive: () => '', removeWorktree: () => { writes++; }, processesUnder: () => [], stop: () => true,
    unreadMail: () => [], forwardMail: () => { writes++; return 1; }, runtimeOf: () => 'eln', requestReset: () => { writes++; return true; },
    listDir: () => [], record: (report) => { records.push(...report.errors); }, dropTags: () => { writes++; return []; },
  };
  const report = releaseHand({ seat: 'HAND-1', cell: 'CELL-A', event: 'released' }, policy, deps);
  expect(writes).toBe(0);
  expect(report.status).toBe('partial');
  expect(records).toEqual(['seat dir: seat missing']);
});
