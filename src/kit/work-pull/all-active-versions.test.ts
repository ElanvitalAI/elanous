// WORK-NEXT-ALL-ACTIVE-VERSIONS (0.4.3 P0 · OP quick-surgery 12-01 «같은 꼴 반복 원인» ③ · policy a/b) — a test universe:
// a real checklist ledger in a temp config dir, the shipped graphs/policies/work-pull.yaml, a fixed seat alias map.
//   ① the default pull falls through to the later board and names it · one-cell doors find the cell's board
//   ② a coordinator-held code cell is lent to a pool hand once the coordinator's own hold ran out · a design/policy
//     (decision) cell stays · a cell inside the hold window stays
//   ③ an alias owner (TC-H-CX-5 ≡ HAND-11) blocks and releases as the same seat (no exit 5 · no «not-held»)
// Expected values are literals (no product constants).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { setSeatAliasReader } from '../../msg/msg-store.js';
import { addItem, listChecklist, setWriterIf, swapOwnerIf } from '../../release-loop/checklist.js';
import { writeSchedule } from '../../release-loop/feature-store.js';
import { workBlock, type CellBlockRow } from '../../steward/space/cell-block.js';
import type { BoardCell, WorkNextDeps } from '../../steward/space/work-next.js';
import { loadHandReleasePolicy, releaseHand, type HandReleaseDeps } from '../hand-release/index.js';
import { boardOfCell, cellLookupBoards, workNextAcrossBoards, type WorkNextBoards } from './board-walk.js';
import { liveCellBoard } from './board-walk-live.js';
import { inCoordinatorHold, loadPullPolicy, parsePullPolicy, type PullPolicy } from './index.js';

const CUR = '9.9.9';
const NEXT = '9.9.10';
const dirs: string[] = [];
const envTrack = process.env.ELANOUS_TRACK;
afterEach(() => {
  resetElanousConfigDir(); setSeatAliasReader(null);
  if (envTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = envTrack;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function universe(): string {
  const d = mkdtempSync(join(tmpdir(), 'work-next-all-active-'));
  dirs.push(d); setElanousConfigDir(d);
  // TC-H-CX-5 is the 12-01 board's alias; the ledger only accepts declared seats, so the ledger cells use CXHAND-5 (legacy shape).
  setSeatAliasReader(() => new Map([['CXHAND-5', 'HAND-11']]));
  return d;
}
/** A cell whose last change is by `by` (the checklist stamps ELANOUS_TRACK as updatedBy). */
function add(version: string, cell: Parameters<typeof addItem>[1], by: string): void {
  process.env.ELANOUS_TRACK = by;
  try {
    addItem(version, cell.dispatchKind === 'code' ? {
      ...cell,
      contract: {
        contract: 'goal-contract@1',
        core: [{ id: 'C1', claim: 'The work cell is handled by its owner', security4: 'none', proof: { kind: 'synthetic', ref: 'bun test src/kit/work-pull/all-active-versions.test.ts', status: 'exists' } }],
        sim: { device: 'supervisors', status: 'exists' },
        edges: [{ id: 'E1', case: 'Owner uses an alias', expect: 'pinned', proof: { kind: 'synthetic', ref: 'bun test src/kit/work-pull/all-active-versions.test.ts', status: 'exists' } }],
        universe: [{ id: 'U1', universe: 'test', event: 'A work cell is handled', proof: { kind: 'synthetic', ref: 'bun test src/kit/work-pull/all-active-versions.test.ts', status: 'exists' } }],
      },
    } : cell);
  } finally { delete process.env.ELANOUS_TRACK; }
}
const COORD = new Set(['TC', 'OP']);
/** The shipped policy with a 10-min coordinator hold. */
const HOLD10 = (): PullPolicy => ({ ...loadPullPolicy(), coordinatorHoldMin: 10 });
function boards(versions: readonly string[], nowMs: number, rows: Record<string, unknown>[] = [], policy: PullPolicy = HOLD10()): WorkNextBoards {
  return {
    versions,
    depsFor: (v): WorkNextDeps => ({
      now: () => nowMs, version: v, versionReason: 'board',
      cells: () => listChecklist(v).items as readonly BoardCell[],
      scopeOf: () => 'OP',
      lastActiveMs: () => nowMs,
      isCoordinator: (s) => COORD.has(s),
      policy: () => policy,
      swap: (id, input) => swapOwnerIf(v, id, input),
      setWriter: (id, input) => setWriterIf(v, id, input),
      record: (row) => { rows.push(row); },
    }),
  };
}
const cellOn = (v: string, id: string) => listChecklist(v).items.find((i) => i.id === id) as (BoardCell & { writer?: { seat: string } }) | undefined;
const ONE_MINUTE_MS = 60_000;

describe('policy coordinator_hold_min', () => {
  test('the shipped file says 0 · absent = 0 · 10 parses · negative = error', () => {
    const base = 'coordinator_depths: [1, 2]\norder:\n  priorities: [P0]\nwriter:\n  lease_min: 45\n  progress: [claim]\nblock:\n  resolve_on: [reply-to]\n';
    expect(loadPullPolicy().coordinatorHoldMin).toBe(0);
    expect(parsePullPolicy(base).coordinatorHoldMin).toBe(0);
    expect(parsePullPolicy(`${base}coordinator_hold_min: 10\n`).coordinatorHoldMin).toBe(10);
    expect(() => parsePullPolicy(`${base}coordinator_hold_min: -1\n`)).toThrow('coordinator_hold_min must be a number ≥ 0');
  });
  test('held only when the coordinator itself changed the cell last, less than the hold ago', () => {
    const at = '2026-12-01T12:00:00.000Z'; const t = Date.parse(at); const p = { coordinatorHoldMin: 10 };
    expect(inCoordinatorHold({ updatedAt: at, updatedBy: 'TC' }, 'TC', t + 9 * ONE_MINUTE_MS, p)).toBe(true);
    expect(inCoordinatorHold({ updatedAt: at, updatedBy: 'TC' }, 'TC', t + 10 * ONE_MINUTE_MS, p)).toBe(false);
    expect(inCoordinatorHold({ updatedAt: at, updatedBy: 'HAND-11' }, 'TC', t + 1 * ONE_MINUTE_MS, p)).toBe(false);
    expect(inCoordinatorHold({ updatedAt: at, updatedBy: 'TC' }, 'TC', t + 1 * ONE_MINUTE_MS, { coordinatorHoldMin: 0 })).toBe(false);
    expect(inCoordinatorHold({ updatedAt: at, updatedBy: 'TC/claude' }, 'TC', t + 1 * ONE_MINUTE_MS, p)).toBe(true);
  });
});

describe('default work next across active boards', () => {
  test('an expired coordinator hold lends the cell to a hand while retaining its owner', () => {
    universe();
    add(CUR, { id: 'TC-CODE', title: 'tc code cell', priority: 'P0', owner: 'TC', dispatchKind: 'code', doneCriterion: 'tests pass' }, 'TC');
    add(NEXT, { id: 'POOL-CODE', title: 'pool code cell', priority: 'P1', doneCriterion: 'tests pass' }, 'TC');
    const rows: Record<string, unknown>[] = [];
    const r = workNextAcrossBoards('HAND-11', boards([CUR, NEXT], Date.now() + 30 * ONE_MINUTE_MS, rows));
    expect([r.code, r.code === 0 && r.cell.id, r.version, r.versionReason, r.tried]).toEqual([0, 'TC-CODE', CUR, 'board', [CUR]]);
    expect(cellOn(CUR, 'TC-CODE')).toMatchObject({ owner: 'TC', writer: { seat: 'HAND-11' } });
    expect(cellOn(NEXT, 'POOL-CODE')?.owner).toBeUndefined();
  });

  test('a TC-held design/policy (decision) cell is NOT claimed — exit 3 over both boards', () => {
    universe();
    add(NEXT, { id: 'TC-POLICY', title: 'tc policy cell', priority: 'P0', owner: 'TC', dispatchKind: 'decision', doneCriterion: 'decided' }, 'TC');
    const r = workNextAcrossBoards('HAND-11', boards([CUR, NEXT], Date.now() + 30 * ONE_MINUTE_MS));
    expect([r.code, r.tried]).toEqual([3, [CUR, NEXT]]);
    expect([cellOn(NEXT, 'TC-POLICY')?.owner, cellOn(NEXT, 'TC-POLICY')?.writer]).toEqual(['TC', undefined]);
  });

  test('with a 10-min hold: inside the window (TC changed it 1 min ago) → not claimed · the row names coordinator-hold', () => {
    universe();
    add(NEXT, { id: 'TC-FRESH', title: 'tc fresh cell', priority: 'P0', owner: 'TC', dispatchKind: 'code', doneCriterion: 'tests pass' }, 'TC');
    const rows: Record<string, unknown>[] = [];
    const r = workNextAcrossBoards('HAND-11', boards([CUR, NEXT], Date.now() + 1 * ONE_MINUTE_MS, rows));
    expect(r.code).toBe(3);
    expect(cellOn(NEXT, 'TC-FRESH')?.writer).toBeUndefined();
    const last = rows.filter((x) => x.version === NEXT && x.outcome === 'empty').at(-1) as { skipped?: Record<string, unknown> } | undefined;
    expect(last?.skipped?.['coordinator-hold']).toEqual(['TC-FRESH']);
    // The shipped zero-minute hold lends it while retaining coordinator accountability.
    const shipped = workNextAcrossBoards('HAND-11', boards([CUR, NEXT], Date.now() + 1 * ONE_MINUTE_MS, [], loadPullPolicy()));
    expect([shipped.code, shipped.tried]).toEqual([0, [CUR, NEXT]]);
    expect(cellOn(NEXT, 'TC-FRESH')).toMatchObject({ owner: 'TC', writer: { seat: 'HAND-11' } });
  });

  test('a cell last changed by a hand is lent while the coordinator remains accountable', () => {
    universe();
    add(NEXT, { id: 'TC-RETURNED', title: 'returned by a hand', priority: 'P0', owner: 'TC', dispatchKind: 'code', doneCriterion: 'tests pass' }, 'HAND-02');
    const r = workNextAcrossBoards('HAND-11', boards([CUR, NEXT], Date.now() + 1 * ONE_MINUTE_MS));
    expect(r).toMatchObject({ code: 0, version: NEXT, cell: { id: 'TC-RETURNED' } });
    expect(cellOn(NEXT, 'TC-RETURNED')).toMatchObject({ owner: 'TC', writer: { seat: 'HAND-11' } });
  });
});

describe('① one-cell doors find the cell\'s board', () => {
  test('lookup order: working → later scheduled (ascending) → earlier scheduled (newest first)', () => {
    const cmp = (a: string, b: string): number => { const x = a.split('.').map(Number); const y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!; return 0; };
    expect(cellLookupBoards('0.4.2', ['0.4.10', '0.4.3', '0.4.1', '0.4.2', '0.3.40'], cmp, (v) => /^\d+\.\d+\.\d+$/.test(v))).toEqual(['0.4.2', '0.4.3', '0.4.10', '0.4.1', '0.3.40']);
    expect(boardOfCell('B', ['v1', 'v2', 'v3'], (v) => (v === 'v1' ? [{ id: 'A' }] : v === 'v2' ? [{ id: 'B' }] : [{ id: 'B' }]))).toBe('v2');
    expect(boardOfCell('Z', ['v1'], () => [{ id: 'A' }])).toBeUndefined();
  });

  test('liveCellBoard: a cell only on the next scheduled board resolves there · --version wins · unknown = the working board', () => {
    universe();
    const root = effectiveInstanceRoot();
    writeSchedule(CUR, { cutAt: '2099-01-01T00:00:00.000Z' }, 'TEST', root);
    writeSchedule(NEXT, { cutAt: '2099-01-02T00:00:00.000Z' }, 'TEST', root);
    add(CUR, { id: 'ON-CUR', title: 'on the working board', owner: 'HAND-02' }, 'HAND-02');
    add(NEXT, { id: 'ON-NEXT', title: 'on the next board', owner: 'TC' }, 'TC');
    expect(liveCellBoard('ON-NEXT', { working: CUR })).toEqual({ version: NEXT, found: true, reason: 'lookup' });
    expect(liveCellBoard('ON-CUR', { working: CUR })).toEqual({ version: CUR, found: true, reason: 'board' });
    expect(liveCellBoard('ON-NEXT', { version: '1.2.3' })).toEqual({ version: '1.2.3', found: true, reason: 'explicit' });
    expect(liveCellBoard('NOWHERE', { working: CUR })).toEqual({ version: CUR, found: false, reason: 'not-found' });
  });
});

describe('③ owner alias — CXHAND-5 ≡ HAND-11', () => {
  test('work block by HAND-11 on a cell owned under its alias parks it (exit 0, not 5)', () => {
    universe();
    add(NEXT, { id: 'ALIAS-CELL', title: 'alias owned', owner: 'CXHAND-5', dispatchKind: 'code' }, 'TC');
    const rows: CellBlockRow[] = [];
    const r = workBlock('HAND-11', 'ALIAS-CELL', { on: 'JUD', reason: 'verdict needed' }, {
      now: () => Date.now(), version: NEXT,
      cells: () => listChecklist(NEXT).items as readonly BoardCell[],
      scopeOf: () => 'TC',
      blocks: () => rows,
      swap: (id, input) => swapOwnerIf(NEXT, id, input),
      setWriter: (id, input) => setWriterIf(NEXT, id, input),
      mail: () => 7,
      record: (row) => { rows.push(row); },
    });
    expect(r.code).toBe(0);
    expect(cellOn(NEXT, 'ALIAS-CELL')?.owner).toBe('TC');
    expect(rows.map((x) => [x.op, x.cell, x.by, x.on])).toEqual([['block', 'ALIAS-CELL', 'HAND-11', 'JUD']]);
  });

  // Keep the recorded recovery name; the current release policy returns coordinator-owned work to the pool (#55922).
  test('work release by HAND-11 of a 9.9.10 cell owned under its alias returns it to its coordinator (not «not-held»)', () => {
    const dir = universe();
    add(NEXT, { id: 'REL-CELL', title: 'release me', owner: 'CXHAND-5', dispatchKind: 'code' }, 'TC');
    const v = NEXT;
    const deps: HandReleaseDeps = {
      now: () => new Date('2026-12-01T13:00:00Z'),
      claim: (c) => { const i = cellOn(v, c); return i ? { cell: c, status: i.status, owner: i.owner ?? null, writer: i.writer?.seat ?? null } : null; },
      clearWriter: (c, actor) => setWriterIf(v, c.cell, { expectedOwner: c.owner, expectedWriter: c.writer, to: null, actor, reason: 'test release' }).outcome,
      returnOwner: (c, to, actor) => swapOwnerIf(v, c.cell, { expectedOwner: c.owner, to, actor, reason: 'test release' }).outcome,
      heldCells: () => [],
      coordinatorOf: () => 'TC',
      canonSeat: (s) => (s.trim().toUpperCase() === 'CXHAND-5' ? 'HAND-11' : s.trim().toUpperCase()),
      seatDir: () => join(dir, 'seats', 'HAND-11'),
      worktrees: () => [], archive: () => '', removeWorktree: () => undefined, processesUnder: () => [], stop: () => false,
      unreadMail: () => [], forwardMail: () => 0, runtimeOf: () => undefined, requestReset: () => false, listDir: () => [], record: () => undefined,
    };
    const report = releaseHand({ seat: 'HAND-11', cell: 'REL-CELL', event: 'released' }, loadHandReleasePolicy(), deps);
    expect(report.claim).toEqual({ writer: 'not-held', owner: 'swapped' });
    expect(cellOn(v, 'REL-CELL')).toBeDefined();
    expect(cellOn(v, 'REL-CELL')?.owner).toBeUndefined();
  });
});
