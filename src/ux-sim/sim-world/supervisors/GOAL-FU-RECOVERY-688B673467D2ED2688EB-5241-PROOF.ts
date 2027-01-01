import { fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { lookAtVerdicts, serverWait } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-688B673467D2ED2688EB-5241-PROOF',
  title: 'Busy two-slot spots are capacity waits, not repair failures',
  async run(ctx) {
    const start = Date.parse('2026-12-23T12:00:00Z');
    const store = fileDeskStore(ctx.universeRoot, () => start);
    const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: 'a'.repeat(40) } }, start).job;
    const why = 'room-0, spot-aws-12241331-4df67c0e busy (2 slots), spot-gcp-12231850-928b91e4 busy (2 slots), spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240819-369f7338 busy (2 slots)';
    const dispatch = { waiting: [{ key: job.key, kind: 'pregate-light', lane: 'pregate', why }] };
    // source: #63689 — exercise the established flow-step timing policy.
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    const lanes = [{ lane: 'pregate', roomZero: {} }];
    const first = lookAtVerdicts(store.open(), dispatch, lanes, null, policy, new Date(start + 1200000));
    const step = first.steps[0];
    ctx.recorder.event('busy-spots', { verdict: first, why });
    if (step?.code !== 'no lane room' || step.way !== 'gate-room-request' || step.count !== 1 || step.why !== why)
      return simWorldFailure(`busy spots did not request capacity: ${JSON.stringify(first)}`);
    const settled = lookAtVerdicts(store.open(), dispatch, lanes, withAct(first.row, step), policy, new Date(start + 3000000));
    const second = lookAtVerdicts(store.open(), dispatch, lanes, settled.row, policy, new Date(start + 3000001));
    const next = second.steps[0];
    if (next?.code !== 'no lane room' || next.way !== 'closed-hosts-recheck') return simWorldFailure(`missing host recheck: ${JSON.stringify(second)}`);
    const settledAgain = lookAtVerdicts(store.open(), dispatch, lanes, withAct(second.row, next), policy, new Date(start + 4800001));
    const third = lookAtVerdicts(store.open(), dispatch, lanes, settledAgain.row, policy, new Date(start + 4800002));
    const notice = serverWait(third.row, third.steps, new Date(start + 4800002));
    ctx.recorder.event('server-wait', { verdict: third, notice });
    if (third.steps[0]?.code !== 'no lane room' || third.steps[0]?.way !== 'repair' || !notice?.line.startsWith('1 checks wait for a server since 2026-12-23T12:00Z (80 min): room-0,') || notice.key !== 'checks-wait-for-a-server:2026-12-23T12:00')
      return simWorldFailure(`missing server wait notice: ${JSON.stringify({ third, notice })}`);
    return { ok: true };
  },
}];
