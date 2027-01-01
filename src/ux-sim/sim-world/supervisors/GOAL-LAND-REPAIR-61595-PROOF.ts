import { simWorldScenarios as original } from './stage-slots-test-one-room.js';
import { join } from 'node:path';
import { fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { liveDispatch, loadJobKinds, recordTestStageSignal } from '../../../kit/gate-desk/live.js';
import { readStageSignals, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61595-PROOF',
  title: 'Closed and unknown pregate hosts retain their evidence',
  async run(ctx) {
    const result = await original[0]!.run(ctx);
    if (!result.ok) return result;
    const now = Date.parse('2026-12-15T02:32:00Z');
    const root = join(ctx.universeRoot, 'closed-only');
    const store = fileDeskStore(join(root, 'gate-desk'), () => now);
    const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'SIM', params: { pr: '101', head: 'a'.repeat(40) } }, now - 120_000).job;
    store.write({ ...job, host: 'A', status: 'lost', endedAt: new Date(now - 60_000).toISOString(), result: { rc: null, why: 'past timeout 15m + grace' } });
    const report = { at: new Date(now).toISOString(), reaped: [], launched: [], queued: {}, running: 0, room: { pregate: 0 }, removed: 0 };
    const wrote = recordTestStageSignal(store, report, root, now, 8, { A: 0 });
    const row = readStageSignals(stageSignalsPath(root)).at(-1) as { refused?: Record<string, number>; hostLoss?: Record<string, number> } | undefined;
    if (!wrote || JSON.stringify(row?.hostLoss) !== '{"A":1}' || JSON.stringify(row?.refused) !== '{}')
      return simWorldFailure(JSON.stringify({ wrote, row }), 'closed host records one host loss and no global timeout');
    const liveRoot = join(ctx.universeRoot, 'closed-only-live');
    const liveStore = fileDeskStore(join(liveRoot, 'gate-desk'), () => now);
    const liveJob = submit(liveStore, loadJobKinds(), { kind: 'pregate-light', by: 'SIM', params: { pr: '102', head: 'b'.repeat(40) } }, now - 120_000).job;
    liveStore.write({ ...liveJob, host: 'A', status: 'lost', endedAt: new Date(now - 60_000).toISOString(), result: { rc: null, why: 'past timeout 15m + grace' } });
    liveDispatch(liveRoot, now, { room: lane => lane === 'pregate' ? [{ host: 'A', free: 0 }] : [], laneCap: () => 8, launch: () => null });
    const liveRow = readStageSignals(stageSignalsPath(liveRoot)).at(-1) as { refused?: Record<string, number>; hostLoss?: Record<string, number> } | undefined;
    if (JSON.stringify(liveRow?.hostLoss) !== '{"A":1}' || JSON.stringify(liveRow?.refused) !== '{}')
      return simWorldFailure(JSON.stringify(liveRow), 'live dispatch records the closed host loss');
    return { ok: true };
  },
}];
