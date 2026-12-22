// HAND-TAB-ONE-CONTRACT sim scene — 20 hand tabs on three runtimes (eln · codex · claude-code), panes scattered the way
// 11-29 measured them (half outside the TC els workspace). Every hand resolves its contract from the registry row (incl. the
// wake path its runtime implies — the wake itself is wired in PR 2, not exercised here) and pulls (`work next`) a TC board
// cell as HOME — none of them «borrows» from OP's view.
// The 21st binding (no seat-roles row) is reported as an anomaly. Expected values are literals.
import { expect, test } from 'bun:test';
import { auditSeatContracts, type ContractLadder, type SeatBindingRow, type WakePath } from '../kit/seat-area/contract.js';
import { loadSeatRoles } from '../kit/seat-area/index.js';
import { workNext, type BoardCell } from '../steward/space/work-next.js';

const shared = loadSeatRoles();
// #40970 removed TC ownership from legacy tabs. Exercise the declared override separately.
const policy = { ...shared, seats: shared.seats.map(row => row.key === 'TC-H-*'
  ? { ...row, rule: { ...row.rule, scope: 'TC' } } : row) };
const INSIDE_TC_WORKSPACE = new Set(['TC-H-01', 'TC-H-02', 'TC-H-03', 'TC-H-04', 'TC-H-05', 'TC-H-31', 'TC-H-32', 'TC-H-33', 'TC-H-21', 'TC-H-22']);
const ladder: ContractLadder = {
  parentOf: (s) => (s === 'OP' ? 'CEO' : s === 'TC' ? 'OP' : INSIDE_TC_WORKSPACE.has(s) ? 'TC' : 'OP'),
  depthOf: (s) => (s === 'OP' ? 1 : s === 'TC' ? 2 : 3),
};

const hands: SeatBindingRow[] = [
  ...Array.from({ length: 10 }, (_, i): SeatBindingRow => ({ address: `TC-H-${String(i + 1).padStart(2, '0')}`, host: 'local', target: `els:w1/t1/p${i}`, wake: 'els', runtime: 'eln' })),
  { address: 'TC-H-11', host: 'local', target: 'w8:p3', wake: 'herdr', runtime: 'codex' },
  { address: 'TC-H-12', host: 'local', target: 'els:w1/t2/p1', wake: 'els', runtime: 'codex' },
  ...Array.from({ length: 4 }, (_, i): SeatBindingRow => ({ address: `TC-H-${21 + i}`, host: 'local', target: `els:w1/t3/p${i}`, wake: 'els', runtime: 'claude-code' })),
  ...Array.from({ length: 4 }, (_, i): SeatBindingRow => ({ address: `TC-H-${31 + i}`, host: i === 3 ? 'remote-b' : 'local', target: `els:w1/t4/p${i}`, wake: 'els', runtime: 'eln' })),
];
const stray: SeatBindingRow = { address: 'NM-1', host: 'local', target: 'w5:p9', wake: 'herdr' };

test('20 hands · 3 runtimes: registry row → declared wake path · work next claims a TC home cell', () => {
  const pool = auditSeatContracts(hands, { policy: shared, ladder, defaultLeaseMin: 45, seatsRoot: '/sim/hq' });
  expect(pool.contracts.map(c => [c.seat, c.scope, c.scopeSource, c.handRaise, c.registered])).toEqual(
    hands.map(({ address }) => {
      const parent = INSIDE_TC_WORKSPACE.has(address) ? 'TC' : 'OP';
      return [address, parent, 'ladder', parent, true];
    }));
  const { contracts, anomalies } = auditSeatContracts([...hands, stray], { policy, ladder, defaultLeaseMin: 45, seatsRoot: '/sim/hq' });
  const handContracts = contracts.slice(0, 20);
  expect(handContracts.length).toBe(20);
  // every hand: declared TC board · ✋ to TC · registered
  expect(new Set(handContracts.map((c) => `${c.scope}/${c.scopeSource}/${c.handRaise}/${c.registered}`))).toEqual(new Set(['TC/declared/TC/true']));
  // wake path per runtime
  const byWake = (w: WakePath): string[] => handContracts.filter((c) => c.wake === w).map((c) => c.seat);
  expect(byWake('eln-queue').length).toBe(14);
  expect(byWake('els-input')).toEqual(['TC-H-12', 'TC-H-21', 'TC-H-22', 'TC-H-23', 'TC-H-24']);
  expect(byWake('mail-request')).toEqual(['TC-H-11']);
  // the stray binding is the one anomaly pair
  expect(anomalies.filter((a) => a.kind !== 'legacy-name').map((a) => `${a.seat}:${a.kind}`)).toEqual(['NM-1:unregistered', 'NM-1:no-runtime']);
  // HAND-NAME-GENERAL: every TC-H-* name here is a legacy name (rename to HAND-<nn>)
  expect(anomalies.filter((a) => a.kind === 'legacy-name').length).toBe(20);

  // Claim: each hand runs `work next` against a TC board of 20 cells (TC holds them = the board).
  const board: BoardCell[] = Array.from({ length: 20 }, (_, i) => ({ id: `TC-CELL-${String(i + 1).padStart(2, '0')}`, title: `tc cell ${i + 1}`, status: 'yellow', owner: 'TC', priority: 'P1', doneCriterion: 'focused test green', updatedAt: `2026-11-29T00:${String(i).padStart(2, '0')}:00.000Z` }));
  const rows: Record<string, unknown>[] = [];
  // Every claimant stays live (lastActiveMs = now) — no lease reclaim between hands.
  for (const c of handContracts) {
    const r = workNext(c.seat, {
      now: () => Date.parse('2026-11-29T02:00:00.000Z'), version: '0.3.40', cells: () => board,
      scopeOf: (s) => ladder.parentOf(s), homeScope: c.scope, lastActiveMs: () => Date.parse('2026-11-29T02:00:00.000Z'), isCoordinator: (s) => s === 'TC' || s === 'OP',
      swap: (id, input) => { const cell = board.find((x) => x.id === id); if (!cell || (cell.owner ?? null) !== input.expectedOwner) return { outcome: 'lost' }; (cell as { owner?: string }).owner = input.to; return { outcome: 'swapped' }; },
      record: (row) => { rows.push(row); },
    });
    expect([c.seat, r.code]).toEqual([c.seat, 0]);
  }
  const claims = rows.filter((r) => r.outcome === 'claimed');
  expect(claims.length).toBe(20);
  expect(new Set(claims.map((r) => `${r.scope}/${r.tier}`))).toEqual(new Set(['TC/home']));
  expect(new Set(board.map((c) => c.owner)).size).toBe(20);
  expect(board.find((c) => c.id === 'TC-CELL-01')?.owner).toBe('TC-H-01');
});
