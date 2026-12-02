// SIM-WORLD supervisors · SUPPLY-READY-ONE-DEF (0.4.2 P1).
// Verifies across seeds 1-5 and both engines (legacy + graph) that work next READY, green-triage supply,
// pulse ready cells, and DSP idle all produce the exact same count from one canonical ledger projection,
// excluding umbrella cells, plus all required failure/edge paths (ledger read failure, concurrent update,
// SQLite restart, empty board, and large board).
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compareFourReadyConsumers,
  isSupplyReadyCell,
  type SupplyCellInput,
} from '../../../kit/supply-ready/index.js';
import { isReady as dspIsReady } from '../../../loop-agent/bodies/hand-steward.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { triageGreen } from '../../../release-loop/green-triage.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runSupplyReadyOneDef(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), `sim-supply-ready-s${ctx.seed}-`));
  try {
    const readyCount = 4 + (ctx.seed % 4);
    const umbrellaCount = 2 + (ctx.seed % 3);
    const closedCount = 2;

    const board: SupplyCellInput[] = [
      ...Array.from({ length: closedCount }, (_, i) => ({ id: `DONE-${ctx.seed}-${i}`, status: 'green', dispatchKind: 'code' })),
      ...Array.from({ length: readyCount }, (_, i) => ({
        id: `READY-${ctx.seed}-${i}`,
        status: 'yellow',
        dispatchKind: i % 2 === 0 ? 'code' : 'ops',
        ...(i === 0 ? { owner: 'OP', coordinatorHeld: true } : {}),
        predecessors: [`DONE-${ctx.seed}-0`],
      })),
      ...Array.from({ length: umbrellaCount }, (_, i) => ({
        id: `UMB-${ctx.seed}-${i}`,
        status: 'yellow',
        dispatchKind: 'umbrella',
      })),
      { id: `DEC-${ctx.seed}`, status: 'yellow', dispatchKind: 'decision' },
      { id: `BLOCKED-PRED-${ctx.seed}`, status: 'yellow', dispatchKind: 'code', predecessors: [`READY-${ctx.seed}-0`] },
      { id: `HELD-${ctx.seed}`, status: 'yellow', dispatchKind: 'code', owner: 'HAND-05' },
      { id: `JUDGE-${ctx.seed}`, status: 'yellow', dispatchKind: 'code', lane: 'judge' },
    ];

    // 1) Main projection: all 4 consumers equal ledger projection and exclude every umbrella cell
    const main = compareFourReadyConsumers(() => ({ revision: `s${ctx.seed}-main`, items: board }));
    if (
      !main.ok
      || !main.allEqual
      || !main.umbrellaExcluded
      || main.ledgerReadyCount !== readyCount
      || main.excludedUmbrellaIds.length !== umbrellaCount
    ) {
      return fail('main-four-consumers', main);
    }

    // Verify real DSP isReady & real green-triage agree on umbrella exclusion
    const closed = new Set(board.filter(c => c.status === 'green').map(c => c.id));
    const dspIds = board
      .filter(c => dspIsReady({
        id: c.id,
        title: c.id,
        status: c.status,
        owner: c.owner ?? undefined,
        coordinatorHeld: c.coordinatorHeld,
        lane: c.lane === 'judge' || c.lane === 'evidence' ? c.lane : undefined,
        dispatchKind: c.dispatchKind ?? undefined,
        predecessors: c.predecessors ?? undefined,
        paths: [],
      }, closed))
      .map(c => c.id);
    if (dspIds.join(',') !== main.readyIds.join(',')) {
      return fail('dsp-parity', { dspIds, readyIds: main.readyIds });
    }

    const triageItems: ChecklistItem[] = [
      ...Array.from({ length: readyCount }, (_, i) => ({
        id: `READY-${ctx.seed}-${i}`,
        title: `READY-${ctx.seed}-${i}`,
        status: 'yellow' as const,
        dispatchKind: 'code' as const,
        updatedAt: '2026-12-01T00:00:00Z',
        updatedBy: 'sim',
      })),
      ...Array.from({ length: umbrellaCount }, (_, i) => ({
        id: `UMB-${ctx.seed}-${i}`,
        title: `UMB-${ctx.seed}-${i}`,
        status: 'yellow' as const,
        dispatchKind: 'umbrella' as const,
        updatedAt: '2026-12-01T00:00:00Z',
        updatedBy: 'sim',
      })),
    ];
    const triage = triageGreen('0.4.2', triageItems, { merged: new Map(), greenLanes: [] });
    if (triage.counts.supply !== readyCount || triage.rows.supply.some(r => r.id.startsWith('UMB-'))) {
      return fail('green-triage-umbrella', triage);
    }

    // 2) Failure path: ledger read failure injected -> all 4 consumers return null (never fabricate)
    const readFail = compareFourReadyConsumers(() => { throw new Error('injected ledger read failure'); });
    if (
      readFail.ok
      || readFail.ledgerReadyCount !== null
      || readFail.workNextReady !== null
      || readFail.greenTriageSupply !== null
      || readFail.pulseReadyCells !== null
      || readFail.dspIdleReady !== null
    ) {
      return fail('ledger-read-failure', readFail);
    }

    // 3) Failure path: concurrent ledger update during 4-consumer query -> atomic snapshot consistency
    let rev = 1;
    let liveBoard = [...board];
    const concurrent = compareFourReadyConsumers(() => {
      const snap = { revision: `s${ctx.seed}-r${rev}`, items: [...liveBoard] };
      rev++;
      liveBoard = [...liveBoard, { id: `CONC-ADD-${ctx.seed}`, status: 'yellow', dispatchKind: 'code' }];
      return snap;
    });
    const postUpdate = compareFourReadyConsumers(() => ({ revision: `s${ctx.seed}-r${rev}`, items: liveBoard }));
    if (
      !concurrent.allEqual
      || concurrent.ledgerReadyCount !== readyCount
      || !postUpdate.allEqual
      || postUpdate.ledgerReadyCount !== readyCount + 1
    ) {
      return fail('concurrent-update', { concurrent, postUpdate });
    }

    // 4) Failure path: restart injection (SQLite close + reopen)
    const dbPath = join(root, 'supply-board.db');
    const db1 = new Database(dbPath);
    db1.exec('CREATE TABLE cells (id TEXT PRIMARY KEY, status TEXT NOT NULL, dispatch_kind TEXT, owner TEXT)');
    for (const c of board) {
      if (c.predecessors && c.predecessors.some(p => !closed.has(p))) continue;
      if (c.lane === 'judge') continue;
      db1.query('INSERT INTO cells VALUES (?, ?, ?, ?)').run(c.id, c.status, c.dispatchKind ?? null, c.owner ?? null);
    }
    db1.close();

    const db2 = new Database(dbPath);
    let restartCount: number | null = null;
    try {
      const rows = db2.query('SELECT id, status, dispatch_kind, owner FROM cells ORDER BY id').all() as Array<{
        id: string; status: string; dispatch_kind: string | null; owner: string | null;
      }>;
      const restarted = compareFourReadyConsumers(
        () => ({
          revision: `s${ctx.seed}-restart`,
          items: rows.map(r => ({
            id: r.id,
            status: r.status,
            dispatchKind: r.dispatch_kind,
            owner: r.owner,
            ...(r.owner === 'OP' ? { coordinatorHeld: true } : {}),
          })),
        }),
        { closed },
      );
      if (!restarted.ok || !restarted.allEqual || restarted.ledgerReadyCount !== readyCount || !restarted.umbrellaExcluded) {
        return fail('restart-check', restarted);
      }
      restartCount = restarted.ledgerReadyCount;
    } finally {
      db2.close();
    }

    // 5) Failure path: empty board -> all 4 consumers return 0
    const empty = compareFourReadyConsumers(() => ({ revision: `s${ctx.seed}-empty`, items: [] }));
    if (!empty.ok || !empty.allEqual || empty.ledgerReadyCount !== 0) {
      return fail('empty-board', empty);
    }

    // 6) Edge path: large board (240 cells) -> all 4 consumers match ledger projection
    const largeReady = 100 + ctx.seed * 5;
    const largeUmbrella = 30;
    const largeBoard: SupplyCellInput[] = [
      ...Array.from({ length: largeReady }, (_, i) => ({ id: `LR-${i}`, status: 'yellow', dispatchKind: 'code' })),
      ...Array.from({ length: largeUmbrella }, (_, i) => ({ id: `LU-${i}`, status: 'yellow', dispatchKind: 'umbrella' })),
      ...Array.from({ length: 40 }, (_, i) => ({ id: `LG-${i}`, status: 'green', dispatchKind: 'code' })),
      ...Array.from({ length: 40 }, (_, i) => ({ id: `LH-${i}`, status: 'yellow', owner: `HAND-${i}`, dispatchKind: 'code' })),
    ];
    const large = compareFourReadyConsumers(() => ({ revision: `s${ctx.seed}-large`, items: largeBoard }));
    if (!large.ok || !large.allEqual || large.ledgerReadyCount !== largeReady || !large.umbrellaExcluded) {
      return fail('large-board', large);
    }
    if (isSupplyReadyCell({ id: `UMB-CHK-${ctx.seed}`, status: 'yellow', dispatchKind: 'umbrella' })) {
      return fail('umbrella-predicate', 'umbrella returned ready');
    }

    ctx.recorder.event('supply-ready-one-def.receipt', {
      seed: ctx.seed,
      mainReadyCount: main.ledgerReadyCount,
      umbrellaExcludedCount: main.excludedUmbrellaIds.length,
      readFailNull: readFail.ledgerReadyCount === null,
      concurrentBefore: concurrent.ledgerReadyCount,
      concurrentAfter: postUpdate.ledgerReadyCount,
      restartCount,
      emptyCount: empty.ledgerReadyCount,
      largeReadyCount: large.ledgerReadyCount,
    });
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SUPPLY-READY-ONE-DEF',
    title: 'SUPPLY-READY-ONE-DEF: 4 consumers (work next, green-triage, pulse, DSP) share one ledger ready projection excluding umbrellas',
    run: runSupplyReadyOneDef,
  },
];
