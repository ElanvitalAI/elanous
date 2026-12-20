// LAND-REPAIR-CLOSED-PR-CLAIMABLE — a LAND-REPAIR-N cell whose PR #N is CLOSED (no merge) and that no open PR names is obsolete:
// `work next` never offers it, a hand holding it lets go, and the cell is settled done. Expected values are literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, listChecklist, setItem, swapOwnerIf } from '../../release-loop/checklist.js';
import { workNext, type BoardCell, type WorkNextDeps } from './work-next.js';
import { closedPrReader, type ClosedPrReaderDeps } from '../../kit/work-pull/closed-pr.js';
import { closedRepairDeps } from '../../kit/work-pull/closed-repair-live.js';

const V = '9.9.9';
const NOW = Date.parse('2026-12-19T12:00:00.000Z');
const dirs: string[] = [];
afterEach(() => { resetElanousConfigDir(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function ledger(): string { const d = mkdtempSync(join(tmpdir(), 'work-next-closed-')); dirs.push(d); setElanousConfigDir(d); return d; }

const CLOSED = new Set([101, 102, 103]);
function deps(over: Partial<WorkNextDeps> = {}, rows: Record<string, unknown>[] = []): WorkNextDeps {
  return {
    now: () => NOW, version: V,
    cells: () => listChecklist(V).items as readonly BoardCell[],
    scopeOf: () => 'OP',
    lastActiveMs: () => undefined,
    swap: (id, input) => swapOwnerIf(V, id, input),
    record: (row) => { rows.push(row); },
    prMerged: () => false,
    prClosed: (pr) => CLOSED.has(pr),
    closeObsoleteRepair: (cell, pr, state) => { setItem(V, cell.id, { status: 'done', evidence: `PR #${pr} ${state}` }, 'test'); },
    ...over,
  };
}
function board(): void {
  for (const n of [101, 102, 103, 104]) addItem(V, { id: `LAND-REPAIR-${n}`, title: `repair #${n}`, priority: 'P0' });
}

describe('LAND-REPAIR-CLOSED-PR-CLAIMABLE', () => {
  test('3 closed-PR repair cells + 1 open → the pull claims the open one only (closed claims 0 · open claims 1)', () => {
    ledger(); board();
    const rows: Record<string, unknown>[] = [];
    const r = workNext('HAND-01', deps({}, rows));
    expect([r.code, r.code === 0 ? r.cell.id : null]).toEqual([0, 'LAND-REPAIR-104']);
    const claimed = rows.filter((x) => x.outcome === 'claimed').map((x) => x.cell);
    expect(claimed).toEqual(['LAND-REPAIR-104']);
    // the next hand finds nothing: the closed ones are never offered
    const second = workNext('HAND-02', deps());
    expect(second.code).toBe(3);
  });

  test('repair off (prClosed absent) → a closed-PR cell is claimed — the RED the fix turns green', () => {
    ledger(); board();
    const r = workNext('HAND-01', deps({ prClosed: undefined }));
    expect([r.code, r.code === 0 ? r.cell.id : null]).toEqual([0, 'LAND-REPAIR-101']);
  });

  test('a hand holding a closed-PR cell lets go: the cell is settled done and the pull moves on', () => {
    ledger(); board();
    setItem(V, 'LAND-REPAIR-101', { owner: 'HAND-01' }, 'test');
    const rows: Record<string, unknown>[] = [];
    const r = workNext('HAND-01', deps({}, rows));
    expect([r.code, r.code === 0 ? r.cell.id : null]).toEqual([0, 'LAND-REPAIR-104']);
    expect(rows.find((x) => x.outcome === 'obsolete-repair-release')?.cells).toEqual(['LAND-REPAIR-101:#101:closed']);
    const after = listChecklist(V).items.find((c) => c.id === 'LAND-REPAIR-101');
    expect(after?.status).toBe('done');
  });

  test('r1 ① a closed-PR board cell nobody writes is settled done by the pull that meets it', () => {
    ledger(); board();
    workNext('HAND-01', deps());
    const st = Object.fromEntries(listChecklist(V).items.map((c) => [c.id, c.status]));
    expect([st['LAND-REPAIR-101'], st['LAND-REPAIR-102'], st['LAND-REPAIR-103']]).toEqual(['done', 'done', 'done']);
    expect(listChecklist(V).items.find((c) => c.id === 'LAND-REPAIR-101')?.evidence).toBe('PR #101 closed');
  });

  test('r1 ② a MERGED repair cell stays off the pool even when an open PR names it', () => {
    ledger();
    addItem(V, { id: 'LAND-REPAIR-201', title: 'merged repair', priority: 'P0' });
    const r = workNext('HAND-01', deps({ prMerged: (pr) => pr === 201, prClosed: () => false, successorPrOf: () => 9001 }));
    expect(r.code).toBe(3);
  });

  test('r2 ④ a hand-held MERGED repair cell is released and settled done with its evidence', () => {
    ledger();
    addItem(V, { id: 'LAND-REPAIR-202', title: 'merged repair', priority: 'P0' });
    setItem(V, 'LAND-REPAIR-202', { owner: 'HAND-01' }, 'test');
    const rows: Record<string, unknown>[] = [];
    const r = workNext('HAND-01', deps({ prMerged: (pr) => pr === 202, prClosed: () => false }, rows));
    expect(r.code).toBe(3);
    expect(rows.find((x) => x.outcome === 'obsolete-repair-release')?.cells).toEqual(['LAND-REPAIR-202:#202:merged']);
    const c = listChecklist(V).items.find((x) => x.id === 'LAND-REPAIR-202');
    expect([c?.status, c?.evidence]).toEqual(['done', 'PR #202 merged']);
  });

  test('r2 ① an unwritten closed-PR cell off the pool for a wait / open predecessor is settled too', () => {
    ledger();
    addItem(V, { id: 'LAND-REPAIR-301', title: 'waiting', priority: 'P0' });
    addItem(V, { id: 'GATE', title: 'open predecessor', priority: 'P2' });
    addItem(V, { id: 'LAND-REPAIR-302', title: 'pred open', priority: 'P0', predecessors: ['GATE'] });
    workNext('HAND-01', deps({ prClosed: (pr) => pr === 301 || pr === 302, waitOf: (c) => (c.id === 'LAND-REPAIR-301' ? 'awaiting-verdict' : null) }));
    const st = Object.fromEntries(listChecklist(V).items.map((c) => [c.id, c.status]));
    expect([st['LAND-REPAIR-301'], st['LAND-REPAIR-302']]).toEqual(['done', 'done']);
  });

  test('r2 ② a reopened PR (stale snapshot · cached CLOSED) does not free its hand: the live confirm says open', () => {
    ledger(); board();
    setItem(V, 'LAND-REPAIR-101', { owner: 'HAND-01' }, 'test');
    // the settle's live read says «not closed» (reopened) → no write → the hand keeps its cell
    const r = workNext('HAND-01', deps({ closeObsoleteRepair: (c) => c.id !== 'LAND-REPAIR-101' }));
    expect([r.code, r.code === 4 ? r.cell.id : null]).toEqual([4, 'LAND-REPAIR-101']);
    expect(listChecklist(V).items.find((c) => c.id === 'LAND-REPAIR-101')?.status).toBe('yellow');
  });

  test('r3 ⑤ a settle that fails (budget out · write refused) keeps the hand on its closed-PR cell', () => {
    ledger(); board();
    setItem(V, 'LAND-REPAIR-102', { owner: 'HAND-01' }, 'test');
    const r = workNext('HAND-01', deps({ closeObsoleteRepair: () => { throw new Error('write refused'); } }));
    expect([r.code, r.code === 4 ? r.cell.id : null]).toEqual([4, 'LAND-REPAIR-102']);
  });

  test('r3 ③ a MERGED cell an open successor PR names stays off the pool and is settled done', () => {
    ledger();
    addItem(V, { id: 'LAND-REPAIR-203', title: 'merged · rebuilt', priority: 'P0' });
    const r = workNext('HAND-01', deps({ prMerged: (pr) => pr === 203, prClosed: () => false, successorPrOf: () => 9002 }));
    expect(r.code).toBe(3);
    expect(listChecklist(V).items.find((c) => c.id === 'LAND-REPAIR-203')).toMatchObject({ status: 'done', evidence: 'PR #203 merged' });
  });

  test('r3 ① an unwritten closed-PR board cell is settled even when the caller just continues its own WIP', () => {
    ledger(); board();
    addItem(V, { id: 'MY-WIP', title: 'own cell', priority: 'P0' });
    setItem(V, 'MY-WIP', { owner: 'HAND-01' }, 'test');
    const r = workNext('HAND-01', deps());
    expect([r.code, r.code === 4 ? r.cell.id : null]).toEqual([4, 'MY-WIP']);
    expect(listChecklist(V).items.find((c) => c.id === 'LAND-REPAIR-103')?.status).toBe('done');
  });

  test('an open rebuild PR naming the cell keeps it live (successor carries the evidence on)', () => {
    ledger(); board();
    setItem(V, 'LAND-REPAIR-101', { owner: 'HAND-01' }, 'test');
    const r = workNext('HAND-01', deps({ successorPrOf: (c) => (c.id === 'LAND-REPAIR-101' ? 9001 : undefined) }));
    expect([r.code, r.code === 4 ? r.cell.id : null]).toEqual([4, 'LAND-REPAIR-101']);
    expect(listChecklist(V).items.find((c) => c.id === 'LAND-REPAIR-101')?.status).toBe('yellow');
  });
});

describe('closedPrReader', () => {
  const base = (dir: string, over: Partial<ClosedPrReaderDeps> = {}): ClosedPrReaderDeps => ({ cachePath: join(dir, 'closed-prs.json'), stateOf: () => null,
    isOpen: (pr: number) => pr === 9, openKnown: () => true, budget: 10, totalMs: 6000, perReadMs: 3000, closedTtlMs: 60_000, now: () => NOW, ...over });
  test('closed only on a positive answer · open / unreadable / no snapshot = not closed', () => {
    const dir = ledger();
    const states: Record<number, string> = { 1: 'CLOSED', 2: 'MERGED', 3: 'OPEN' };
    const r = closedPrReader(base(dir, { stateOf: (pr) => { if (pr === 4) throw new Error('gh down'); return states[pr] ?? null; } }));
    expect([r(1), r(2), r(3), r(4), r(9)]).toEqual([true, false, false, false, false]);
    expect(closedPrReader(base(dir, { openKnown: () => false, stateOf: () => 'CLOSED' }))(1)).toBe(false);
  });
  test('r1 ③ CLOSED cache expires and confirm() reads live: a reopened PR missing from a stale snapshot is not closed', () => {
    const dir = ledger();
    let state = 'CLOSED'; let calls = 0; let t = NOW;
    const mk = () => closedPrReader(base(dir, { now: () => t, stateOf: () => { calls += 1; return state; } }));
    expect(mk()(5)).toBe(true);
    state = 'OPEN'; // reopened · the stale open snapshot still misses it
    expect(mk()(5)).toBe(true); // inside the TTL the cache answers …
    expect(mk().confirm(5)).toBe(false); // … but the write gate reads live
    t = NOW + 120_000;
    expect(mk()(5)).toBe(false); // past the TTL: re-read
    expect(calls).toBe(3);
  });
  test('r1 ④ one pull spends at most its read budget and wall time (each read clipped to what is left)', () => {
    const dir = ledger();
    let t = NOW; const asked: number[] = [];
    const r = closedPrReader(base(dir, { now: () => t, totalMs: 6000, perReadMs: 3000, budget: 10,
      stateOf: (_pr, ms) => { asked.push(ms); t += ms; return null; } })); // every read times out
    expect([r(11), r(12), r(13), r(14)]).toEqual([false, false, false, false]);
    expect(asked).toEqual([3000, 3000]); // 6 s spent → the rest answer «not closed» without a call
    const few = closedPrReader(base(dir, { budget: 1, stateOf: () => 'CLOSED' }));
    expect([few(21), few(22)]).toEqual([true, false]);
  });
  test('r3 ②④ one reader = one pull: its budget spans every board and its whole life; the next pull reads fresh', () => {
    const dir = ledger();
    let t = NOW; let calls = 0; let state = 'OPEN';
    const pull1 = closedPrReader(base(dir, { budget: 2, now: () => t, stateOf: () => { calls += 1; return state; } }));
    for (const board of [[31, 32], [33, 34], [35]]) for (const pr of board) pull1(pr); // three boards
    t = NOW + 60_000; // the same pull, much later
    pull1(36);
    expect(calls).toBe(2);
    state = 'CLOSED';
    expect(pull1(31)).toBe(false); // memo of this pull
    const pull2 = closedPrReader(base(dir, { budget: 2, now: () => t, stateOf: () => { calls += 1; return state; } }));
    expect(pull2(31)).toBe(true); // a new pull sees the new state
  });
  test('confirm reads live once per PR per pull and its answer gates the settle', () => {
    const dir = ledger();
    let calls = 0;
    const r = closedPrReader(base(dir, { budget: 1, stateOf: () => { calls += 1; return 'CLOSED'; } }));
    expect([r.confirm(41), r.confirm(41), r(41)]).toEqual([true, true, true]);
    expect(calls).toBe(1);
  });
});

describe('wired path (closedRepairDeps as the CLI builds it · gh and the open snapshot replaced)', () => {
  const wired = (dir: string, pullKey: object, open: number[], states: Record<number, string>, over: { budget?: number; calls?: number[] } = {}) =>
    closedRepairDeps({ pullKey, version: V, seat: 'HAND-01', now: NOW, cachePath: join(dir, 'closed-prs.json'), budget: over.budget ?? 4,
      clock: () => NOW, openPrs: () => open.map((number) => ({ number, title: `pr ${number}`, branch: `b/${number}` })),
      stateOf: (pr) => { over.calls?.push(pr); return states[pr] ?? null; } });

  test('an open rebuild protects CLOSED WIP across boards even if a second snapshot read would fail', () => {
    const dir = ledger();
    addItem(V, { id: 'LAND-REPAIR-701', title: 'repair 701', owner: 'HAND-01', priority: 'P0' });
    let reads = 0;
    const input = {
      pullKey: {}, version: V, seat: 'HAND-01', now: NOW, cachePath: join(dir, 'closed-prs.json'),
      openPrs: () => {
        if (++reads > 1) throw new Error('snapshot unavailable');
        return [{ number: 702, title: 'Rebuild', branch: 'hand/land-repair-701' }];
      },
      stateOf: () => 'CLOSED',
    };
    expect(closedRepairDeps(input).prClosed(700)).toBe(true);
    const r = workNext('HAND-01', deps({ prMerged: () => false, ...closedRepairDeps(input) }));
    expect(listChecklist(V).items[0]).toMatchObject({ status: 'yellow', owner: 'HAND-01' });
    expect(r.code).toBe(4);
    expect(reads).toBe(1);
  });

  test('r4 ① consecutive pulls with different open snapshots: the second pull sees the new CLOSED state', () => {
    const dir = ledger();
    addItem(V, { id: 'LAND-REPAIR-501', title: 'repair 501', priority: 'P0' });
    // pull 1: #501 is open → nothing happens · the hand gets the cell
    const r1 = workNext('HAND-01', deps({ prMerged: () => false, ...wired(dir, {}, [501], { 501: 'OPEN' }) }));
    expect([r1.code, r1.code === 0 ? r1.cell.id : null]).toEqual([0, 'LAND-REPAIR-501']);
    // pull 2 (new context): #501 closed since → the hand lets go and the cell is settled with the evidence line
    const rows: Record<string, unknown>[] = [];
    const r2 = workNext('HAND-01', deps({ prMerged: () => false, ...wired(dir, {}, [], { 501: 'CLOSED' }) }, rows));
    expect(r2.code).toBe(3);
    expect(rows.find((x) => x.outcome === 'obsolete-repair-release')?.cells).toEqual(['LAND-REPAIR-501:#501:closed']);
    const c = listChecklist(V).items.find((x) => x.id === 'LAND-REPAIR-501');
    expect(c?.status).toBe('done');
    expect(c?.evidence?.startsWith('[work next · LAND-REPAIR-CLOSED-PR-CLAIMABLE 2026-12-19T12:00:00.000Z] PR #501 CLOSED')).toBe(true);
  });

  test('r4 ② the last read budget answers the pool check only: the settle cannot confirm → no write, the hand keeps its cell', () => {
    const dir = ledger();
    addItem(V, { id: 'LAND-REPAIR-601', title: 'repair 601', priority: 'P0' });
    setItem(V, 'LAND-REPAIR-601', { owner: 'HAND-01' }, 'test');
    const calls: number[] = [];
    const r = workNext('HAND-01', deps({ prMerged: () => false, ...wired(dir, {}, [], { 601: 'CLOSED' }, { budget: 1, calls }) }));
    expect(calls).toEqual([601]); // one read: the CLOSED check · the confirm finds no budget left
    expect([r.code, r.code === 4 ? r.cell.id : null]).toEqual([4, 'LAND-REPAIR-601']);
    expect(listChecklist(V).items.find((x) => x.id === 'LAND-REPAIR-601')?.status).toBe('yellow');
  });
});
