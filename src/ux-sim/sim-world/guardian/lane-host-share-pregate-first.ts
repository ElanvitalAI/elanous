import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchClaim, dispatchOnce, fileDeskStore, submit, type DeskDeps } from '../../../kit/gate-desk/index.js';
import { deskKindsShifted, deskRoot, laneRoomByHost, loadJobKinds, recordTestStageSignal } from '../../../kit/gate-desk/live.js';
import { readStageSignals, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { stageSignals } from '../../../kit/stage-slots/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANE-HOST-SHARE-PREGATE-FIRST',
  title: 'Shared host slots go to pregate before test offload',
  async run(ctx) {
    const kinds = loadJobKinds();
    const now = Date.UTC(2026, 11, 17);
    const host = `worker-${ctx.engine}`;
    const pass = (name: string, gates: number, tests: number, load1 = 1) => {
      const root = join(ctx.universeRoot, ctx.engine, name);
      const store = fileDeskStore(deskRoot(root), () => now);
      let key = '';
      for (let i = 0; i < tests; i++) {
        key = submit(store, kinds, { kind: 'offload-run', by: 'caller',
          params: { snapshot: 'a'.repeat(40), cmd: '["bun","test"]', cwd: '.', nonce: String(i) } }, now - 23 * 60_000).job.key;
      }
      for (let i = 1; i <= gates; i++) submit(store, kinds, { kind: 'pregate-light', by: 'author',
        params: { pr: String(i), head: 'b'.repeat(40), p0: '1' } }, now - 1).job;
      const deps: DeskDeps = {
        nowMs: now, runnerHost: ctx.engine, alive: () => true, kill: () => {}, launch: () => 123,
        registryHosts: () => new Set([host]),
        room: lane => laneRoomByHost([{ host, ok: true, why: '', capacity: 4, active: 0, ncpu: 8, load1 }],
          1, 1, () => 4, () => ({ guardian: { capacity: { load_line: 0.5 } } }), lane === 'pregate' ? store : undefined),
      };
      if (name === 'shift') {
        const shifted = deskKindsShifted(kinds, { prio_shift_offload_run: -1 });
        return dispatchClaim(store, shifted, deps, key).launched[0]?.kind;
      }
      const claim = name === 'replay' ? dispatchClaim(store, kinds, deps, key).launched.length : 0;
      const report = dispatchOnce(store, kinds, deps);
      const order = report.launched.map(j => j.kind).join(',');
      ctx.recorder.event('desk.dispatch', { name, gates, tests, claim, order, room: report.room });
      if (name === 'hot') {
        const rows = readFileSync(join(deskRoot(root), 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        const reason = rows.find(row => row.ev === 'host-overload');
        recordTestStageSignal(store, report, root, now, null);
        const signal = stageSignals(readStageSignals(stageSignalsPath(root)), 'test').at(-1);
        ctx.recorder.event('guardian.overload', { reason, signal });
        return report.room.pregate === 0 && !order && reason?.host === host && reason.load_line === 0.5 &&
          reason.why === 'load per CPU exceeds load_line' &&
          // GUARDIAN-SLOT-STALE-GH-BUDGET: the hot host's room 0 is the overload answer — its STATE event is never a test loss
          signal?.refused['host-overload'] === undefined;
      }
      return claim === 0 && order;
    };
    const actual = [pass('replay', 30, 75), pass('split', 3, 5), pass('idle', 0, 5), pass('hot', 1, 0, 5), pass('shift', 4, 1)];
    if (actual[0] !== 'pregate-light,pregate-light,pregate-light,pregate-light' ||
        actual[1] !== 'pregate-light,pregate-light,pregate-light,offload-run' ||
        actual[2] !== 'offload-run,offload-run,offload-run,offload-run' || actual[3] !== true || actual[4] !== 'offload-run')
      return simWorldFailure(JSON.stringify(actual), 'shared host allocation or guardian overload signal');
    return { ok: true };
  },
}];
