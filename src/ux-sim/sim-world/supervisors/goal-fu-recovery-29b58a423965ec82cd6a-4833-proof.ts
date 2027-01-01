import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-29B58A423965EC82CD6A-4833-PROOF',
  title: 'Room-zero verdicts request capacity before repair',
  async run(ctx) {
    const now = Date.parse('2026-12-23T12:00:00Z');
    const store = fileDeskStore(ctx.universeRoot, () => now);
    const kinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
    submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '12', head: 'a'.repeat(40), merged: 'true' } }, now - 1200000);
    const jobs = store.open();
    if (!jobs || jobs.length !== 1 || jobs[0]?.status !== 'queued') return simWorldFailure('expected one queued job');
    const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    for (const [why, expected] of [
      ['room-0', 'room-0 (pregate:overloaded=3)'],
      ['room-0, host-a busy (4 slots), host-b seats unread', 'room-0, host-a busy (4 slots), host-b seats unread (pregate:overloaded=3)'],
    ]) {
      const dispatch = { waiting: [{ key: jobs[0]!.key, kind: jobs[0]!.kind, lane: 'pregate', why: why! }] };
      const first = lookAtVerdicts(jobs, dispatch, lanes, null, policy, new Date(now));
      ctx.recorder.event('first-verdict', { why, result: first });
      const step = first.steps[0];
      if (first.steps.length !== 1 || step?.code !== 'no lane room' || step.way !== 'gate-room-request' || step.count !== 1 || step.why !== expected)
        return simWorldFailure(`room-0 must request room with evidence: ${JSON.stringify(first.steps)}`);
      const settled = lookAtVerdicts(jobs, dispatch, lanes, withAct(first.row, step), policy, new Date(now + 1800000));
      const second = lookAtVerdicts(jobs, dispatch, lanes, settled.row, policy, new Date(now + 1800001));
      ctx.recorder.event('recheck', { settled, second });
      const recheck = second.steps[0];
      if (settled.undo.length !== 1 || second.steps.length !== 1 || recheck?.code !== 'no lane room' || recheck.way !== 'closed-hosts-recheck' || recheck.why !== expected)
        return simWorldFailure(`room-0 must recheck hosts second: ${JSON.stringify(second.steps)}`);
      const settledAgain = lookAtVerdicts(jobs, dispatch, lanes, withAct(second.row, recheck), policy, new Date(now + 3600001));
      const third = lookAtVerdicts(jobs, dispatch, lanes, settledAgain.row, policy, new Date(now + 3600002));
      ctx.recorder.event('repair', { settledAgain, third });
      if (settledAgain.undo.length !== 1 || third.steps.length !== 1 || third.steps[0]?.code !== 'no lane room' || third.steps[0]?.way !== 'repair')
        return simWorldFailure(`room-0 must repair only after both capacity steps: ${JSON.stringify(third.steps)}`);
    }
    const unread = lookAtVerdicts(jobs, { waiting: [] }, lanes, null, policy, new Date(now));
    const unrelated = lookAtVerdicts(jobs, { waiting: [{ key: jobs[0]!.key, kind: jobs[0]!.kind, why: 'room-01' }] }, lanes, null, policy, new Date(now));
    ctx.recorder.event('unread-and-unrelated', { unread, unrelated });
    if (unread.row.held !== null || unread.steps.length !== 0 || unrelated.steps[0]?.code !== 'room-01' || unrelated.steps[0]?.way !== 'repair')
      return simWorldFailure('unread and unrelated waits must remain distinct');
    return { ok: true };
  },
}];
