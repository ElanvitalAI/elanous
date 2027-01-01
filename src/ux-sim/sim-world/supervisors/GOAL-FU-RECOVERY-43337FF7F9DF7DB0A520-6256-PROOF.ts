import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts, serverWait } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-43337FF7F9DF7DB0A520-6256-PROOF',
  title: 'Busy spot hosts hold gate verdicts without opening repairs',
  async run(ctx) {
    const now = Date.parse('2026-12-23T12:00:00Z');
    const store = fileDeskStore(ctx.universeRoot, () => now);
    const kinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
    // source: #63689 — a twenty-minute hold reaches the first verdict.
    submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '12', head: 'a'.repeat(40), merged: 'true' } }, now - 1200000);
    const jobs = store.open();
    if (!jobs || jobs.length !== 1) return simWorldFailure('expected one queued job');
    const dispatch = { waiting: [{ key: jobs[0]!.key, kind: jobs[0]!.kind, lane: 'pregate', why: 'avoided, room-0, cheap check running, spot draining, spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots)' }] };
    const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
    // source: graphs/policies/job-kinds.yaml; test timings follow the existing gate verdict simulation.
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    const first = lookAtVerdicts(jobs, dispatch, lanes, null, policy, new Date(now));
    const step = first.steps[0];
    const actual = [first.row.held, first.steps.length, step?.code, step?.way, step?.why];
    const expected = [{ 'no lane room': 1 }, 1, 'no lane room', 'gate-room-request', 'avoided, room-0, cheap check running, spot draining, spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots) (pregate:overloaded=3)'];
    ctx.recorder.event('first-verdict', { actual });
    if (JSON.stringify(actual) !== JSON.stringify(expected) || !step) return simWorldFailure(`first verdict: ${JSON.stringify(actual)}`);
    const settled = lookAtVerdicts(jobs, dispatch, lanes, withAct(first.row, step), policy, new Date(now + 1800000));
    const second = lookAtVerdicts(jobs, dispatch, lanes, settled.row, policy, new Date(now + 1800001));
    const step2 = second.steps[0];
    if (settled.undo.length !== 1 || second.steps.length !== 1 || step2?.code !== 'no lane room' || step2.way !== 'closed-hosts-recheck') return simWorldFailure(`host recheck: ${JSON.stringify(second.steps)}`);
    const settledAgain = lookAtVerdicts(jobs, dispatch, lanes, withAct(second.row, step2), policy, new Date(now + 3600001));
    const third = lookAtVerdicts(jobs, dispatch, lanes, settledAgain.row, policy, new Date(now + 3600002));
    const notification = serverWait(third.row, third.steps, new Date(now + 3600002));
    const unread = lookAtVerdicts(jobs, null, lanes, null, policy, new Date(now));
    ctx.recorder.event('held-verdict', { recheck: second.steps, final: third.steps, notification, unread: unread.row.held });
    if (settledAgain.undo.length !== 1 || third.steps.length !== 1 || third.steps[0]?.code !== 'no lane room' || third.steps[0]?.way !== 'repair' || notification?.key !== 'checks-wait-for-a-server:2026-12-23T11:40' || notification.line !== '1 checks wait for a server since 2026-12-23T11:40Z (80 min): avoided, room-0, cheap check running, spot draining, spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots) (pregate:overloaded=3)' || unread.row.held !== null) return simWorldFailure(`held verdict or unread: ${JSON.stringify({ third: third.steps, notification, held: unread.row.held })}`);
    return { ok: true };
  },
}];
