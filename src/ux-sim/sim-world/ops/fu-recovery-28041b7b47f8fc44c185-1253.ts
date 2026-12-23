// FU-RECOVERY-28041B7B47F8FC44C185-1253 — a terminal failed hand-tab stays in census and is not re-raised as a new failure
import { strict as assert } from 'node:assert';
import { failures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { runBodyCaptains } from '../../../kit/immune/body-captains.js';
import type { WorkerCensus } from '../../../worker/census.js';
import type { SimWorldScenario } from '../types.js';

// The exact incident behind the cell: worker-p9ad48b35, a seat-tab body already in terminal `failed`,
// re-reported hourly as «Body hand-tab: failed» and closed with proof «PR merged #50394».
const FAILED_TAB = {
  id: 'worker-p9ad48b35', host: null, body: 'seat-tab', state: 'failed',
  heartbeatAt: 1797890956003, parent: null, cell: null,
};

function census(): WorkerCensus {
  return {
    profiles: [FAILED_TAB],
    unobserved: [],
    sourceErrors: [],
  } as unknown as WorkerCensus;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-28041B7B47F8FC44C185-1253',
  title: 'A terminal failed hand-tab is observed but never re-raised as a repair incident',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.parse('2026-12-22T12:00:00Z');

    // First observation: the finished tab is seen, and it opens no failure row.
    const first = runBodyCaptains({ stateRoot: root, now: new Date(now), census: census() });
    const handTab = first.find(r => r.kind === 'hand-tab');
    assert.equal(handTab?.observed, 1);
    assert.deepEqual(handTab?.failures, []);
    assert.deepEqual(failures(root), []);

    // Observed again an hour later — the same terminal row must still open nothing.
    const again = runBodyCaptains({ stateRoot: root, now: new Date(now + 3_600_000), census: census() });
    assert.deepEqual(again.find(r => r.kind === 'hand-tab')?.failures, []);

    let classified = 0;
    const registered: string[] = [];
    await sweepFailures(root, now + 3_600_001, {
      brain: async () => { classified++; return 'P0 long STRUCTURAL'; },
      register: (_version, cell) => { registered.push(cell.id); },
    });
    assert.equal(classified, 0, 'A terminal failed hand-tab must not be classified as a new recovery');
    assert.deepEqual(registered, [], 'A terminal failed hand-tab must not open a FU-RECOVERY cell');
    assert.equal(failures(root).length, 0);

    ctx.recorder.event('terminal-failed-hand-tab-not-reraised', { observed: handTab?.observed, rows: failures(root).length });
    return { ok: true };
  },
}];
