// HAND-TAB-ONE-CONTRACT — one registry row per hand tab drives the boot card, the work-next scope and the wake path.
// Expectations are independent literals (rule 11) — never built from the renderer or the YAML values.
import { describe, expect, test } from 'bun:test';
import { auditSeatContracts, contractCardRows, contractLine, seatContract, wakePathOf, workScopeOf, type ContractLadder, type SeatBindingRow } from './contract.js';
import { loadSeatRoles, parseSeatRoles } from './index.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../steward/space/work-next.js';

const shipped = loadSeatRoles();

// The 11-29 live ladder shape: only TC and JUD are space coordinators (els workspaces); UX/MK sit at depth 3 under OP;
// TC-H-11 sits under OP because its pane is a herdr pane outside the TC workspace.
const LADDER_PARENT: Record<string, string> = { OP: 'CEO', TC: 'OP', JUD: 'OP', 'TC-H-01': 'TC', 'JUD-3': 'JUD', 'HAND-TUI-D': 'TC' };
const ladder: ContractLadder = {
  parentOf: (s) => LADDER_PARENT[s.toUpperCase()] ?? 'OP',
  depthOf: (s) => (s.toUpperCase() === 'OP' ? 1 : s.toUpperCase() === 'TC' || s.toUpperCase() === 'JUD' ? 2 : 3),
};
const base = { policy: shipped, ladder, defaultLeaseMin: 45, seatsRoot: '/home/u/hq' };

describe('scope resolution (work next home board)', () => {
  test('UX resolves to its own board, not «OP or the pool» (11-29 measured)', () => {
    expect(workScopeOf('UX', shipped, ladder)).toEqual({ scope: 'UX', source: 'coordinator' });
    expect(workScopeOf('MK', shipped, ladder)).toEqual({ scope: 'MK', source: 'coordinator' });
    expect(workScopeOf('TC', shipped, ladder)).toEqual({ scope: 'TC', source: 'coordinator' });
    expect(workScopeOf('OP', shipped, ladder)).toEqual({ scope: 'OP', source: 'coordinator' });
  });
  test('declared scope wins over the pane workspace · undeclared seats keep the ladder', () => {
    // DSP-DISPATCHER (대표 11-30 10:0x): TC-H-* · HAND-TUI-* · MVP-B are the shared HND pool now (no scope · DSP assigns)
    expect(workScopeOf('TC-H-11', shipped, ladder)).toEqual({ scope: 'OP', source: 'ladder' });
    expect(workScopeOf('tc-h-pool-4', shipped, ladder)).toEqual({ scope: 'OP', source: 'ladder' });
    expect(workScopeOf('HAND-TUI-E', shipped, ladder)).toEqual({ scope: 'OP', source: 'ladder' });
    expect(workScopeOf('MVP-B', shipped, ladder)).toEqual({ scope: 'OP', source: 'ladder' });
    expect(workScopeOf('JUD-3', shipped, ladder)).toEqual({ scope: 'JUD', source: 'declared' });
    expect(workScopeOf('REVIEW-1', shipped, ladder)).toEqual({ scope: 'JUD', source: 'declared' });
    expect(workScopeOf('JUD', shipped, ladder)).toEqual({ scope: 'JUD', source: 'coordinator' });
    // JUD is its own board (JUD* scope JUD) — its ✋ goes up the ladder, not to itself; a JUD hand's ✋ goes to JUD.
    expect(seatContract('JUD', base).handRaise).toBe('OP');
    expect(seatContract('JUD-3', base).handRaise).toBe('JUD');
    expect(workScopeOf('HAND-ELN-TA', shipped, ladder)).toEqual({ scope: 'OP', source: 'ladder' });
  });
});

describe('wake path by runtime', () => {
  test('eln → own queue · external CLI on els → els input · other transports → mail request · no runtime → unknown', () => {
    expect(wakePathOf({ wake: 'els', runtime: 'eln' })).toBe('eln-queue');
    expect(wakePathOf({ wake: 'herdr', runtime: 'eln' })).toBe('eln-queue');
    expect(wakePathOf({ wake: 'els', runtime: 'codex' })).toBe('els-input');
    expect(wakePathOf({ wake: 'els', runtime: 'claude-code' })).toBe('els-input');
    expect(wakePathOf({ wake: 'herdr', runtime: 'codex' })).toBe('mail-request');
    expect(wakePathOf({ wake: 'herdr' })).toBe('unknown');
    expect(wakePathOf(null)).toBe('unknown');
  });
});

describe('registry row → boot card', () => {
  test('a codex hand in a herdr pane outside the TC workspace (DSP-DISPATCHER: a shared-pool hand · ✋ to the cell owner)', () => {
    const binding: SeatBindingRow = { address: 'TC-H-11', host: 'local', target: 'w8:p3', wake: 'herdr', runtime: 'codex' };
    const c = seatContract('TC-H-11', { ...base, binding });
    expect(contractCardRows(c)).toEqual([
      '등록: seat-roles.yaml TC-H-* · kind hand · pool true',
      'runtime: codex · host local · 결속 herdr w8:p3',
      'cwd (관례 · 관측 아님): /home/u/hq/seats/TC-H-11',
      '범위(work next): 공용 풀 — 모든 조율자 판에서 영역·스킬로 당김 (집 보드 OP 먼저 · 현재 판 먼저) — 일 받기 = `eln work next`',
      '영역: any cell',
      '점유: 45 분 (work-pull.yaml writer.lease_min)',
      '깨움: mail-request (mail waits in the box — read at the next turn)',
      '✋: 그 칸 주인 조율자 (주인 없는 칸 = OP) — 막힘 = `eln work block <칸> --on <기다리는 자리> --reason "<한 줄>"` (칸은 주인 보드로 돌아감)',
      '⚠ legacy-name: TC-H-11: not a general name (hand HAND-nn · judge JUD-<n> — no space, runtime or use in a name) — `eln seat rename TC-H-11 <new>` keeps TC-H-11 as an alias',
    ]);
    expect(contractLine(c)).toBe('TC-H-11 · TC-H-* hand · scope OP (ladder) · runtime codex · wake mail-request · ✋ OP · lease 45m · ⚠ legacy-name');
  });

  test('UX: coordinator card · ✋ goes up the ladder · areas listed', () => {
    const c = seatContract('UX', { ...base, binding: { address: 'UX', host: 'local', target: 'els:w1/t1/p1', wake: 'els', runtime: 'eln' } });
    expect(c.scope).toBe('UX');
    expect(c.handRaise).toBe('OP');
    expect(c.wake).toBe('eln-queue');
    expect(contractCardRows(c)[3]).toBe('범위(work next): UX (coordinator — its own board) — 일 받기 = `eln work next`');
    expect(contractCardRows(c)[4]!.startsWith('영역: paths src/els/** · src/tui/**')).toBe(true);
    expect(c.anomalies).toEqual([]);
  });

  test('one lease for every seat · ✋ = the ladder parent (no per-seat override fields)', () => {
    const policy = parseSeatRoles('version: 1\nseats:\n  H-1:\n    kind: hand\n    pool: true\n    scope: TC\n');
    const c = seatContract('H-1', { ...base, policy });
    expect([c.scope, c.handRaise, c.leaseMin, c.wake]).toEqual(['TC', 'TC', 45, 'unknown']);
    expect(contractCardRows(c)[5]).toBe('점유: 45 분 (work-pull.yaml writer.lease_min)');
    expect(contractCardRows(c)[1]).toBe('runtime: 미선언 · host - · 결속 없음 (탭 미기동)');
  });

  test('bad contract fields are refused by the reader', () => {
    expect(() => parseSeatRoles('version: 1\nseats:\n  H-1:\n    kind: hand\n    pool: true\n    scope: "tc h"\n')).toThrow('seats.H-1.scope must be a seat id');
  });
});

describe('unregistered hands are anomalies', () => {
  test('audit over bindings: a default-rule seat and a runtime-less binding are named', () => {
    const bindings: SeatBindingRow[] = [
      { address: 'TC-H-01', host: 'local', target: 'els:w/t/p', wake: 'els', runtime: 'eln' },
      { address: 'RES-H1-SCRAPS-STATUS', host: 'local', target: 'w5:p1', wake: 'herdr' },
      { address: 'TC-H-08', host: 'local', target: 'w5:p2', wake: 'herdr' },
    ];
    const { contracts, anomalies } = auditSeatContracts(bindings, base);
    expect(contracts.map((c) => [c.seat, c.registered, c.scope])).toEqual([['TC-H-01', true, 'TC'], ['RES-H1-SCRAPS-STATUS', false, 'OP'], ['TC-H-08', true, 'OP']]);
    expect(anomalies.map((a) => [a.seat, a.kind])).toEqual([['TC-H-01', 'legacy-name'], ['RES-H1-SCRAPS-STATUS', 'unregistered'], ['RES-H1-SCRAPS-STATUS', 'no-runtime'], ['TC-H-08', 'legacy-name'], ['TC-H-08', 'no-runtime']]);
    expect(contractCardRows(contracts[1]!).at(-2)).toBe('⚠ unregistered: RES-H1-SCRAPS-STATUS has no seat-roles.yaml row (default rule) — declare its kind · scope (graphs/policies/seat-roles.yaml)');
  });
});

describe('work next uses the caller home scope', () => {
  const cells: BoardCell[] = [];
  const deps = (homeScope: string | undefined): WorkNextDeps => ({
    now: () => Date.parse('2026-11-29T01:00:00.000Z'), version: '9.9.9', cells: () => cells,
    scopeOf: (s) => ladder.parentOf(s), ...(homeScope ? { homeScope } : {}), lastActiveMs: () => undefined,
    swap: () => ({ outcome: 'swapped' }), isCoordinator: (s) => s === 'TC' || s === 'JUD' || s === 'OP',
  });
  test('UX with an empty board says «no READY cell in UX», not OP', () => {
    expect(workNext('UX', deps(workScopeOf('UX', shipped, ladder).scope)).line).toBe('일감 0 — no READY cell in UX or the pool (9.9.9)');
    expect(workNext('UX', deps(undefined)).line).toBe('일감 0 — no READY cell in OP or the pool (9.9.9)');
  });
  test('DSP-DISPATCHER: a TC-H-* hand is a shared-pool hand — TC board cells are a borrow from its OP home, like any HAND-<nn>', () => {
    cells.splice(0, cells.length, { id: 'TC-BOARD-1', title: 'tc board cell', status: 'yellow', owner: 'TC', priority: 'P1', updatedAt: '2026-11-29T00:00:00.000Z' });
    const rows: Record<string, unknown>[] = [];
    const home = workNext('TC-H-11', { ...deps(workScopeOf('TC-H-11', shipped, ladder).scope), record: (r) => { rows.push(r); } });
    const borrowed = workNext('TC-H-11', { ...deps(undefined), record: (r) => { rows.push(r); } });
    expect([home.code, borrowed.code]).toEqual([0, 0]);
    expect(rows.map((r) => [r.scope, r.tier])).toEqual([['OP', 'borrow'], ['OP', 'borrow']]);
  });
});
