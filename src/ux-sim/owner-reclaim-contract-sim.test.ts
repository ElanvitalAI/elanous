// HAND-TAB-ONE-CONTRACT 3/3 sim scene — who reclaims a stale hand cell, before (owner scope = where its pane sits) and after
// (owner scope = the seat contract · OP decision 11-29 «하나의 정의»). Same 45 min lease both ways: the TIMING does not move,
// the SUBJECT does. Hands: TC-H-01 (pane in the TC workspace) · TC-H-09 and HAND-TUI-Q (panes outside it, declared TC) ·
// HAND-Q1 · HAND-Q2 (undeclared → OP). Expected values are literals.
import { expect, test } from 'bun:test';
import { declaredSeatsOf } from '../kit/seat-area/contract.js';
import { loadSeatRoles } from '../kit/seat-area/index.js';
import { buildFederationLadder, type FederationLadder } from '../msg/hand-raise-ladder.js';
import { workNext, type BoardCell } from '../steward/space/work-next.js';

const policy = loadSeatRoles();
const spaces = [{ coordinator: 'TC', seats: ['TC-H-01'] }];
const pane = buildFederationLadder({ hq: 'OP', spaces });
const contract = buildFederationLadder({ hq: 'OP', spaces, declared: declaredSeatsOf(policy) });
const NOW = Date.parse('2026-11-29T03:00:00.000Z');
const ONE_MINUTE_MS = 60_000; // unit conversion: one minute in milliseconds

/** Who claims `owner`'s cell when it has been idle `idleMin` minutes — one pull per candidate, in this order. */
function reclaimer(owner: string, idleMin: number, ownerScope: FederationLadder): string {
  for (const seat of ['TC-H-01', 'HAND-Q1', 'HAND-Q2']) {
    const cells: BoardCell[] = [{ id: `CELL-${owner}`, title: 'stale hand cell', status: 'yellow', owner, priority: 'P1', updatedAt: new Date(NOW - idleMin * ONE_MINUTE_MS).toISOString() }];
    const r = workNext(seat, {
      now: () => NOW, version: '9.9.9', cells: () => cells,
      scopeOf: (s) => ownerScope.parentOf(s), homeScope: seat === 'TC-H-01' ? 'TC' : 'OP',
      isCoordinator: (s) => contract.depthOf(s) <= 2, lastActiveMs: (s) => (s === owner ? NOW - idleMin * ONE_MINUTE_MS : NOW),
      swap: () => ({ outcome: 'swapped' }),
    });
    if (r.code === 0) return seat;
  }
  return '-';
}

test('owner reclaim: the subject follows the contract, the 45 min timing does not change', () => {
  const rows = ['TC-H-09', 'HAND-TUI-Q', 'TC-H-01', 'HAND-Q1'].flatMap((owner) => [10, 50].map((idle) =>
    `${owner} idle ${idle}m · before ${reclaimer(owner, idle, pane)} · after ${reclaimer(owner, idle, contract)}`));
  // DSP-DISPATCHER (#40970): TC-H-* and HAND-TUI-* moved from scope:TC to the shared HND pool (OP), so HAND-Q1 reclaims them.
  expect(rows).toEqual([
    'TC-H-09 idle 10m · before - · after -',
    'TC-H-09 idle 50m · before HAND-Q1 · after HAND-Q1',
    'HAND-TUI-Q idle 10m · before - · after -',
    'HAND-TUI-Q idle 50m · before HAND-Q1 · after HAND-Q1',
    'TC-H-01 idle 10m · before - · after -',
    'TC-H-01 idle 50m · before - · after -',
    'HAND-Q1 idle 10m · before - · after -',
    'HAND-Q1 idle 50m · before HAND-Q2 · after HAND-Q2',
  ]);
});
