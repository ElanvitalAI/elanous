// HAND-TAB-ONE-CONTRACT PR 2 — ⓐ one coordinator definition (ladder ⊕ seat-roles.yaml) for work next · the hand pool · the ✋
// ladder · the idle-with-work KPI · ⓒ one hand work-event format · ⓓ judge seats never knock on the maker board · the wake
// path the contract shows is the one msg-wake takes. Expected values are independent literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { declaredSeatsOf, isContractHand, wakePathOf } from './contract.js';
import { loadSeatRoles } from './index.js';
import { buildFederationLadder } from '../../msg/hand-raise-ladder.js';
import { poolHands } from '../../seat/hand-pool.js';
import { idleWithWorkHands } from '../../fed-state/kpi.js';
import { handWorkEvents, recordPrOpenedOnce } from '../../fed-state/work-event.js';
import type { Fact } from '../../fed-state/ledger.js';
import { workNext, type BoardCell } from '../../steward/space/work-next.js';
import { pullRowEvents, recordHandedOffPrs } from '../../fed-state/work-event.js';
import { mountSeatWorkPull } from '../../tui/seat-work-pull.js';
import { wakeRecipient } from '../../loops/msg-wake.js';

const policy = loadSeatRoles();
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'one-contract-')); dirs.push(d); return d; };

// The 11-29 live journal shape: only TC and JUD own els workspaces; TC-H-11 / MK / UX panes sit outside them.
const spaces = [{ coordinator: 'TC', seats: ['TC-H-01', 'HAND-TUI-D'] }, { coordinator: 'JUD', seats: ['JUD-3'] }];
const contractLadder = buildFederationLadder({ hq: 'OP', spaces, declared: declaredSeatsOf(policy) });
const paneLadder = buildFederationLadder({ hq: 'OP', spaces });

describe('ⓐ one coordinator definition', () => {
  test('seat-roles.yaml coordinators are ladder coordinators; declared scopes are ladder parents', () => {
    expect(['UX', 'MK', 'TC', 'JUD', 'OP'].map((s) => [s, paneLadder.depthOf(s), contractLadder.depthOf(s)])).toEqual([['UX', 3, 2], ['MK', 3, 2], ['TC', 2, 2], ['JUD', 2, 2], ['OP', 1, 1]]);
    expect(['TC-H-11', 'TC-H-34', 'HAND-TUI-E', 'REVIEW-1', 'HAND-ELN-TA'].map((s) => [s, paneLadder.parentOf(s), contractLadder.parentOf(s)]))
      // DSP-DISPATCHER (대표 11-30 10:0x): TC-H-* · HAND-TUI-* declare no scope — the shared pool, never TC's own hands
      .toEqual([['TC-H-11', 'OP', 'OP'], ['TC-H-34', 'OP', 'OP'], ['HAND-TUI-E', 'OP', 'OP'], ['REVIEW-1', 'OP', 'JUD'], ['HAND-ELN-TA', 'OP', 'OP']]);
    expect([contractLadder.parentOf('UX'), contractLadder.parentOf('OP')]).toEqual(['OP', 'CEO']);
  });

  test('a journal workspace coordinator stays one even when its row says hand', () => {
    const l = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'MVP-B', seats: [] }], declared: declaredSeatsOf(policy) });
    expect([l.depthOf('MVP-B'), l.parentOf('MVP-B')]).toEqual([2, 'OP']);
  });

  test('the hand pool and the idle-with-work KPI drop coordinators and judges', () => {
    expect(poolHands(new Set(['UX', 'MK', 'TC-H-11', 'HAND-ELN-TA', 'JUD-3']), contractLadder)).toEqual(['HAND-ELN-TA', 'TC-H-11']);
    expect(poolHands(new Set(['UX', 'MK', 'TC-H-11']), paneLadder)).toEqual(['MK', 'TC-H-11', 'UX']);
    const facts: Fact[] = ['MK', 'JUD-3', 'REVIEW-1', 'TC-H-01'].map((seat) => ({ ts: '2026-11-29T00:00:00.000Z', type: 'hand', seat, state: 'idle' }));
    const isHand = (s: string): boolean => isContractHand(s, policy, contractLadder);
    expect(idleWithWorkHands(facts, Date.parse('2026-11-29T01:00:00.000Z'), isHand).map((h) => h.seat)).toEqual(['TC-H-01']);
    expect(idleWithWorkHands(facts, Date.parse('2026-11-29T01:00:00.000Z')).map((h) => h.seat)).toEqual(['JUD-3', 'MK', 'REVIEW-1', 'TC-H-01']);
  });

  test('work next: an MK-held cell is the MK board · a coordinator claim also writes the cell, so no hand takes it next', () => {
    const cells: BoardCell[] = [
      { id: 'MK-BOARD-1', title: 'mk board cell', status: 'yellow', owner: 'MK', priority: 'P1', updatedAt: '2026-11-29T00:00:00.000Z' },
      { id: 'FREE-1', title: 'unowned cell', status: 'yellow', priority: 'P2', updatedAt: '2026-11-29T00:01:00.000Z' },
    ];
    const writers = new Map<string, string>();
    const now = Date.parse('2026-11-29T02:00:00.000Z');
    const deps = (seat: string) => ({
      now: () => now, version: '9.9.9', cells: () => cells.map((c) => (writers.has(c.id) ? { ...c, writer: { seat: writers.get(c.id)!, at: new Date(now).toISOString() } } : c)),
      scopeOf: (s: string) => paneLadder.parentOf(s), homeScope: seat === 'UX' ? 'UX' : 'TC', lastActiveMs: () => now,
      isCoordinator: (s: string) => contractLadder.depthOf(s) <= 2,
      swap: (id: string, input: { expectedOwner: string | null; to: string }) => { const c = cells.find((x) => x.id === id)!; if ((c.owner ?? null) !== input.expectedOwner) return { outcome: 'lost' as const }; (c as { owner?: string }).owner = input.to; return { outcome: 'swapped' as const }; },
      setWriter: (id: string, input: { to: string | null }) => { if (input.to) writers.set(id, input.to); else writers.delete(id); return { outcome: 'swapped' as const }; },
    });
    const ux = workNext('UX', deps('UX'));
    expect([ux.code, ux.code === 0 ? ux.cell.id : '', writers.get('FREE-1')]).toEqual([0, 'FREE-1', 'UX']);
    const hand = workNext('TC-H-01', deps('TC-H-01'));
    expect([hand.code, hand.code === 0 ? hand.cell.id : '', writers.get('MK-BOARD-1')]).toEqual([0, 'MK-BOARD-1', 'TC-H-01']);
    expect(cells.find((c) => c.id === 'MK-BOARD-1')?.owner).toBe('MK');
    expect(cells.find((c) => c.id === 'FREE-1')?.owner).toBe('UX');
    const next = workNext('TC-H-02', deps('TC-H-02'));
    expect(next.code).toBe(3);
  });
});

describe('ⓒ one hand work-event format', () => {
  test('older rows fold in: work/block → blocked · cell green doneBy → done · pull outcomes are not events', () => {
    const facts: Fact[] = [
      { ts: 't1', type: 'work', seat: 'TC-H-01', cell: 'A', state: 'claimed', source: 'work-next' },
      { ts: 't2', type: 'work', seat: 'TC-H-01', state: 'empty', source: 'work-next' },
      { ts: 't3', type: 'work', seat: 'TC-H-01', cell: 'A', state: 'block', to: 'JUD' },
      { ts: 't4', type: 'work', seat: 'TC-H-01', cell: 'A', state: 'pr-opened', ref: '#41000' },
      { ts: 't5', type: 'cell', cell: 'A', state: 'green', seat: 'JUD', doneBy: 'tc-h-01' },
    ];
    expect(handWorkEvents(facts).map((e) => `${e.ts} ${e.seat} ${e.cell} ${e.event} ${e.ref ?? '-'}`)).toEqual([
      't1 TC-H-01 A claimed -', 't3 TC-H-01 A blocked JUD', 't4 TC-H-01 A pr-opened #41000', 't5 TC-H-01 A done -']);
  });

  test('pr-opened is written once per seat × cell × PR, and only for a handed-off waiting cell', () => {
    const d = tmp();
    const ledger = join(d, 'facts.jsonl');
    const marks = join(d, 'seen.json');
    const cells: BoardCell[] = [
      { id: 'MINE-WAIT', title: 'x', status: 'yellow', owner: 'TC-H-01', updatedAt: '2026-11-29T00:00:00.000Z' },
      { id: 'MINE-DIRTY', title: 'y', status: 'yellow', owner: 'TC-H-01', updatedAt: '2026-11-29T00:00:00.000Z' },
      { id: 'OTHER', title: 'z', status: 'yellow', owner: 'TC-H-02', updatedAt: '2026-11-29T00:00:00.000Z' },
    ];
    const deps = { cells: () => cells, now: () => Date.parse('2026-11-29T01:00:00.000Z'), waitOf: () => 'awaiting-verdict' as const,
      prDone: (c: BoardCell) => (c.id === 'MINE-DIRTY' ? 'PR #2: dirty' : null), prsNaming: (c: BoardCell) => (c.id === 'MINE-WAIT' ? [41001] : [41002]) };
    process.env.ELANOUS_FED_STATE_IN_TEST = '1';
    try {
      expect(recordHandedOffPrs('TC-H-01', deps, marks, ledger)).toBe(1);
      expect(recordHandedOffPrs('TC-H-01', deps, marks, ledger)).toBe(0);
      expect(recordPrOpenedOnce({ seat: 'TC-H-01', cell: 'MINE-WAIT', pr: 41003, nowMs: deps.now(), marks, ledger })).toBe(true);
    } finally { delete process.env.ELANOUS_FED_STATE_IN_TEST; }
    const rows = readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Fact);
    expect(rows.map((r) => `${r.type} ${r.seat} ${r.cell} ${r.state} ${r.ref}`)).toEqual(['work TC-H-01 MINE-WAIT pr-opened #41001', 'work TC-H-01 MINE-WAIT pr-opened #41003']);
    // marks of cells no longer open on the board are dropped on the next write
    expect(recordPrOpenedOnce({ seat: 'TC-H-01', cell: 'NEW', pr: 41004, nowMs: deps.now(), marks, ledger, openCells: new Set(['NEW']) })).toBe(true);
    expect(Object.keys(JSON.parse(readFileSync(marks, 'utf8')) as Record<string, number>)).toEqual(['TC-H-01|NEW|41004']);
  });
});

describe('Terra r1 (#40809) fixes', () => {
  test('a failed ledger write leaves no mark — the next pull retries pr-opened', () => {
    const d = tmp();
    const marks = join(d, 'seen.json');
    const badLedger = join(d, 'facts.jsonl', 'not-a-dir'); // a path under a file name that does not exist as a dir → write fails
    writeFileSync(join(d, 'facts.jsonl'), '');
    expect(recordPrOpenedOnce({ seat: 'H-1', cell: 'C', pr: 1, nowMs: 1, marks, ledger: badLedger })).toBe(false);
    expect(recordPrOpenedOnce({ seat: 'H-1', cell: 'C', pr: 1, nowMs: 2, marks, ledger: join(d, 'ok.jsonl') })).toBe(true);
    expect(Object.keys(JSON.parse(readFileSync(marks, 'utf8')) as Record<string, number>)).toEqual(['H-1|C|1']);
  });

  test('a coordinator that loses the writer race between owner and writer writes reports a lost claim, not a claim', () => {
    const cells: BoardCell[] = [{ id: 'ONLY', title: 'one cell', status: 'yellow', priority: 'P1', updatedAt: '2026-11-29T00:00:00.000Z' }];
    const rows: Record<string, unknown>[] = [];
    const r = workNext('UX', {
      now: () => Date.parse('2026-11-29T01:00:00.000Z'), version: '9.9.9', cells: () => cells, scopeOf: () => 'OP', homeScope: 'UX',
      lastActiveMs: () => undefined, isCoordinator: (s) => s === 'UX', record: (row) => { rows.push(row); },
      swap: () => ({ outcome: 'swapped' }), setWriter: () => ({ outcome: 'lost' }),
    });
    expect(r.code).toBe(3);
    expect(rows.map((x) => `${String(x.outcome)} ${String(x.cell ?? '-')} ${String(x.why ?? '-')}`)).toEqual(['lost ONLY writer-raced', 'empty - -']);
  });

  test('the shared pull row (every door: CLI · knock · hand steward) writes claimed, and pr-opened for waiting cells', () => {
    const d = tmp();
    const ledger = join(d, 'facts.jsonl');
    const marks = join(d, 'seen.json');
    const cells: BoardCell[] = [{ id: 'W', title: 'w', status: 'yellow', owner: 'TC-H-01', updatedAt: '2026-11-29T00:00:00.000Z' }];
    const deps = { cells: () => cells, now: () => 5, waitOf: () => 'awaiting-verdict' as const, prDone: () => null, prsNaming: () => [41010] };
    pullRowEvents('TC-H-01', { outcome: 'claimed', cell: 'NEXT', waiting: ['W:awaiting-verdict'] }, deps, { ledger, marks });
    pullRowEvents('TC-H-01', { outcome: 'empty' }, deps, { ledger, marks });
    const rows = readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Fact);
    expect(rows.map((r) => `${r.seat} ${r.cell} ${r.state} ${r.ref ?? '-'}`)).toEqual(['TC-H-01 NEXT claimed -', 'TC-H-01 W pr-opened #41010']);
  });
});

describe('ⓓ judge seats never knock on the maker board', () => {
  test('a JUD*/REVIEW* seat mounts no work-pull knock; a hand does', () => {
    const logs: string[] = [];
    const base = { busy: () => false, personTurnStarted: () => true, enqueueNotice: () => {}, injectKey: () => {}, queueWake: {},
      pullDeps: { pull: () => ({ kind: 'no-work' as const, evidence: 'x' }) }, schedule: () => () => {}, log: (e: string, d?: Record<string, unknown>) => { logs.push(`${e} ${String(d?.seat)} ${String(d?.reason)}`); } };
    expect(mountSeatWorkPull({ ...base, seat: 'JUD-3' })).toBeNull();
    expect(mountSeatWorkPull({ ...base, seat: 'REVIEW-1' })).toBeNull();
    expect(typeof mountSeatWorkPull({ ...base, seat: 'TC-H-01' })).toBe('function');
    expect(logs.filter((l) => l.startsWith('work-pull.skipped'))).toEqual(['work-pull.skipped JUD-3 judge-seat', 'work-pull.skipped REVIEW-1 judge-seat']);
  });
});

describe('the contract wake path is the path msg-wake takes', () => {
  test('eln → own mail watch · codex / claude-code on els → els input', async () => {
    const root = tmp();
    const seats = [
      { address: 'H-ELN', host: 'local', target: 'els:w1/t1/p1', wake: 'els', replyBody: 'agent', optIn: true, runtime: 'eln' },
      { address: 'H-CODEX', host: 'local', target: 'els:w1/t1/p2', wake: 'els', replyBody: 'agent', optIn: true, runtime: 'codex' },
      { address: 'H-CLAUDE', host: 'local', target: 'els:w1/t1/p3', wake: 'els', replyBody: 'agent', optIn: true, runtime: 'claude-code' },
    ] as const;
    for (const s of seats) mkdirSync(join(root, s.address), { recursive: true });
    const registryPath = join(root, 'seat-registry.json');
    writeFileSync(registryPath, JSON.stringify({ version: 1, seats }));
    const got: string[] = [];
    for (const s of seats) {
      const o = await wakeRecipient(s.address, 1, { from: 'OP', kind: 'request' }, { registryPath, seatStateRoot: root, live: false });
      got.push(`${s.address} ${wakePathOf(s)} ${o.result} ${o.wake} ${o.runtime ?? '-'}`);
    }
    expect(got).toEqual([
      'H-ELN eln-queue eln-mail-watch els eln',
      'H-CODEX els-input skipped-test-universe els external-cli',
      'H-CLAUDE els-input skipped-test-universe els external-cli',
    ]);
  });
});
