import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-794FBDF32A17F4882EF8-6041-PROOF',
  title: 'Combined gate verdict hold requests capacity before repair',
  async run(ctx) {
    const now = Date.parse('2026-12-23T12:00:00Z');
    const store = fileDeskStore(ctx.universeRoot, () => now);
    const kinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
    submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '12', head: 'a'.repeat(40), merged: 'true' } }, now - 1200000);
    const jobs = store.open();
    if (!jobs || jobs.length !== 1) return simWorldFailure('expected one queued job');
    const dispatch = { waiting: [{ key: jobs[0]!.key, kind: jobs[0]!.kind, lane: 'pregate', why: 'cheap check running, room-0, avoided, spot draining, spot-gcp-12240239-136c5c70 busy (2 slots)' }] };
    const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    const first = lookAtVerdicts(jobs, dispatch, lanes, null, policy, new Date(now));
    ctx.recorder.event('first', first);
    if (first.steps.length !== 1 || first.steps[0]?.code !== 'no lane room' || first.steps[0]?.way !== 'gate-room-request' || first.steps[0]?.why !== 'cheap check running, room-0, avoided, spot draining, spot-gcp-12240239-136c5c70 busy (2 slots) (pregate:overloaded=3)') return simWorldFailure(`expected room request with complete evidence: ${JSON.stringify(first.steps)}`);
    const settled = lookAtVerdicts(jobs, dispatch, lanes, withAct(first.row, first.steps[0]), policy, new Date(now + 1800000));
    const second = lookAtVerdicts(jobs, dispatch, lanes, settled.row, policy, new Date(now + 1800001));
    ctx.recorder.event('recheck', { settled, second });
    if (settled.undo.length !== 1 || second.steps.length !== 1 || second.steps[0]?.code !== 'no lane room' || second.steps[0]?.way !== 'closed-hosts-recheck' || second.steps[0]?.why !== 'cheap check running, room-0, avoided, spot draining, spot-gcp-12240239-136c5c70 busy (2 slots) (pregate:overloaded=3)') return simWorldFailure(`expected host recheck: ${JSON.stringify(second.steps)}`);
    const settledAgain = lookAtVerdicts(jobs, dispatch, lanes, withAct(second.row, second.steps[0]), policy, new Date(now + 3600001));
    const third = lookAtVerdicts(jobs, dispatch, lanes, settledAgain.row, policy, new Date(now + 3600002));
    ctx.recorder.event('repair', { settledAgain, third });
    if (settledAgain.undo.length !== 1 || third.steps.length !== 1 || third.steps[0]?.code !== 'no lane room' || third.steps[0]?.way !== 'repair') return simWorldFailure(`expected repair after recheck: ${JSON.stringify(third.steps)}`);
    return { ok: true };
  },
}];
