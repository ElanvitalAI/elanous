// SUPPLY-READY-ONE-DEF unit tests: single ledger projection across work next READY, green-triage supply,
// pulse ready cells, and DSP idle; umbrella exclusion; read failure, concurrent update, restart, empty & large board.
import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isReady as dspIsReady } from '../../loop-agent/bodies/hand-steward.js';
import type { ChecklistItem } from '../../release-loop/checklist.js';
import { triageGreen } from '../../release-loop/green-triage.js';
import {
  compareFourReadyConsumers,
  isSupplyReadyCell,
  projectSupplyReady,
  type SupplyCellInput,
} from './index.js';

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'supply-ready-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const item = (over: Partial<ChecklistItem> & { id: string }): ChecklistItem => ({
  title: over.id,
  status: 'yellow',
  updatedAt: '2026-12-01T00:00:00Z',
  updatedBy: 'test',
  ...over,
});

test('all four consumers match ledger projection and exclude umbrella & decision cells', () => {
  const board: SupplyCellInput[] = [
    { id: 'DONE-1', status: 'green' },
    { id: 'READY-1', status: 'yellow', dispatchKind: 'code', predecessors: ['DONE-1'] },
    { id: 'READY-2', status: 'yellow', owner: 'OP', coordinatorHeld: true, dispatchKind: 'ops' },
    { id: 'UMB-1', status: 'yellow', dispatchKind: 'umbrella' },
    { id: 'DEC-1', status: 'yellow', dispatchKind: 'decision' },
    { id: 'BLOCKED-PRED', status: 'yellow', predecessors: ['READY-1'] },
    { id: 'HAND-HELD', status: 'yellow', owner: 'HAND-01' },
    { id: 'JUDGE-LANE', status: 'yellow', lane: 'judge' },
  ];

  const comparison = compareFourReadyConsumers(() => ({ revision: 'rev-1', items: board }));
  expect(comparison.ok).toBe(true);
  expect(comparison.allEqual).toBe(true);
  expect(comparison.umbrellaExcluded).toBe(true);
  expect(comparison.excludedUmbrellaIds).toEqual(['UMB-1']);
  expect(comparison.readyIds).toEqual(['READY-1', 'READY-2']);
  expect(comparison.ledgerReadyCount).toBe(2);
  expect(comparison.workNextReady).toBe(2);
  expect(comparison.greenTriageSupply).toBe(2);
  expect(comparison.pulseReadyCells).toBe(2);
  expect(comparison.dspIdleReady).toBe(2);

  // Real DSP isReady matches single projection
  const closed = new Set(['DONE-1']);
  const dspReadyIds = board
    .filter(c => dspIsReady({ id: c.id, title: c.id, status: c.status, owner: c.owner ?? undefined, coordinatorHeld: c.coordinatorHeld, lane: c.lane === 'judge' || c.lane === 'evidence' ? c.lane : undefined, dispatchKind: c.dispatchKind ?? undefined, predecessors: c.predecessors ?? undefined, paths: [] }, closed))
    .map(c => c.id);
  expect(dspReadyIds).toEqual(['READY-1', 'READY-2']);

  // Real green-triage excludes umbrella & decision cells from supply bucket
  const triage = triageGreen('0.4.2', [
    item({ id: 'READY-1', dispatchKind: 'code' }),
    item({ id: 'READY-2', dispatchKind: 'ops' }),
    item({ id: 'UMB-1', dispatchKind: 'umbrella' }),
    item({ id: 'DEC-1', dispatchKind: 'decision' }),
  ], { merged: new Map(), greenLanes: [] });
  expect(triage.rows.supply.map(r => r.id)).toEqual(['READY-1', 'READY-2']);
  expect(triage.counts.supply).toBe(2);
});

test('failure paths: ledger read failure never fabricates counts; concurrent update keeps snapshot consistency; restart & empty & large board match', () => {
  // 1) Ledger read failure (throw & null) -> all 4 consumers return null
  const errRes = compareFourReadyConsumers(() => { throw new Error('sqlite busy / read failed'); });
  expect(errRes.ok).toBe(false);
  expect(errRes.ledgerReadyCount).toBeNull();
  expect(errRes.workNextReady).toBeNull();
  expect(errRes.greenTriageSupply).toBeNull();
  expect(errRes.pulseReadyCells).toBeNull();
  expect(errRes.dspIdleReady).toBeNull();
  expect(errRes.allEqual).toBe(true);

  const nullRes = compareFourReadyConsumers(() => null);
  expect(nullRes.ok).toBe(false);
  expect(nullRes.ledgerReadyCount).toBeNull();

  // 2) Concurrent update during query -> single snapshot read guarantees all 4 consumers see the same revision & count
  let rev = 1;
  let items: SupplyCellInput[] = [
    { id: 'A', status: 'yellow', dispatchKind: 'code' },
    { id: 'UMB', status: 'yellow', dispatchKind: 'umbrella' },
  ];
  const concurrent = compareFourReadyConsumers(() => {
    const snap = { revision: `rev-${rev}`, items: [...items] };
    // Simulate concurrent mutation immediately after snapshot read
    rev++;
    items = [...items, { id: 'B', status: 'yellow', dispatchKind: 'code' }];
    return snap;
  });
  expect(concurrent.revision).toBe('rev-1');
  expect(concurrent.ledgerReadyCount).toBe(1);
  expect(concurrent.allEqual).toBe(true);

  // Next read sees updated revision consistently across all 4 consumers
  const afterUpdate = compareFourReadyConsumers(() => ({ revision: `rev-${rev}`, items }));
  expect(afterUpdate.revision).toBe('rev-2');
  expect(afterUpdate.ledgerReadyCount).toBe(2);
  expect(afterUpdate.allEqual).toBe(true);

  // 3) Restart persistence via SQLite close + reopen
  const dbPath = join(tempDir(), 'board.db');
  const db1 = new Database(dbPath);
  db1.exec('CREATE TABLE cells (id TEXT PRIMARY KEY, status TEXT NOT NULL, dispatch_kind TEXT, owner TEXT)');
  db1.query('INSERT INTO cells VALUES (?, ?, ?, ?)').run('R1', 'yellow', 'code', null);
  db1.query('INSERT INTO cells VALUES (?, ?, ?, ?)').run('R2', 'yellow', 'code', null);
  db1.query('INSERT INTO cells VALUES (?, ?, ?, ?)').run('U1', 'yellow', 'umbrella', null);
  db1.close();

  const db2 = new Database(dbPath);
  try {
    const rows = db2.query('SELECT id, status, dispatch_kind, owner FROM cells ORDER BY id').all() as Array<{ id: string; status: string; dispatch_kind: string | null; owner: string | null }>;
    const restarted = compareFourReadyConsumers(() => ({
      revision: 'restart-1',
      items: rows.map(r => ({ id: r.id, status: r.status, dispatchKind: r.dispatch_kind, owner: r.owner })),
    }));
    expect(restarted.ok).toBe(true);
    expect(restarted.ledgerReadyCount).toBe(2);
    expect(restarted.allEqual).toBe(true);
    expect(restarted.excludedUmbrellaIds).toEqual(['U1']);
  } finally {
    db2.close();
  }

  // 4) Empty board -> all 4 consumers report 0
  const empty = compareFourReadyConsumers(() => ({ revision: 'empty', items: [] }));
  expect(empty.ok).toBe(true);
  expect(empty.ledgerReadyCount).toBe(0);
  expect(empty.allEqual).toBe(true);

  // 5) Large board (240 cells: 120 ready, 40 umbrella, 40 green, 40 hand-held) -> exact 120 across all 4 consumers
  const largeBoard: SupplyCellInput[] = [
    ...Array.from({ length: 120 }, (_, i) => ({ id: `READY-${i}`, status: 'yellow', dispatchKind: 'code' })),
    ...Array.from({ length: 40 }, (_, i) => ({ id: `UMB-${i}`, status: 'yellow', dispatchKind: 'umbrella' })),
    ...Array.from({ length: 40 }, (_, i) => ({ id: `GREEN-${i}`, status: 'green', dispatchKind: 'code' })),
    ...Array.from({ length: 40 }, (_, i) => ({ id: `HELD-${i}`, status: 'yellow', owner: `HAND-${i}`, dispatchKind: 'code' })),
  ];
  const large = compareFourReadyConsumers(() => ({ revision: 'large-240', items: largeBoard }));
  expect(large.ok).toBe(true);
  expect(large.ledgerReadyCount).toBe(120);
  expect(large.allEqual).toBe(true);
  expect(large.excludedUmbrellaIds).toHaveLength(40);
  expect(large.umbrellaExcluded).toBe(true);
  expect(isSupplyReadyCell({ id: 'X', status: 'yellow', dispatchKind: 'umbrella' })).toBe(false);
  expect(projectSupplyReady(largeBoard).readyCount).toBe(120);
});
