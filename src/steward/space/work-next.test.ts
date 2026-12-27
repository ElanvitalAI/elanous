// `eln work next` — PULL claim on the real checklist ledger (temp config dir). Expected values are literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDir, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, listChecklist, setItem, setWriterIf, swapOwnerIf } from '../../release-loop/checklist.js';
import { workNext, readyCells, poolCandidates, type BoardCell, type WorkNextDeps } from './work-next.js';
import { setSeatAliasReader } from '../../msg/msg-store.js';
import { closedRepairDeps } from '../../kit/work-pull/closed-repair-live.js';
import { freshPullHint, legacyPullPolicy } from '../../kit/work-pull/index.js';

const V = '9.9.9';
const NOW = Date.parse('2026-11-25T08:00:00.000Z');
const dirs: string[] = [];
afterEach(() => { resetElanousConfigDir(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function ledger(): void { const d = mkdtempSync(join(tmpdir(), 'work-next-')); dirs.push(d); setElanousConfigDir(d); }

const SCOPE: Record<string, string> = { 'TC-1': 'TC', 'TC-2': 'TC', 'TC-3': 'TC', 'UX-1': 'UX' };
function deps(over: Partial<WorkNextDeps> = {}, rows: Record<string, unknown>[] = []): WorkNextDeps {
  return {
    now: () => NOW, version: V,
    cells: () => listChecklist(V).items as readonly BoardCell[],
    scopeOf: (s) => SCOPE[s] ?? 'OP',
    lastActiveMs: () => undefined,
    swap: (id, input) => swapOwnerIf(V, id, input),
    record: (row) => { rows.push(row); },
    ...over,
  };
}

describe('LAND-REPAIR-CLOSED-PR-CLAIMABLE', () => {
  function repairPull(successor = false) {
    const reads: number[] = [];
    const rows: Record<string, unknown>[] = [];
    const result = workNext('HAND-01', deps({
      prMerged: () => false,
      ...closedRepairDeps({
        pullKey: {}, version: V, seat: 'HAND-01', now: NOW, cachePath: join(getElanousConfigDir(), 'closed.json'),
        openPrs: () => successor
          ? [{ number: 905, title: 'Rebuild', branch: 'hand/01/land-repair-901' }]
          : [{ number: 904, title: 'Open', branch: 'feature/open' }],
        stateOf: (pr) => { reads.push(pr); return [901, 902, 903].includes(pr) ? 'CLOSED' : 'OPEN'; },
      }),
    }, rows));
    return { result, rows, reads };
  }

  test('only the open repair is claimed, even with closed WIP', () => {
    ledger();
    for (const pr of [901, 902, 903, 904]) addItem(V, { id: `LAND-REPAIR-${pr}`, title: `Repair #${pr}`, priority: 'P1' });
    setItem(V, 'LAND-REPAIR-901', { owner: 'HAND-01' }, 'test');
    const { result, rows, reads } = repairPull();
    expect(reads.slice(0, 2)).toEqual([901, 901]);
    expect(result.code === 0 && result.cell.id).toBe('LAND-REPAIR-904');
    expect(rows.find(r => r.outcome === 'claimed')).toMatchObject({
      skipped: { 'merged-repair': ['LAND-REPAIR-901', 'LAND-REPAIR-902', 'LAND-REPAIR-903'] },
    });
    expect(rows.find(r => r.outcome === 'obsolete-repair-release')?.cells).toEqual(['LAND-REPAIR-901:#901:closed']);
    expect(listChecklist(V).items.filter(c => c.status === 'done').map(c => c.id).sort())
      .toEqual(['LAND-REPAIR-901', 'LAND-REPAIR-902', 'LAND-REPAIR-903']);
  });

  test('an open rebuild naming the closed repair on its branch keeps the author’s WIP', () => {
    ledger();
    addItem(V, { id: 'LAND-REPAIR-901', title: 'Repair #901', owner: 'HAND-01', priority: 'P0' });
    const { result } = repairPull(true);
    expect(result.code === 4 && result.cell.id).toBe('LAND-REPAIR-901');
    expect(listChecklist(V).items[0]).toMatchObject({ owner: 'HAND-01', status: 'yellow' });
  });
});

describe('pool candidate safety', () => {
  test('a ready-PR cell is excluded; if the PR protection lookup errors, it fails closed too', () => {
    const cells = [
      { id: 'READY-PR', title: 'ready PR', status: 'yellow', updatedAt: '2026-11-25T00:00:00Z' },
      { id: 'FREE', title: 'free', status: 'yellow', updatedAt: '2026-11-25T00:00:00Z' },
    ] as const satisfies readonly BoardCell[];
    const common = { seat: 'TC-1', scope: 'TC', nowMs: NOW, scopeOf: () => 'TC', lastActiveMs: () => undefined,
      isCoordinator: () => false, isJudge: () => false, priorityOrder: [], skills: [], liveWriter: () => undefined };
    const protectedCells = poolCandidates(cells, { ...common, prProtected: (c) => c.id === 'READY-PR' }).map((c) => c.cell.id);
    expect(protectedCells).toEqual(['FREE']);
    const lookupFailure = poolCandidates(cells, { ...common, prProtected: () => { throw new Error('PR lookup unavailable'); } });
    expect(lookupFailure).toEqual([]);
  });
});

describe('predecessor safety in both selectors', () => {
  test('missing or unfinished predecessors block; green and done predecessors allow selection', () => {
    const cell = (id: string, status: string, predecessors: string[] = []): BoardCell => ({ id, title: id, status, predecessors, updatedAt: '2026-11-25T00:00:00Z' });
    const cells = [cell('OPEN', 'yellow'), cell('GREEN', 'green'), cell('DONE', 'done'),
      cell('MISSING-DEP', 'yellow', ['ABSENT']), cell('OPEN-DEP', 'yellow', ['OPEN']),
      cell('READY', 'yellow', ['GREEN', 'DONE'])];
    const common = { seat: 'TC-1', scope: 'TC', nowMs: NOW, scopeOf: () => 'TC', lastActiveMs: () => undefined };
    const local = readyCells(cells, common).map((c) => c.id);
    const pool = poolCandidates(cells, { ...common, isCoordinator: () => false, isJudge: () => false, priorityOrder: [], skills: [] }).map((c) => c.cell.id);
    for (const ids of [local, pool]) {
      expect(ids).not.toContain('MISSING-DEP');
      expect(ids).not.toContain('OPEN-DEP');
      expect(ids).toContain('READY');
    }
  });
});

describe('eln work next', () => {
  test('checklist block disposition excludes held and pool cells, but a changed disposition allows selection', () => {
    ledger();
    addItem(V, { id: 'PARKED', title: 'blocked owned cell', priority: 'P0', owner: 'TC-1' });
    addItem(V, { id: 'POOL-BLOCKED', title: 'blocked pool cell', priority: 'P0' });
    addItem(V, { id: 'FREE', title: 'free cell', priority: 'P1' });
    setItem(V, 'PARKED', { disposition: 'block' }, 'OP');
    setItem(V, 'POOL-BLOCKED', { disposition: 'block' }, 'OP');
    const r = workNext('TC-1', deps());
    expect([r.code, r.code === 0 ? r.cell.id : null]).toEqual([0, 'FREE']);
    setItem(V, 'PARKED', { disposition: 'move' }, 'OP');
    const again = workNext('TC-1', deps());
    expect(again.code).toBe(4);
    expect(again.code === 4 && again.cell.id).toBe('PARKED');
  });
  test('two seats claim concurrently → one wins, the other gets the next cell or exit 3', () => {
    ledger();
    addItem(V, { id: 'ONLY-1', title: 'the one ready cell', priority: 'P1' });
    // Both seats ranked the board BEFORE either wrote: B's view still shows ONLY-1 unowned.
    const before = listChecklist(V).items as readonly BoardCell[];
    const a = workNext('TC-1', deps({ cells: () => before }));
    const b = workNext('TC-2', deps({ cells: () => before }));
    expect([a.code, b.code]).toEqual([0, 3]);
    expect(a.code === 0 && a.cell.id).toBe('ONLY-1');
    expect(listChecklist(V).items.find((i) => i.id === 'ONLY-1')?.owner).toBe('TC-1');
  });

  test('rank = priority, then deadline version, then oldest; the claim prints cell · title · done-when', () => {
    ledger();
    addItem(V, { id: 'LOW', title: 'p2 cell', priority: 'P2' });
    addItem(V, { id: 'HIGH-LATE', title: 'p1 later deadline', priority: 'P1', deadlineVersion: '9.9.12' });
    addItem(V, { id: 'HIGH-SOON', title: 'p1 sooner deadline', priority: 'P1', deadlineVersion: '9.9.10', doneCriterion: 'focused test green' });
    addItem(V, { id: 'DECIDE', title: 'a decision', priority: 'P0', dispatchKind: 'decision' });
    const r = workNext('TC-1', deps());
    expect(r).toMatchObject({ code: 0, line: 'HIGH-SOON · p1 sooner deadline · done-when: focused test green' });
  });

  test('WIP 1: a seat holding a cell is refused (exit 4) and told its cell; nothing else changes', () => {
    ledger();
    addItem(V, { id: 'MINE', title: 'my cell', priority: 'P1', owner: 'TC-1' });
    addItem(V, { id: 'FREE', title: 'free cell', priority: 'P0' });
    const rows: Record<string, unknown>[] = [];
    const r = workNext('TC-1', deps({}, rows));
    expect([r.code, r.line]).toEqual([4, 'WIP 1 — continue your own cell MINE · my cell · done-when: my cell']);
    expect(listChecklist(V).items.find((i) => i.id === 'FREE')?.owner).toBeUndefined();
    expect(rows.map((x) => [x.seat, x.outcome, x.cell])).toEqual([['TC-1', 'wip', 'MINE']]);
  });

  test('an atomic WIP conflict exits 4 before another cell can be claimed or written', () => {
    ledger();
    addItem(V, { id: 'FIRST', title: 'candidate', priority: 'P0' });
    addItem(V, { id: 'SECOND', title: 'fallback candidate', priority: 'P1' });
    const rows: Record<string, unknown>[] = [];
    const attempts: string[] = [];
    const r = workNext('TC-1', deps({
      swap: (id) => { attempts.push(id); return { outcome: 'lost', wipConflict: 'FIRST' }; },
    }, rows));
    expect([r.code, r.line]).toEqual([4, 'WIP 1 — concurrent claim already holds FIRST']);
    expect(attempts).toEqual(['FIRST']);
    expect(rows.map((row) => [row.outcome, row.cell, row.why])).toEqual([['lost', 'FIRST', 'wip-conflict']]);
    expect(listChecklist(V).items.map((item) => item.owner)).toEqual([undefined, undefined]);
  });

  test('unclaim followed by stale WIP restoration exits 4 atomically without writing either candidate', () => {
    const staleVersion = '9.9.8';
    ledger();
    addItem(V, { id: 'FIRST', title: 'candidate', priority: 'P0' });
    addItem(V, { id: 'SECOND', title: 'fallback candidate', priority: 'P1' });
    addItem(staleVersion, { id: 'STALE-WIP', title: 'previously held cell', priority: 'P1', owner: 'OP-1' });
    expect(setWriterIf(staleVersion, 'STALE-WIP', {
      expectedOwner: 'OP-1', expectedWriter: null, to: 'TC-1', actor: 'TC-1', reason: 'initial WIP',
    }).outcome).toBe('swapped');
    expect(setWriterIf(staleVersion, 'STALE-WIP', {
      expectedOwner: 'OP-1', expectedWriter: 'TC-1', to: null, actor: 'TC-1', reason: 'unclaim',
    }).outcome).toBe('swapped');

    const attempts: string[] = [];
    const r = workNext('TC-1', deps({
      walkedVersions: [staleVersion],
      swap: (id, input) => {
        attempts.push(id);
        const restored = setWriterIf(staleVersion, 'STALE-WIP', {
          expectedOwner: 'OP-1', expectedWriter: null, to: 'TC-1', actor: 'TC-1', reason: 'stale WIP restoration race',
        });
        expect(restored.outcome).toBe('swapped');
        return swapOwnerIf(V, id, input);
      },
    }));

    expect(r).toMatchObject({ code: 4, line: 'WIP 1 — concurrent claim already holds STALE-WIP' });
    expect(attempts).toEqual(['FIRST']);
    expect(listChecklist(V).items.map((item) => item.owner)).toEqual([undefined, undefined]);
    expect(listChecklist(staleVersion).items.find((item) => item.id === 'STALE-WIP')?.writer?.seat).toBe('TC-1');
  });

  test('IDLE-WITH-WORK-CLAIM-FOR: a wait-parked own cell (open park · unanswered) is out of WIP 1 → the next cell; answered → WIP again', () => {
    ledger();
    addItem(V, { id: 'PARKED', title: 'waits on TC', priority: 'P1', owner: 'TC-1' });
    addItem(V, { id: 'NEXT', title: 'next cell', priority: 'P0' });
    let state: 'blocked' | 'reoffer' = 'blocked';
    const blockOf = (c: BoardCell) => (c.id === 'PARKED' ? state : undefined);
    const r = workNext('TC-1', deps({ blockOf }));
    expect([r.code, r.code === 0 ? r.cell.id : null]).toEqual([0, 'NEXT']);
    expect(listChecklist(V).items.find((i) => i.id === 'PARKED')?.owner).toBe('TC-1'); // the park keeps the cell
    state = 'reoffer'; // TC answered: PARKED is active again — with NEXT also held, the hand continues PARKED first (P1 rank aside)
    const again = workNext('TC-1', deps({ blockOf }));
    expect(again.code).toBe(4);
  });

  test('empty board → exit 3 «일감 0»; a cell with an open predecessor or another scope\'s live owner is not READY', () => {
    ledger();
    addItem(V, { id: 'PRE', title: 'predecessor', priority: 'P1', owner: 'UX-1' });
    addItem(V, { id: 'AFTER', title: 'after pre', priority: 'P0', predecessors: ['PRE'] });
    const r = workNext('TC-2', deps({ lastActiveMs: () => NOW - 5 * 60_000 }));
    expect([r.code, r.line]).toEqual([3, '일감 0 — no READY cell in TC or the pool (9.9.9)']);
  });

  test('lease expiry: an owner of the same scope idle past 45 min loses the cell to the puller; an active owner keeps it', () => {
    ledger();
    addItem(V, { id: 'STALE', title: 'stale owned cell', priority: 'P1', owner: 'TC-3' });
    // The cell changed just now (addItem); the owner's activity decides only through max(change, activity).
    const changedAt = Date.parse(listChecklist(V).items[0]!.updatedAt);
    const later = changedAt + 50 * 60_000;
    const active = workNext('TC-1', deps({ now: () => later, lastActiveMs: () => later - 10 * 60_000 }));
    expect(active.code).toBe(3);
    const idle = workNext('TC-1', deps({ now: () => later, lastActiveMs: () => changedAt - 60 * 60_000 }));
    expect(idle).toMatchObject({ code: 0, from: 'TC-3' });
    expect(listChecklist(V).items[0]!.owner).toBe('TC-1');
    // A UX owner never loses a cell to a TC puller, however idle.
    addItem(V, { id: 'UX-STALE', title: 'ux owned', priority: 'P0', owner: 'UX-1' });
    const other = workNext('TC-2', deps({ now: () => later + 60 * 60_000, lastActiveMs: (seat) => (seat === 'TC-1' ? later + 59 * 60_000 : changedAt - 60 * 60_000) }));
    expect(other.code).toBe(3);
  });

  test('rail 30 · a coordinator-held yellow cell is the board: the scope\'s hand claims it, the history keeps «assignedBy»', () => {
    ledger();
    addItem(V, { id: 'LEAD', title: 'leader held', priority: 'P1', owner: 'TC' });
    addItem(V, { id: 'OTHER-LEAD', title: 'another leader', priority: 'P0', owner: 'UX' });
    const r = workNext('TC-1', deps({ lastActiveMs: () => NOW }));
    expect(r).toMatchObject({ code: 0, from: 'TC', line: 'LEAD · leader held · done-when: leader held' });
    const list = listChecklist(V);
    expect(list.items.find((i) => i.id === 'LEAD')?.owner).toBe('TC-1');
    expect(list.items.find((i) => i.id === 'OTHER-LEAD')?.owner).toBe('UX');
    expect(list.history.filter((h) => h.field === 'claim').map((h) => [h.id, h.from, h.reason])).toEqual([['LEAD', 'TC', 'work next · board cell (assignedBy: TC)']]);
  });

  test('rail 30 · WIP counts active cells only: a cell waiting on JUD does not block; an active own cell is handed back first', () => {
    ledger();
    addItem(V, { id: 'WAITS', title: 'waits on jud', priority: 'P1', owner: 'TC-1' });
    addItem(V, { id: 'FREE', title: 'free cell', priority: 'P1' });
    addItem(V, { id: 'FREE-WAITING', title: 'unowned but its PR waits', priority: 'P0' });
    const waitOf = (c: BoardCell) => (c.id === 'WAITS' || c.id === 'FREE-WAITING' ? 'awaiting-verdict' as const : null);
    const rows: Record<string, unknown>[] = [];
    const r = workNext('TC-1', deps({ waitOf }, rows));
    expect(r).toMatchObject({ code: 0, line: 'FREE · free cell · done-when: free cell', waiting: ['WAITS:awaiting-verdict'] });
    expect(rows.map((x) => [x.outcome, x.cell])).toEqual([['claimed', 'FREE']]);
    // Now TC-1 holds FREE (active) and WAITS (waiting) → exit 4 on FREE, nothing new claimed.
    addItem(V, { id: 'MORE', title: 'more', priority: 'P0' });
    const again = workNext('TC-1', deps({ waitOf }));
    expect([again.code, again.line]).toEqual([4, 'WIP 1 — continue your own cell FREE · free cell · done-when: free cell']);
    expect(listChecklist(V).items.find((i) => i.id === 'MORE')?.owner).toBeUndefined();
  });

  describe('federation hand pool [B]', () => {
    const COORD = new Set(['TC', 'UX', 'JUD']);
    const pool = (over: Partial<WorkNextDeps> = {}, rows: Record<string, unknown>[] = [], lends: unknown[] = []): WorkNextDeps =>
      deps({ isCoordinator: (s) => COORD.has(s), scopeOf: (s) => ({ 'TC-1': 'TC', 'TC-2': 'TC', 'UX-1': 'UX', 'JUD-1': 'JUD', 'REVIEW-1': 'JUD' } as Record<string, string>)[s] ?? 'OP',
        lend: (row) => { lends.push(row); }, ...over }, rows);

    test('order: P0 in another space before the home board; the claim is a pool.lend row and a history reason', () => {
      ledger();
      addItem(V, { id: 'HOME-P1', title: 'tc board cell', priority: 'P1', owner: 'TC' });
      addItem(V, { id: 'UX-DEMO', title: 'ux demo cell', priority: 'P0', owner: 'UX' });
      const rows: Record<string, unknown>[] = []; const lends: unknown[] = [];
      const r = workNext('TC-1', pool({}, rows, lends));
      expect(r).toMatchObject({ code: 0, from: 'UX', lentTo: 'UX', line: 'UX-DEMO · ux demo cell · done-when: ux demo cell' });
      expect(lends).toEqual([{ from: 'TC', to: 'UX', seat: 'TC-1', cell: 'UX-DEMO', via: 'work-next' }]);
      expect(rows.map((x) => [x.outcome, x.cell, x.tier, x.event])).toEqual([['claimed', 'UX-DEMO', 'pool-p0', 'pool.lend']]);
      expect(listChecklist(V).history.filter((h) => h.field === 'claim').map((h) => h.reason))
        .toEqual(['work next · board cell (assignedBy: UX) · pool.lend TC→UX (pool-p0)']);
    });

    test('home board before borrowing; borrow only when home is empty; another space\'s live hand keeps its cell', () => {
      ledger();
      addItem(V, { id: 'UX-P1', title: 'ux board', priority: 'P1', owner: 'UX' });
      addItem(V, { id: 'UX-HELD', title: 'ux hand cell', priority: 'P1', owner: 'UX-1' });
      addItem(V, { id: 'TC-P2', title: 'tc board', priority: 'P2', owner: 'TC' });
      const a = workNext('TC-1', pool());
      expect(a).toMatchObject({ code: 0, line: 'TC-P2 · tc board · done-when: tc board' });
      const b = workNext('TC-2', pool());
      expect(b).toMatchObject({ code: 0, from: 'UX', lentTo: 'UX', line: 'UX-P1 · ux board · done-when: ux board' });
      const owners = Object.fromEntries(listChecklist(V).items.map((i) => [i.id, i.owner]));
      expect(owners).toEqual({ 'UX-P1': 'TC-2', 'UX-HELD': 'UX-1', 'TC-P2': 'TC-1' });
    });

    test('priorityOrder ranks pool cells: main red before demo when OP says so; default = P0 by version then age', () => {
      ledger();
      addItem(V, { id: 'DEMO-A', title: 'demo slide', priority: 'P0', owner: 'UX', deadlineVersion: '9.9.9' });
      addItem(V, { id: 'RED-B', title: 'main red typecheck', priority: 'P0', owner: 'TC', deadlineVersion: '9.9.12' });
      expect(workNext('TC-1', pool({ priorityOrder: () => ['main red', 'demo'] }))).toMatchObject({ code: 0, line: 'RED-B · main red typecheck · done-when: main red typecheck' });
      expect(workNext('TC-2', pool())).toMatchObject({ code: 0, line: 'DEMO-A · demo slide · done-when: demo slide' });
    });

    test('maker ≠ judge: makers never take JUD cells, JUD/REVIEW hands never take maker cells → exit 3', () => {
      ledger();
      addItem(V, { id: 'VERDICT', title: 'judge a PR', priority: 'P0', owner: 'JUD' });
      expect(workNext('TC-1', pool()).code).toBe(3);
      expect(workNext('REVIEW-1', pool())).toMatchObject({ code: 0, line: 'VERDICT · judge a PR · done-when: judge a PR' });
      ledger();
      addItem(V, { id: 'MAKE', title: 'build a thing', priority: 'P0', owner: 'UX' });
      addItem(V, { id: 'FREE', title: 'unowned build', priority: 'P0' });
      expect(workNext('JUD-1', pool())).toMatchObject({ code: 3, line: '일감 0 — no READY cell in JUD or the pool (9.9.9)' });
    });

    test('skill tags: a tagged cell is skipped by a hand lacking the tag and taken by one that has it', () => {
      ledger();
      addItem(V, { id: 'ANDROID', title: 'android build', priority: 'P0', owner: 'UX' });
      const tagged = (): readonly BoardCell[] => listChecklist(V).items.map((i) => (i.id === 'ANDROID' ? { ...i, skills: ['android'] } : i)) as readonly BoardCell[];
      expect(workNext('TC-1', pool({ cells: tagged })).code).toBe(3);
      expect(workNext('TC-2', pool({ cells: tagged, skillsOf: () => ['Android', 'ts'] }))).toMatchObject({ code: 0, from: 'UX' });
    });

    test('no home lock: after the borrowed cell closes the hand claims again from the pool', () => {
      ledger();
      addItem(V, { id: 'UX-ONE', title: 'ux one', priority: 'P1', owner: 'UX' });
      addItem(V, { id: 'JUD-ONE', title: 'jud one', priority: 'P1', owner: 'JUD' });
      expect(workNext('TC-1', pool())).toMatchObject({ code: 0, line: 'UX-ONE · ux one · done-when: ux one' });
      expect(workNext('TC-1', pool()).code).toBe(4);
      // The cell closes (green) — the view below is the board after the close; no home lock pins TC-1 to TC.
      const closed = (): readonly BoardCell[] => listChecklist(V).items.map((i) => (i.id === 'UX-ONE' ? { ...i, status: 'green' } : i)) as readonly BoardCell[];
      addItem(V, { id: 'UX-TWO', title: 'ux two', priority: 'P2', owner: 'UX' });
      expect(workNext('TC-1', pool({ cells: closed }))).toMatchObject({ code: 0, line: 'UX-TWO · ux two · done-when: ux two' });
    });
  });

  test('maker ≠ judge (RX-1..4 literals): JUD-B / JUD-3 never claim the four implementation cells; a seat whose federation.yaml role is judge neither', () => {
    ledger();
    addItem(V, { id: 'DEMO-INVEST-ORCH-PIN', title: 'pin the invest orchestration demo', priority: 'P0', owner: 'UX' });
    addItem(V, { id: 'CHECKLIST-OWNER-HAND-SEATS', title: 'checklist owner = hand seats', priority: 'P0' });
    addItem(V, { id: 'ELS-SERVER-COLOR-ENV', title: 'els server color env', priority: 'P1', owner: 'TC' });
    addItem(V, { id: 'WAIT-CYCLE-DETECTOR', title: 'wait cycle detector', priority: 'P1', owner: 'UX' });
    const ladder: Record<string, string> = { 'JUD-B': 'JUD', 'JUD-3': 'JUD', 'ARBITER-1': 'UX', 'TC-1': 'TC' };
    const roles: Record<string, string> = { 'ARBITER-1': 'judge' };
    const d = deps({ scopeOf: (s) => ladder[s] ?? 'OP', isCoordinator: (s) => ['TC', 'UX', 'JUD'].includes(s),
      isJudge: (s) => s.startsWith('JUD') || roles[s] === 'judge' || (ladder[s] ?? '').startsWith('JUD') });
    expect(workNext('JUD-B', d)).toMatchObject({ code: 3 });
    expect(workNext('JUD-3', d)).toMatchObject({ code: 3 });
    expect(workNext('ARBITER-1', d)).toMatchObject({ code: 3 });
    expect(workNext('TC-1', d)).toMatchObject({ code: 0, line: 'DEMO-INVEST-ORCH-PIN · pin the invest orchestration demo · done-when: pin the invest orchestration demo' });
    expect(listChecklist(V).items.map((i) => [i.id, i.owner ?? null])).toEqual([
      ['DEMO-INVEST-ORCH-PIN', 'TC-1'], ['CHECKLIST-OWNER-HAND-SEATS', null], ['ELS-SERVER-COLOR-ENV', 'TC'], ['WAIT-CYCLE-DETECTOR', 'UX'],
    ]);
  });
});

describe('POOL-PULL-NEEDS-SPEC — pull.requireDoneWhen', () => {
  test('a cell without done-when is not offered; a cell with one is; the ledger row names the skipped cell', () => {
    ledger();
    addItem(V, { id: 'NO-SPEC', title: 'kpi contract unknown', priority: 'P0' });
    addItem(V, { id: 'HAS-SPEC', title: 'measurable cell', priority: 'P2', doneCriterion: 'focused test green' });
    const rows: Record<string, unknown>[] = [];
    const r = workNext('TC-1', deps({ requireDoneWhen: () => true }, rows));
    expect(r).toMatchObject({ code: 0, line: 'HAS-SPEC · measurable cell · done-when: focused test green' });
    expect(rows.at(-1)).toMatchObject({ outcome: 'claimed', cell: 'HAS-SPEC', skipped: { 'needs-spec': ['NO-SPEC'] } });
    expect(listChecklist(V).items.map((i) => [i.id, i.owner ?? null])).toEqual([['NO-SPEC', null], ['HAS-SPEC', 'TC-1']]);
  });

  test('only cells without done-when → exit 3 and the breakdown says needs-spec', () => {
    ledger();
    addItem(V, { id: 'NO-SPEC', title: 'kpi contract unknown', priority: 'P0' });
    addItem(V, { id: 'BLANK-SPEC', title: 'blank done line', priority: 'P1', doneCriterion: '   ' });
    const rows: Record<string, unknown>[] = [];
    const r = workNext('TC-1', deps({ requireDoneWhen: () => true }, rows));
    expect(r.code).toBe(3);
    expect(r.code === 3 && r.breakdown?.endsWith(' · needs-spec 2 (no done-when — OP sets one)')).toBe(true);
    expect(rows.at(-1)).toMatchObject({ outcome: 'empty', skipped: { 'needs-spec': ['NO-SPEC', 'BLANK-SPEC'] } });
  });

  test('policy false (and absent) → the cell without done-when is offered as before', () => {
    ledger();
    addItem(V, { id: 'NO-SPEC', title: 'kpi contract unknown', priority: 'P0' });
    const off = workNext('TC-1', deps({ requireDoneWhen: () => false }));
    expect(off).toMatchObject({ code: 0, line: 'NO-SPEC · kpi contract unknown · done-when: kpi contract unknown' });
    ledger();
    addItem(V, { id: 'NO-SPEC', title: 'kpi contract unknown', priority: 'P0' });
    expect(workNext('TC-2', deps()).code).toBe(0);
  });
});

describe('SEAT-WORK-PULL-SKIP-COORDINATOR — mine/held WIP-1 exclusions', () => {
  test('own yellow cell with unfinished or missing predecessors never returns code=4 wip-continue; becomes WIP-1 once predecessors are green', () => {
    ledger();
    addItem(V, { id: 'PRE-YELLOW', title: 'still open', priority: 'P1', owner: 'TC-2' });
    addItem(V, { id: 'MINE-UNMET', title: 'waits on yellow pred', priority: 'P0', owner: 'TC-1', predecessors: ['PRE-YELLOW'] });
    addItem(V, { id: 'READY-NEXT', title: 'claimable now', priority: 'P1' });

    const r = workNext('TC-1', deps());
    expect(r).toMatchObject({ code: 0, line: 'READY-NEXT · claimable now · done-when: claimable now' });
    expect(listChecklist(V).items.find((i) => i.id === 'READY-NEXT')?.owner).toBe('TC-1');

    // Missing predecessor on an in-memory board cell also never returns code=4 wip-continue -> code=3 (empty)
    const missingPreBoard: BoardCell[] = [
      { id: 'MINE-MISSING-PRE', title: 'waits on missing pred', status: 'yellow', owner: 'TC-1', predecessors: ['ABSENT-PRE'], priority: 'P0', updatedAt: '2026-11-25T00:00:00Z' },
    ];
    expect(workNext('TC-1', deps({ cells: () => missingPreBoard })).code).toBe(3);

    // When predecessor becomes green (and no other READY cell), MINE-UNMET IS active WIP-1 -> code=4
    const greenBoard: BoardCell[] = [
      { id: 'PRE-YELLOW', title: 'done now', status: 'green', owner: 'TC-2', priority: 'P1', updatedAt: '2026-11-25T00:00:00Z' },
      { id: 'MINE-UNMET', title: 'waits on yellow pred', status: 'yellow', owner: 'TC-1', predecessors: ['PRE-YELLOW'], priority: 'P0', updatedAt: '2026-11-25T00:00:00Z' },
    ];
    const afterGreen = workNext('TC-1', deps({ cells: () => greenBoard }));
    expect(afterGreen.code).toBe(4);
    expect(afterGreen.code === 4 && afterGreen.cell.id).toBe('MINE-UNMET');
  });

  test('coordinator board owner cells without self-writer never return code=4 wip-continue; explicit self-writer still returns code=4', () => {
    const boardCells: BoardCell[] = [
      { id: 'BOARD-1', title: 'queued for hands', status: 'yellow', owner: 'TC', priority: 'P0', updatedAt: '2026-11-25T00:00:00Z' },
      { id: 'BOARD-2', title: 'expired hand writer', status: 'yellow', owner: 'TC', writer: { seat: 'TC-1', at: '2026-11-25T00:00:00Z' }, priority: 'P1', updatedAt: '2026-11-25T00:00:00Z' },
    ];
    const coordDeps = deps({
      cells: () => boardCells,
      scopeOf: (s) => (s === 'TC' ? 'OP' : 'TC'),
      isCoordinator: (s) => s === 'TC' || s === 'OP',
      lastActiveMs: () => Date.parse('2026-11-25T00:00:00Z'),
    });
    const r = workNext('TC', coordDeps);
    expect(r.code).toBe(3);

    // Explicit self-writer on a coordinator-owned cell STILL returns code=4 WIP-1
    const selfWritten: BoardCell[] = [
      ...boardCells,
      { id: 'TC-SELF', title: 'coordinator actively writing', status: 'yellow', owner: 'TC', writer: { seat: 'TC', at: '2026-11-25T07:50:00Z' }, priority: 'P1', updatedAt: '2026-11-25T07:50:00Z' },
    ];
    const selfRes = workNext('TC', deps({
      cells: () => selfWritten,
      scopeOf: (s) => (s === 'TC' ? 'OP' : 'TC'),
      isCoordinator: (s) => s === 'TC' || s === 'OP',
      lastActiveMs: () => NOW,
    }));
    expect(selfRes.code).toBe(4);
    expect(selfRes.code === 4 && selfRes.cell.id).toBe('TC-SELF');
  });

  test('board read failure propagates cleanly without swaps, empty board returns code=3, and sequential predecessor transition updates next query', () => {
    ledger();
    let swaps = 0;
    const records: unknown[] = [];
    expect(() => workNext('TC-1', deps({
      cells: () => { throw new Error('board read failed: sqlite busy'); },
      swap: () => { swaps += 1; return { outcome: 'swapped' }; },
      record: (row) => { records.push(row); },
    }))).toThrow('board read failed: sqlite busy');
    expect(swaps).toBe(0);
    expect(records).toEqual([]);

    // Empty board returns code=3 cleanly.
    expect(workNext('TC-1', deps({ cells: () => [] })).code).toBe(3);

    // Predecessor transitioning from yellow to green across two sequential queries reflects each observed board state.
    let predStatus: 'yellow' | 'green' = 'yellow';
    const dynamicDeps = deps({
      lastActiveMs: () => NOW,
      cells: () => [
        { id: 'PRED-1', title: 'pred', status: predStatus, owner: 'TC-2', priority: 'P1', updatedAt: '2026-11-25T07:50:00Z' },
        { id: 'MINE-1', title: 'mine', status: 'yellow', owner: 'TC-1', predecessors: ['PRED-1'], priority: 'P0', updatedAt: '2026-11-25T07:50:00Z' },
      ],
    });
    expect(workNext('TC-1', dynamicDeps).code).toBe(3);
    predStatus = 'green';
    const afterTransition = workNext('TC-1', dynamicDeps);
    expect(afterTransition.code).toBe(4);
    expect(afterTransition.code === 4 && afterTransition.cell.id).toBe('MINE-1');
  });
});

describe('WORK-NEXT-HINTED-COORD-CELL-PULL — a coordinator cell hinted to this hand is its to write', () => {
  const at = '2026-11-25T07:00:00.000Z';
  const coordCell = (id: string, extra: Partial<BoardCell> = {}): BoardCell =>
    ({ id, title: id, status: 'yellow', priority: 'P0', owner: 'OP', updatedAt: at, updatedBy: 'DSP', ...extra } as BoardCell);
  const hand = (cells: BoardCell[], hints: Record<string, { seat: string; until: string; by?: string }>, over: Partial<WorkNextDeps> = {}) => {
    const writes: string[] = [];
    const rows: Record<string, unknown>[] = [];
    const d: WorkNextDeps = {
      now: () => NOW, version: V, cells: () => cells,
      scopeOf: () => 'OP', isCoordinator: (s) => ['OP', 'TC', 'UX'].includes(s), isJudge: () => false,
      lastActiveMs: () => undefined,
      hintOf: (c) => freshPullHint(hints[c.id], NOW),
      swap: (id) => { writes.push(`owner:${id}`); return { outcome: 'swapped' }; },
      setWriter: (id) => { writes.push(`writer:${id}`); return { outcome: 'swapped' }; },
      record: (row) => { rows.push(row); },
      ...over,
    };
    return { d, writes, rows };
  };
  const fresh = '2026-11-25T09:00:00.000Z';
  afterEach(() => { setSeatAliasReader(null); });

  test('C1: the hinted hand takes the coordinator cell as WRITER (owner stays OP) on a hand pull', () => {
    const { d, writes, rows } = hand([coordCell('HINTED')], { HINTED: { seat: 'HAND-1', until: fresh, by: 'DSP' } });
    const r = workNext('HAND-1', d, { handPull: true });
    expect(r.code).toBe(0);
    expect(r.code === 0 && [r.cell.id, r.from]).toEqual(['HINTED', 'OP']);
    expect(writes).toEqual(['writer:HINTED']);
    expect(rows.find((x) => x.outcome === 'claimed')).toMatchObject({ cell: 'HINTED', writer: 'HAND-1', assignmentHint: 'DSP' });
  });

  test('C2: an unhinted coordinator cell and one hinted to another hand stay out of the hand pull (#43484)', () => {
    const { d, writes, rows } = hand([coordCell('PLAIN'), coordCell('OTHERS', { owner: 'TC' })], { OTHERS: { seat: 'HAND-2', until: fresh } });
    const r = workNext('HAND-1', d, { handPull: true });
    expect(r.code).toBe(3);
    expect(writes).toEqual([]);
    expect((rows.at(-1)?.skipped as Record<string, unknown> | undefined)?.['coordinator-owned']).toEqual(expect.arrayContaining(['PLAIN', 'OTHERS']));
    // The other hand's hint is its own: HAND-2 takes OTHERS.
    const two = hand([coordCell('OTHERS', { owner: 'TC' })], { OTHERS: { seat: 'HAND-2', until: fresh } });
    expect(workNext('HAND-2', two.d, { handPull: true })).toMatchObject({ code: 0, from: 'TC' });
  });

  test('E1: an expired hint is no hint — the coordinator cell stays out', () => {
    const { d, writes } = hand([coordCell('STALE')], { STALE: { seat: 'HAND-1', until: '2026-11-25T07:59:59.000Z', by: 'DSP' } });
    expect(workNext('HAND-1', d, { handPull: true }).code).toBe(3);
    expect(writes).toEqual([]);
  });

  test('E2: a hint in another case or under the seat\'s old name is the same hand', () => {
    setSeatAliasReader(() => new Map([['HAND-OLD', 'HAND-1']]));
    const lower = hand([coordCell('LOWER')], { LOWER: { seat: 'hand-1', until: fresh } });
    expect(workNext('HAND-1', lower.d, { handPull: true })).toMatchObject({ code: 0, from: 'OP' });
    const old = hand([coordCell('OLD-NAME')], { 'OLD-NAME': { seat: 'HAND-OLD', until: fresh } });
    expect(workNext('HAND-1', old.d, { handPull: true })).toMatchObject({ code: 0, from: 'OP' });
  });

  test('C1 on the real ledger: the DSP assignment outranks a regular hint and keeps the coordinator as owner', () => {
    ledger();
    addItem(V, { id: 'LEDGER-REGULAR', title: 'Regular hint', priority: 'P0', owner: 'TC' });
    addItem(V, { id: 'LEDGER-HINTED', title: 'DSP assignment', priority: 'P1', owner: 'OP' });
    const { d } = hand([], {
      'LEDGER-REGULAR': { seat: 'HAND-1', until: fresh },
      'LEDGER-HINTED': { seat: 'HAND-1', until: fresh, by: 'DSP' },
    }, {
      cells: () => listChecklist(V).items as readonly BoardCell[],
      swap: (id, input) => swapOwnerIf(V, id, input),
      setWriter: (id, input) => setWriterIf(V, id, input),
    });
    expect(workNext('HAND-1', d, { handPull: true })).toMatchObject({ code: 0, from: 'OP', cell: { id: 'LEDGER-HINTED' } });
    const row = listChecklist(V).items.find((i) => i.id === 'LEDGER-HINTED');
    expect([row?.owner, row?.writer?.seat]).toEqual(['OP', 'HAND-1']);
    expect(listChecklist(V).items.find((i) => i.id === 'LEDGER-REGULAR')?.writer).toBeUndefined();
  });

  test('E1: a hint whose until is exactly now, or unparsable, is expired', () => {
    expect(freshPullHint({ seat: 'HAND-1', until: new Date(NOW).toISOString() }, NOW)).toBeUndefined();
    expect(freshPullHint({ seat: 'HAND-1', until: 'soon' }, NOW)).toBeUndefined();
    expect(freshPullHint({ seat: 'HAND-1', until: fresh }, NOW)).toMatchObject({ seat: 'HAND-1' });
  });

  test('E3 on every pull path: an old-name hint does not cut the coordinator hold short without handPull either', () => {
    setSeatAliasReader(() => new Map([['HAND-OLD', 'HAND-1']]));
    const { d, writes } = hand([coordCell('HELD-ANY', { updatedBy: 'OP', updatedAt: '2026-11-25T07:50:00.000Z' })], { 'HELD-ANY': { seat: 'HAND-OLD', until: fresh } }, {
      policy: () => ({ ...legacyPullPolicy(), coordinatorHoldMin: 30 }),
    });
    expect(workNext('HAND-1', d).code).toBe(3);
    expect(writes).toEqual([]);
  });

  test('E3: inside the coordinator\'s own hold (coordinator_hold_min) the hinted cell still waits', () => {
    const { d, writes, rows } = hand([coordCell('HELD', { updatedBy: 'OP', updatedAt: '2026-11-25T07:50:00.000Z' })], { HELD: { seat: 'HAND-1', until: fresh } }, {
      policy: () => ({ ...legacyPullPolicy(), coordinatorHoldMin: 30 }),
    });
    expect(workNext('HAND-1', d, { handPull: true }).code).toBe(3);
    expect(writes).toEqual([]);
    expect((rows.at(-1)?.skipped as Record<string, unknown> | undefined)?.['coordinator-hold']).toEqual(['HELD']);
  });
});

test('empty names both coordinator reservation and missing contract on a yellow cell', () => {
  const rows: Record<string, unknown>[] = [];
  const cell: BoardCell = { id: 'RESERVED-NO-SPEC', title: 'work', status: 'yellow', owner: 'TC', updatedAt: '2026-11-01T00:00:00Z' };
  const result = workNext('TC-1', deps({ cells: () => [cell], isCoordinator: (s) => s === 'TC' }, rows), { handPull: true });
  expect(result.code).toBe(3);
  expect(result.code === 3 && result.breakdown).toContain('RESERVED-NO-SPEC: coordinator-owned, needs-spec (if released)');
});

test('empty reports exclusion reasons against their own cell and respects external predecessor status', () => {
  const cells: BoardCell[] = [
    { id: 'RESERVED', title: 'reserved', status: 'yellow', owner: 'TC', updatedAt: '2026-11-01T00:00:00Z' },
    { id: 'WAITING', title: 'waiting', status: 'yellow', predecessors: ['EXTERNAL'], updatedAt: '2026-11-01T00:00:00Z' },
  ];
  const result = workNext('TC-1', deps({ cells: () => cells, isCoordinator: (s) => s === 'TC', crossVersionStatus: () => new Map([['EXTERNAL', 'yellow']]) }), { handPull: true });
  expect(result.code).toBe(3);
  if (result.code !== 3) throw new Error('expected empty result');
  expect(result.breakdown).toContain('RESERVED: coordinator-owned, needs-spec (if released)');
  expect(result.breakdown).toContain('WAITING: unmet-predecessors');
});

test('FIXTURE-LEAK-TO-BOARD: atomic WIP guard excludes fixture cells across every walked board without weakening real WIP', () => {
  const earlier = '9.9.8';
  ledger();
  addItem(earlier, { id: 'P-1', title: 'fixture by id', owner: 'TC-1', doneCriterion: 'bun test x.test.ts passes' });
  addItem(earlier, { id: 'OTHER', title: 'fixture by suffix', owner: 'TC-1', doneCriterion: 'x.test.ts' });
  addItem(V, { id: 'REAL', title: 'real next-board cell', priority: 'P1', doneCriterion: 'bun test src/real.test.ts passes' });

  const claimed = workNext('TC-1', deps({ walkedVersions: [earlier, V] }));
  expect(claimed).toMatchObject({ code: 0, cell: { id: 'REAL' } });
  expect(listChecklist(V).items.find((i) => i.id === 'REAL')?.owner).toBe('TC-1');
  expect(listChecklist(earlier).items.map((i) => [i.id, i.owner]).sort()).toEqual([['OTHER', 'TC-1'], ['P-1', 'TC-1']]);

  addItem(earlier, { id: 'REAL-OLD', title: 'real earlier cell', owner: 'TC-2', doneCriterion: 'bun test src/real-old.test.ts passes' });
  addItem(V, { id: 'REAL-2', title: 'another real cell', priority: 'P1', doneCriterion: 'bun test src/real2.test.ts passes' });
  const blocked = workNext('TC-2', deps({ walkedVersions: [earlier, V] }));
  expect(blocked).toMatchObject({ code: 4, line: 'WIP 1 — concurrent claim already holds REAL-OLD' });
  expect(listChecklist(V).items.find((i) => i.id === 'REAL-2')?.owner).toBeUndefined();
});
