// WORK-NEXT-LEASE-PRECHECK — a cell whose nexus lease binds another seat is skipped BEFORE the checklist claim (the next
// ready cell is offered); an orphan lease (holder named nowhere on the cell, checklist changed after it began) is taken over.
// Expectations are literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, listChecklist, swapOwnerIf } from '../../release-loop/checklist.js';
import { workNext, type BoardCell, type WorkNextDeps } from './work-next.js';

const V = '9.9.9';
const NOW = Date.parse('2026-12-03T10:40:00.000Z');
const dirs: string[] = [];
afterEach(() => { resetElanousConfigDir(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function ledger(): void { const d = mkdtempSync(join(tmpdir(), 'work-next-lease-')); dirs.push(d); setElanousConfigDir(d); }

type Lease = { seat: string; startedAt: string };
function deps(leases: Record<string, Lease>, rows: Record<string, unknown>[], noted: Array<[string, string, string | undefined]>): WorkNextDeps {
  return {
    now: () => NOW, version: V,
    cells: () => listChecklist(V).items as readonly BoardCell[],
    scopeOf: () => 'OP',
    lastActiveMs: () => undefined,
    swap: (id, input) => swapOwnerIf(V, id, input),
    record: (row) => { rows.push(row); },
    leaseOf: (cell) => leases[cell.id],
    noteLease: (cell, seat, opts) => {
      noted.push([cell.id, seat, opts?.takeOverFrom]);
      const l = leases[cell.id];
      if (l && l.seat !== seat && opts?.takeOverFrom !== l.seat) return { ok: false, holder: l.seat };
      return { ok: true };
    },
  };
}

describe('WORK-NEXT-LEASE-PRECHECK', () => {
  test('a binding lease (started after the checklist change) is skipped without touching the checklist — the next cell is claimed', () => {
    ledger();
    addItem(V, { id: 'A-TOP', title: 'A-TOP', priority: 'P0', doneCriterion: 'x' });
    addItem(V, { id: 'B-NEXT', title: 'B-NEXT', priority: 'P1', doneCriterion: 'x' });
    const rows: Record<string, unknown>[] = []; const noted: Array<[string, string, string | undefined]> = [];
    const r = workNext('HAND-1', deps({ 'A-TOP': { seat: 'HAND-9', startedAt: '2099-01-01T00:00:00.000Z' } }, rows, noted));
    expect(r.code).toBe(0);
    expect((r as { cell: BoardCell }).cell.id).toBe('B-NEXT');
    const a = listChecklist(V).items.find((c) => c.id === 'A-TOP')!;
    expect(a.owner ?? null).toBe(null);
    expect(rows.some((x) => x.outcome === 'lost')).toBe(false);
    expect(noted).toEqual([['B-NEXT', 'HAND-1', undefined]]);
  });

  test('an orphan lease (started before the last checklist change, holder not on the cell) is taken over', () => {
    ledger();
    addItem(V, { id: 'A-TOP', title: 'A-TOP', priority: 'P0', doneCriterion: 'x' });
    const rows: Record<string, unknown>[] = []; const noted: Array<[string, string, string | undefined]> = [];
    const r = workNext('HAND-1', deps({ 'A-TOP': { seat: 'HAND-4', startedAt: '2000-01-01T00:00:00.000Z' } }, rows, noted));
    expect(r.code).toBe(0);
    expect((r as { cell: BoardCell }).cell.id).toBe('A-TOP');
    expect(noted).toEqual([['A-TOP', 'HAND-1', 'HAND-4']]);
  });

  test('only binding leases on every cell → exit 3 (일감 0), no checklist write', () => {
    ledger();
    addItem(V, { id: 'A-TOP', title: 'A-TOP', priority: 'P0', doneCriterion: 'x' });
    const rows: Record<string, unknown>[] = []; const noted: Array<[string, string, string | undefined]> = [];
    const r = workNext('HAND-1', deps({ 'A-TOP': { seat: 'HAND-9', startedAt: '2099-01-01T00:00:00.000Z' } }, rows, noted));
    expect(r.code).toBe(3);
    expect(listChecklist(V).items.find((c) => c.id === 'A-TOP')!.owner ?? null).toBe(null);
    expect(noted).toEqual([]);
  });
});
