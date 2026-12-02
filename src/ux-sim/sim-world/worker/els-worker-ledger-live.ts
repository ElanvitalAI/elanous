// SIM-WORLD worker · W-ELS-LEDGER-LIVE (ELS-WORKER-LEDGER-LIVE · WORKER-UNIFY-V2 first slice).
// Real createElsCore + the live els reporter on a real WorkerRegistryStore file (test universe tmp dir):
//   ① server start reconcile: a `worker-*` row whose pane left the journal → done (1) · a foreign scale-out row untouched
//   ② a seat pane and a child pane opened through core.newPane → 2 registry workers · the child's parent = the seat's worker
//   ③ the child's PTY ends → its row done · a second start reconcile registers nothing (0) and closes nothing (0)
//   ④ the child is reaped from the journal · 61 min later the next spawn sweeps both terminal rows (2 `stopped` events)
// Expectations are literals (counts · ids from this run) — never the policy constants.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElsCore, type ElsPty } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { createLiveElsWorkerReporter, livePaneFacts } from '../../../els/worker-ledger-live.js';
import { reportWorkerSpawned } from '../../../nexus/worker-registry/els-report.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function fakePty(id: string) {
  let alive = true;
  const exits: Array<() => void> = [];
  const pty: ElsPty = {
    id,
    isAlive: () => alive,
    write: () => {},
    writeAll: async () => {},
    bracketedPasteEnabled: () => true,
    renderScreen: async () => `screen ${id}`,
    onExit: (cb) => { exits.push(cb); },
    kill: () => { alive = false; },
  };
  return { pty, exit: () => { alive = false; for (const cb of exits) cb(); } };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 10));
const fail = (kind: string, detail: string): SimWorldScenarioOutcome => ({ ok: false, diff: `${kind}: ${detail}`, reason: kind });

async function runLedgerLive(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dir = mkdtempSync(join(tmpdir(), `els-ledger-live-s${ctx.seed}-`));
  let clock = Date.parse('2026-12-02T09:00:00.000Z') + ctx.seed * 60_000;
  const store = new WorkerRegistryStore(join(dir, 'worker-registry.sqlite'), () => new Date(clock));
  try {
    // a row left by an earlier els run (its pane is gone) and a loop scale-out lease that els does not own
    reportWorkerSpawned(store, { paneId: `old-pane-s${ctx.seed}`, eventId: null, kind: 'pane-agent', goal: 'old', host: null, owner: null });
    store.registerWorker({ id: `scale:judge-butler:CELL-${ctx.seed}@abc`, kind: 'inline-agent', paneId: `els-tab:cap-${ctx.seed}` });

    let stored = emptyJournal();
    const ptys: Array<ReturnType<typeof fakePty>> = [];
    const reporter = createLiveElsWorkerReporter(store, { now: () => clock, journalPaneIds: () => new Set(stored.panes.map((p) => p.id)) });
    const core = createElsCore({
      load: () => stored,
      save: (next) => { stored = next; },
      now: () => clock,
      spawn: () => { const p = fakePty(`sim-pty-${ctx.seed}-${ptys.length}`); ptys.push(p); return p.pty; },
      archiveExited: () => undefined,
      workerReporter: reporter,
    });
    const startErr = core.start();
    if (startErr) return fail('core-start', startErr.message);

    // ① server start reconcile
    const r1 = reporter.reconcile(livePaneFacts(stored));
    if (r1.registered !== 0 || r1.closed !== 1 || r1.swept !== 0 || r1.refused !== 0) return fail('reconcile-1', JSON.stringify(r1));
    if (store.getWorker(`worker-old-pane-s${ctx.seed}`)?.actualState !== 'done') return fail('old-row', 'stale row not done');

    // ② a seat pane and its child
    const open = (title: string, parentPane?: string): string => {
      const res = core.newPane({ ws: `WS-${ctx.seed}`, cwd: dir, command: ['sh'], title, ownerSeat: `HAND-${ctx.seed}`, ...(parentPane ? { parentPane } : {}) });
      if (res.exitCode !== 0) throw new Error(`newPane: ${res.message}`);
      return (JSON.parse(res.message) as { pane: string }).pane;
    };
    const seat = open(`seat-s${ctx.seed}`);
    const child = open(`child-s${ctx.seed}`, seat);
    const seatRow = store.getWorker(`worker-${seat}`);
    const childRow = store.getWorker(`worker-${child}`);
    if (!seatRow || !childRow) return fail('spawn', `seat=${!!seatRow} child=${!!childRow}`);
    if (childRow.parent !== `worker-${seat}`) return fail('parent', `child parent ${childRow.parent}`);
    if (seatRow.owner !== `HAND-${ctx.seed}`) return fail('owner', `seat owner ${seatRow.owner}`);

    // ③ the child's PTY ends; a second start reconciles to nothing
    ptys[1]!.exit();
    await settle();
    if (store.getWorker(`worker-${child}`)?.actualState !== 'done') return fail('child-exit', `child ${store.getWorker(`worker-${child}`)?.actualState}`);
    const again = createLiveElsWorkerReporter(store, { now: () => clock, journalPaneIds: () => new Set(stored.panes.map((p) => p.id)) });
    const r2 = again.reconcile(livePaneFacts(stored));
    if (r2.registered !== 0 || r2.closed !== 0 || r2.swept !== 0 || r2.refused !== 0) return fail('reconcile-2', JSON.stringify(r2));

    // ④ the child leaves the journal; 61 minutes later the next spawn sweeps the two terminal rows
    const reaped = core.reapPane(child, { ignoreRetention: true });
    if (!reaped.ok) return fail('reap', reaped.message);
    clock += 61 * 60_000;
    const third = open(`third-s${ctx.seed}`);
    const stoppedNow = store.eventsSince(0).filter((e) => e.type === 'stopped').map((e) => e.workerId).sort();
    const wantStopped = [`worker-${child}`, `worker-old-pane-s${ctx.seed}`].sort();
    if (JSON.stringify(stoppedNow) !== JSON.stringify(wantStopped)) return fail('sweep', `stopped=${JSON.stringify(stoppedNow)}`);
    const ids = store.listWorkers().map((w) => w.id).sort();
    const wantIds = [`scale:judge-butler:CELL-${ctx.seed}@abc`, `worker-${seat}`, `worker-${third}`].sort();
    if (JSON.stringify(ids) !== JSON.stringify(wantIds)) return fail('rows', `rows=${JSON.stringify(ids)}`);

    ctx.recorder.event('els-ledger-live:run', { seed: ctx.seed, engine: ctx.engine, reconciledClosed: r1.closed, workers: ids.length, stopped: stoppedNow.length });
    return { ok: true };
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'W-ELS-LEDGER-LIVE',
    title: 'els panes are registry workers: start reconcile closes a vanished pane row (1) · seat + child registered with parent link · exit → done · terminal rows swept 61 min after leaving the journal (2 stopped) · scale-out row untouched',
    run: runLedgerLive,
  },
];
