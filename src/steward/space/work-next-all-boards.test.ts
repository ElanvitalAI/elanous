// WORK-NEXT-ALL-ACTIVE-VERSIONS (0.4.3 P0 · 대표 12-01 «손 스턱 · 원격 손 일감 0») — the default pull walks every active board
// (working board first, then the scheduled boards in release order), `work block` without --version finds the cell on the
// board that carries it, and a cell held under a seat's old name blocks for that seat. Synthetic ledger in a temp config dir.
// Expected values are literals (no product constants).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, listChecklist, swapOwnerIf } from '../../release-loop/checklist.js';
import { setSeatAliasReader } from '../../msg/msg-store.js';
import { pullBoards } from '../../kit/work-pull/index.js';
import { workNextAcrossBoards, type WorkNextBoards } from '../../kit/work-pull/board-walk.js';
import { boardCarrying } from '../../kit/work-pull/board-walk-live.js';
import type { BoardCell, WorkNextDeps } from './work-next.js';
import { workBlock, type WorkBlockDeps } from './cell-block.js';

const NOW = Date.parse('2026-12-01T13:00:00.000Z');
const dirs: string[] = [];
afterEach(() => { setSeatAliasReader(null); resetElanousConfigDir(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function ledger(): void { const d = mkdtempSync(join(tmpdir(), 'wn-all-boards-')); dirs.push(d); setElanousConfigDir(d); }

function boards(versions: readonly string[]): WorkNextBoards {
  return {
    versions,
    depsFor: (v): WorkNextDeps => ({
      now: () => NOW, version: v, versionReason: 'board',
      cells: () => listChecklist(v).items as readonly BoardCell[],
      scopeOf: () => 'OP',
      lastActiveMs: () => NOW,
      swap: (id, input) => swapOwnerIf(v, id, input),
      record: () => {},
    }),
  };
}

describe('work next — default = every active board, nearest release first', () => {
  test('0.4.2 has nothing claimable · 0.4.3 has three yellow cells → the walk claims a 0.4.3 cell', () => {
    ledger();
    addItem('0.4.2', { id: 'OLD-HELD', title: 'held by a live hand', priority: 'P1', owner: 'HAND-90' });
    addItem('0.4.3', { id: 'NEW-A', title: 'first 0.4.3 cell', priority: 'P0' });
    addItem('0.4.3', { id: 'NEW-B', title: 'second 0.4.3 cell', priority: 'P1' });
    addItem('0.4.3', { id: 'NEW-C', title: 'third 0.4.3 cell', priority: 'P2' });
    const versions = pullBoards('0.4.2', ['0.4.4', '0.4.3', '0.4.2'], 5);
    expect(versions).toEqual(['0.4.2', '0.4.3', '0.4.4']);
    const r = workNextAcrossBoards('HAND-91', boards(versions));
    expect([r.code, r.code === 0 && r.cell.id, r.version]).toEqual([0, 'NEW-A', '0.4.3']);
    expect(listChecklist('0.4.3').items.find((i) => i.id === 'NEW-A')?.owner).toBe('HAND-91');
  });

  test('the hand\'s own active cell on 0.4.3 is continued (exit 4) even when 0.4.2 is the working board', () => {
    ledger();
    addItem('0.4.2', { id: 'OLD-FREE', title: 'a free 0.4.2 cell', priority: 'P2' });
    addItem('0.4.3', { id: 'MINE-43', title: 'my 0.4.3 cell', priority: 'P1', owner: 'HAND-92' });
    const r = workNextAcrossBoards('HAND-92', boards(['0.4.2', '0.4.3']));
    expect([r.code, 'cell' in r ? r.cell.id : null, r.version]).toEqual([4, 'MINE-43', '0.4.3']);
  });
});

describe('work block — the board that carries the cell', () => {
  test('boardCarrying: the first walked board with the cell · none → the working board', () => {
    const cells: Record<string, { id: string }[]> = { '0.4.2': [{ id: 'X-1' }], '0.4.3': [{ id: 'Y-1' }], '0.4.4': [{ id: 'Y-1' }] };
    const of = (v: string) => cells[v] ?? [];
    expect(boardCarrying('Y-1', ['0.4.2', '0.4.3', '0.4.4'], of)).toBe('0.4.3');
    expect(boardCarrying('X-1', ['0.4.2', '0.4.3'], of)).toBe('0.4.2');
    expect(boardCarrying('NOPE', ['0.4.2', '0.4.3'], of)).toBe('0.4.2');
    expect(boardCarrying('Y-1', ['0.4.2', '0.4.3'], (v) => { if (v === '0.4.2') throw new Error('unreadable'); return of(v); })).toBe('0.4.3');
  });
});

describe('work block — owner alias', () => {
  function blockDeps(cells: { id: string; status: string; owner?: string; writer?: { seat: string } }[], swaps: unknown[]): WorkBlockDeps {
    return {
      now: () => NOW, version: '0.4.3',
      cells: () => cells,
      scopeOf: () => 'OP',
      blocks: () => [],
      swap: (id, input) => { swaps.push({ id, ...input }); return { outcome: 'swapped' }; },
      setWriter: (id, input) => { swaps.push({ id, writer: true, ...input }); return { outcome: 'swapped' }; },
      mail: () => 7,
      record: () => {},
    };
  }

  test('a cell owned under the hand\'s old name blocks for the hand (was exit 5 «held by <old>, not <hand>»)', () => {
    setSeatAliasReader(() => new Map([['TC-H-OLD-5', 'HAND-93']]));
    const swaps: unknown[] = [];
    const r = workBlock('HAND-93', 'ALIAS-1', { on: 'TC', reason: 'waits on the contract answer' }, blockDeps([{ id: 'ALIAS-1', status: 'yellow', owner: 'TC-H-OLD-5' }], swaps));
    expect(r.code).toBe(0);
    expect(swaps).toEqual([{ id: 'ALIAS-1', expectedOwner: 'TC-H-OLD-5', to: 'OP', actor: 'HAND-93', reason: 'work block · blocked-on:TC · waits on the contract answer' }]);
  });

  test('a writer row under the old name is the hand\'s writer claim', () => {
    setSeatAliasReader(() => new Map([['TC-H-OLD-6', 'HAND-94']]));
    const swaps: unknown[] = [];
    const r = workBlock('HAND-94', 'ALIAS-2', { on: 'RES', reason: 'waits on host approval' }, blockDeps([{ id: 'ALIAS-2', status: 'yellow', owner: 'TC', writer: { seat: 'TC-H-OLD-6' } }], swaps));
    expect(r.code).toBe(0);
    expect(swaps).toEqual([{ id: 'ALIAS-2', writer: true, expectedOwner: 'TC', expectedWriter: 'TC-H-OLD-6', to: null, actor: 'HAND-94', reason: 'work block · blocked-on:RES · waits on host approval' }]);
  });

  test('another seat\'s cell still refuses (exit 5)', () => {
    setSeatAliasReader(() => new Map());
    const r = workBlock('HAND-95', 'OTHER-1', { on: 'TC', reason: 'x' }, blockDeps([{ id: 'OTHER-1', status: 'yellow', owner: 'HAND-96' }], []));
    expect(r).toEqual({ code: 5, line: 'work block: OTHER-1 is held by HAND-96, not HAND-95' });
  });
});
