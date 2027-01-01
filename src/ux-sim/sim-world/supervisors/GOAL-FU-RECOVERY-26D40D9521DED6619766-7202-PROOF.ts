import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts, serverWait } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-26D40D9521DED6619766-7202-PROOF',
  title: 'Recorded held verdict follows capacity recovery',
  async run(ctx) {
    const now = Date.parse('2026-12-23T12:00:00Z');
    const store = fileDeskStore(ctx.universeRoot, () => now);
    const kinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
    // source: #63689
    submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '12', head: 'a'.repeat(40), merged: 'true' } }, now - 1200000);
    const jobs = store.open();
    if (!jobs || jobs.length !== 1) return simWorldFailure('desk job unavailable');
    const reason = 'room-0, avoided, spot draining, spot-aws-12252229-7f04fe8f busy (2 slots), spot-gcp-12231750-f76be89c busy (2 slots), spot-gcp-12231803-ad029f8b busy (2 slots), spot-gcp-12231850-928b91e4 busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots)';
    const dispatch = { waiting: [{ key: jobs[0]!.key, kind: jobs[0]!.kind, why: reason }] };
    const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
    // source: #63689
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    const first = lookAtVerdicts(jobs, dispatch, lanes, null, policy, new Date(now));
    const judged = first.steps[0] && lookAtVerdicts(jobs, dispatch, lanes, withAct(first.row, first.steps[0]), policy, new Date(now + 1800000));
    const second = judged && lookAtVerdicts(jobs, dispatch, lanes, judged.row, policy, new Date(now + 1800001));
    const judgedAgain = second?.steps[0] && lookAtVerdicts(jobs, dispatch, lanes, withAct(second.row, second.steps[0]), policy, new Date(now + 3600001));
    const third = judgedAgain && lookAtVerdicts(jobs, dispatch, lanes, judgedAgain.row, policy, new Date(now + 3600002));
    const wait = third && serverWait(third.row, third.steps, new Date(now + 3600002));
    ctx.recorder.event('held-verdict', { first, second, third, wait });
    if (first.steps[0]?.code !== 'no lane room' || first.steps[0]?.way !== 'gate-room-request' || first.steps[0]?.why !== reason || judged?.undo.length !== 1 || second?.steps[0]?.way !== 'closed-hosts-recheck' || second.steps[0]?.code !== 'no lane room' || judgedAgain?.undo.length !== 1 || third?.steps[0]?.way !== 'repair' || third.steps[0]?.code !== 'no lane room' || !wait?.line.startsWith('1 checks wait for a server since 2026-12-23T11:40Z (80 min): room-0, avoided, spot draining'))
      return simWorldFailure('recorded held verdict did not follow capacity recovery', JSON.stringify({ first, second, third, wait }));
    return { ok: true };
  },
}];
