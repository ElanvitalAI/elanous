// WORK-NEXT-CURRENT-BOARD-FIRST — `eln work next` walks the current board first and the next scheduled boards only when
// every earlier one has 0 claimable · the federation KPI's idle-with-work asks the same walk. Real checklist ledger in a
// temp config dir. Expected values are literals (no product constants).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, listChecklist, swapOwnerIf } from '../../release-loop/checklist.js';
import { idleWithWorkHands } from '../../fed-state/kpi.js';
import type { Fact } from '../../fed-state/ledger.js';
import { loadPullPolicy, parsePullPolicy, pullBoards } from '../../kit/work-pull/index.js';
import type { BoardCell, WorkNextDeps } from './work-next.js';
import { workNextAcrossBoards, type WorkNextBoards } from '../../kit/work-pull/board-walk.js';

const NOW = Date.parse('2026-11-29T01:00:00.000Z');
const dirs: string[] = [];
afterEach(() => { resetElanousConfigDir(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function ledger(): void { const d = mkdtempSync(join(tmpdir(), 'work-next-boards-')); dirs.push(d); setElanousConfigDir(d); }

const SCOPE: Record<string, string> = { 'TC-1': 'TC', 'TC-2': 'TC' };
function boards(versions: readonly string[], rows: Record<string, unknown>[] = []): WorkNextBoards {
  return {
    versions,
    depsFor: (v): WorkNextDeps => ({
      now: () => NOW, version: v, versionReason: 'board',
      cells: () => listChecklist(v).items as readonly BoardCell[],
      scopeOf: (s) => SCOPE[s] ?? 'OP',
      lastActiveMs: () => NOW,
      swap: (id, input) => swapOwnerIf(v, id, input),
      record: (row) => { rows.push(row); },
    }),
  };
}
const ownerOn = (v: string, id: string): string | undefined => listChecklist(v).items.find((i) => i.id === id)?.owner;

describe('pullBoards — the boards one pull walks (schedule rows = the ledger)', () => {
  test('working board first, then the next N scheduled boards in numeric version order', () => {
    expect(pullBoards('0.3.40', ['0.4.10', '0.4.2', '0.3.39', '0.4.1', '0.4.11', '0.3.40'], 3)).toEqual(['0.3.40', '0.4.1', '0.4.2', '0.4.10']);
  });
  test('an unscheduled archive board (archive-0412) is never walked', () => {
    expect(pullBoards('0.4.11', ['0.4.10', '0.4.11', '0.4.12', '0.4.13', 'archive-0412'], 2)).toEqual(['0.4.11', '0.4.12', '0.4.13']);
  });
  test('next_boards 0 = the working board only', () => {
    expect(pullBoards('0.3.40', ['0.4.1', '0.4.2'], 0)).toEqual(['0.3.40']);
  });
  test('policy: fallthrough.next_boards (absent = 0 · bad = error) · the shipped file says 5', () => {
    const base = 'coordinator_depths: [1, 2]\norder:\n  priorities: [P0]\nwriter:\n  lease_min: 45\n  progress: [claim]\nblock:\n  resolve_on: [reply-to]\n';
    expect(parsePullPolicy(base).fallthroughBoards).toBe(0);
    expect(parsePullPolicy(`${base}fallthrough:\n  next_boards: 2\n`).fallthroughBoards).toBe(2);
    expect(() => parsePullPolicy(`${base}fallthrough:\n  next_boards: -1\n`)).toThrow('fallthrough.next_boards must be an integer ≥ 0');
    expect(loadPullPolicy().fallthroughBoards).toBe(5);
  });
});

describe('workNextAcrossBoards — current board first', () => {
  test('current board claimable 0 → the next board\'s cell, named with its board and «fallthrough: 9.9.9 claimable 0»', () => {
    ledger();
    addItem('9.9.9', { id: 'CUR-HELD', title: 'held by a live hand', priority: 'P0', owner: 'TC-2' });
    addItem('9.9.10', { id: 'NEXT-1', title: 'next board cell', priority: 'P1' });
    const rows: Record<string, unknown>[] = [];
    const r = workNextAcrossBoards('TC-1', boards(['9.9.9', '9.9.10'], rows));
    expect(r.code).toBe(0);
    expect(r.code === 0 && r.cell.id).toBe('NEXT-1');
    expect(r.version).toBe('9.9.10');
    expect(r.versionReason).toBe('fallthrough: 9.9.9 claimable 0');
    expect(r.tried).toEqual(['9.9.9', '9.9.10']);
    expect(ownerOn('9.9.10', 'NEXT-1')).toBe('TC-1');
    expect(ownerOn('9.9.9', 'CUR-HELD')).toBe('TC-2');
    expect(rows.map((x) => [x.version, x.outcome, x.versionReason])).toEqual([['9.9.9', 'empty', 'board'], ['9.9.10', 'claimed', 'fallthrough: 9.9.9 claimable 0']]);
  });

  test('current board has a claimable cell → that cell; the next board is not touched', () => {
    ledger();
    addItem('9.9.9', { id: 'CUR-1', title: 'current board cell', priority: 'P2' });
    addItem('9.9.10', { id: 'NEXT-P0', title: 'next board P0', priority: 'P0' });
    const r = workNextAcrossBoards('TC-1', boards(['9.9.9', '9.9.10']));
    expect([r.code, r.code === 0 && r.cell.id, r.version, r.versionReason]).toEqual([0, 'CUR-1', '9.9.9', 'board']);
    expect(ownerOn('9.9.10', 'NEXT-P0')).toBeUndefined();
  });

  test('the archive board is skipped: walk = pullBoards over the schedule, which has no archive row', () => {
    ledger();
    addItem('9.9.11', { id: 'ARCHIVE-1', title: 'archive board cell', priority: 'P0' });
    addItem('9.9.12', { id: 'SCHED-1', title: 'scheduled board cell', priority: 'P2' });
    const versions = pullBoards('9.9.9', ['9.9.10', '9.9.12'], 5);
    expect(versions).toEqual(['9.9.9', '9.9.10', '9.9.12']);
    const r = workNextAcrossBoards('TC-1', boards(versions));
    expect([r.code, r.code === 0 && r.cell.id, r.version, r.versionReason]).toEqual([0, 'SCHED-1', '9.9.12', 'fallthrough: 9.9.9 · 9.9.10 claimable 0']);
    expect(ownerOn('9.9.11', 'ARCHIVE-1')).toBeUndefined();
  });

  test('every walked board empty → exit 3 «일감 0» naming every board', () => {
    ledger();
    addItem('9.9.9', { id: 'CUR-HELD', title: 'held by a live hand', priority: 'P0', owner: 'TC-2' });
    const r = workNextAcrossBoards('TC-1', boards(['9.9.9', '9.9.10']));
    expect(r.code).toBe(3);
    expect(r.line).toBe('일감 0 — no READY cell in TC or the pool (9.9.9 → 9.9.10)');
    expect(r.tried).toEqual(['9.9.9', '9.9.10']);
    expect(r.code === 3 && r.breakdown?.endsWith(' · next boards 9.9.10 claimable 0')).toBe(true);
  });

  test('simulation: every scheduled board has zero claimable cells and records each empty outcome', () => {
    ledger();
    addItem('9.9.9', { id: 'ACTIVE-HAND', title: 'held by a live hand', owner: 'TC-2', priority: 'P0' });
    addItem('9.9.10', { id: 'DECISION', title: 'requires a decision', dispatchKind: 'decision', priority: 'P0' });
    addItem('9.9.11', { id: 'PREREQ', title: 'uncompleted prerequisite', owner: 'TC-2' });
    addItem('9.9.11', { id: 'BLOCKED', title: 'blocked by prerequisite', predecessors: ['PREREQ'], priority: 'P0' });
    const versions = pullBoards('9.9.9', ['9.9.11', '9.9.10'], 5);
    const rows: Record<string, unknown>[] = [];
    const result = workNextAcrossBoards('TC-1', boards(versions, rows));
    expect(result).toMatchObject({ code: 3, version: '9.9.9', tried: ['9.9.9', '9.9.10', '9.9.11'],
      line: '일감 0 — no READY cell in TC or the pool (9.9.9 → 9.9.10 → 9.9.11)' });
    expect(rows.map((r) => [r.version, r.outcome, r.versionReason])).toEqual([
      ['9.9.9', 'empty', 'board'],
      ['9.9.10', 'empty', 'fallthrough: 9.9.9 claimable 0'],
      ['9.9.11', 'empty', 'fallthrough: 9.9.9 · 9.9.10 claimable 0'],
    ]);
    expect([ownerOn('9.9.9', 'ACTIVE-HAND'), ownerOn('9.9.10', 'DECISION'),
      ownerOn('9.9.11', 'PREREQ'), ownerOn('9.9.11', 'BLOCKED')]).toEqual(['TC-2', undefined, 'TC-2', undefined]);
    const peekRows: Record<string, unknown>[] = [];
    const peek = workNextAcrossBoards('TC-1', boards(versions, peekRows), { peek: true });
    expect([peek.code, peek.tried, peek.line]).toEqual([result.code, result.tried, result.line]);
    expect(peekRows).toEqual([]);
    console.log('all-empty simulation:', JSON.stringify({ result, rows, peek: { code: peek.code, tried: peek.tried }, peekRows }));
  });

  test('one board = the single-board answer (line unchanged)', () => {
    ledger();
    const r = workNextAcrossBoards('TC-1', boards(['9.9.9']));
    expect([r.code, r.line, r.version]).toEqual([3, '일감 0 — no READY cell in TC or the pool (9.9.9)', '9.9.9']);
  });

  test('WIP 1 across the walk: an own active cell on a later board is continued before a new current-board claim', () => {
    ledger();
    addItem('9.9.9', { id: 'CUR-1', title: 'current board cell', priority: 'P0' });
    addItem('9.9.10', { id: 'MINE-NEXT', title: 'my active cell on the next board', priority: 'P1', owner: 'TC-1' });
    const r = workNextAcrossBoards('TC-1', boards(['9.9.9', '9.9.10']));
    expect([r.code, 'cell' in r && r.cell.id, r.version]).toEqual([4, 'MINE-NEXT', '9.9.10']);
    expect(ownerOn('9.9.9', 'CUR-1')).toBeUndefined();
  });

  test('peek = the same walk with no write (no owner change · no ledger row)', () => {
    ledger();
    addItem('9.9.10', { id: 'NEXT-1', title: 'next board cell', priority: 'P1' });
    const rows: Record<string, unknown>[] = [];
    const r = workNextAcrossBoards('TC-1', boards(['9.9.9', '9.9.10'], rows), { peek: true });
    expect([r.code, r.code === 0 && r.cell.id, r.version]).toEqual([0, 'NEXT-1', '9.9.10']);
    expect(ownerOn('9.9.10', 'NEXT-1')).toBeUndefined();
    expect(rows).toEqual([]);
  });
});

describe('idle-with-work = the same judgment as work next', () => {
  const idle = (seat: string): Fact => ({ ts: '2026-11-29T00:50:00.000Z', type: 'hand', seat, state: 'idle' } as Fact);
  const hasWork = (versions: readonly string[]) => (seat: string) => workNextAcrossBoards(seat, boards(versions), { peek: true }).code !== 3;

  test('an idle hand whose walk says «일감 0» is not idle-with-work; one with a next-board cell is', () => {
    ledger();
    addItem('9.9.9', { id: 'CUR-HELD', title: 'held by a live hand', priority: 'P0', owner: 'TC-2' });
    expect(idleWithWorkHands([idle('TC-1')], NOW, hasWork(['9.9.9']))).toEqual([]);
    addItem('9.9.10', { id: 'NEXT-1', title: 'next board cell', priority: 'P1' });
    expect(idleWithWorkHands([idle('TC-1')], NOW, hasWork(['9.9.9', '9.9.10']))).toEqual([{ seat: 'TC-1', sinceMs: Date.parse('2026-11-29T00:50:00.000Z') }]);
    // the KPI asked without claiming
    expect(ownerOn('9.9.10', 'NEXT-1')).toBeUndefined();
  });

  test('no judgment given = the facts alone (pure callers keep their answer)', () => {
    expect(idleWithWorkHands([idle('TC-1')], NOW).map((h) => h.seat)).toEqual(['TC-1']);
  });
});
