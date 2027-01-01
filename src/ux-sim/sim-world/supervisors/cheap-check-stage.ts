// CHEAP-CHECK-STAGE: synthetic desk work passes through the allocator and the installed capacity table.
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { liveStageSlotsPolicy, recordStageSignal, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { queueSignals } from '../../../kit/stage-slots/queues.js';
import { readLatestTable, stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHEAP-CHECK-STAGE', title: 'Cheap check waiting and oldest time appear in the installed stage table',
  async run(ctx) {
    const root = ctx.universeRoot, now = Date.parse('2026-12-23T04:41:00Z');
    const store = liveDeskStore(root), kinds = loadJobKinds();
    for (let i = 0; i < 61; i++) submit(store, kinds, {
      kind: 'cheap-check', by: 'land-train', params: { pr: String(i + 1), head: 'a'.repeat(40), main: 'b'.repeat(40) },
    }, now - (i === 0 ? 315 : 10) * 60_000);
    const policy = liveStageSlotsPolicy(undefined, { stateRoot: root, now });
    for (const row of queueSignals(root, now, policy, null)) {
      if (!recordStageSignal(row, { path: stageSignalsPath(root) })) throw Error('Cannot record demand');
    }
    stageCapacityTick(root, now, 30, { idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null });
    const table = readLatestTable(root, now, 1);
    const row = table?.stages.find(s => s.id === 'cheap-check');
    ctx.recorder.event('cheap-check.stage-table', { row: row ?? null });
    if (!row) return simWorldFailure('cheap-check row missing', 'installed table must contain a cheap-check row');
    if (row.queue !== 61 || row.queueAgeMin !== 315)
      return simWorldFailure(JSON.stringify({ queue: row.queue, oldest: row.queueAgeMin }), 'expected 61 waiting and oldest 315 minutes');
    const later = now + 24 * 60 * 60_000;
    stageCapacityTick(root, later, 30, { idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null });
    const stale = readLatestTable(root, later, 1)?.stages.find(s => s.id === 'cheap-check');
    if (!stale || stale.queue !== null || stale.queueAgeMin !== null)
      return simWorldFailure(JSON.stringify(stale), 'stale queue must remain unmeasured');
    return { ok: true };
  },
}];
