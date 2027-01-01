import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts, type RoomReason } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function exerciseHostWait(root: string) {
  const now = Date.parse('2026-12-23T12:00:00Z');
  const store = fileDeskStore(root, () => now);
  const kinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
  const busy = submit(store, kinds, { kind: 'cheap-check', by: 'test', params: { pr: '1', head: 'a'.repeat(40), main: 'b'.repeat(40) } }, now - 60000).job;
  store.write({ ...busy, status: 'running', host: 'busy', startedAt: new Date(now - 60000).toISOString(), runner: { host: 'test', pid: null } });
  const held = submit(store, kinds, { kind: 'pregate-light', by: 'test', params: { pr: '2', head: 'c'.repeat(40), avoid_hosts: 'avoid', head_move_not_measured: '1' } }, now - 1200000).job;
  const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => { throw new Error('must not launch'); },
    room: () => [{ host: 'avoid', free: 2, slotCap: 2 }, { host: 'busy', free: 2, slotCap: 2 }, { host: 'full', free: 0, slotCap: 2 }], registryHosts: () => new Set(['avoid', 'busy', 'full']) });
  const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
  const lanes: readonly RoomReason[] = [{ lane: 'pregate', roomZero: { overloaded: 3 } }, { lane: 'other', roomZero: { unrelated: 99 } }];
  const jobs = store.open();
  const result = lookAtVerdicts(jobs, report, lanes, null, policy, new Date(now));
  const settled = result.steps[0] ? lookAtVerdicts(jobs, report, lanes, withAct(result.row, result.steps[0]), policy, new Date(now + 1800000)) : null;
  const recheck = settled ? lookAtVerdicts(jobs, report, lanes, settled.row, policy, new Date(now + 1800001)) : null;
  return { report, held: store.read(held.key), result, recheck };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-D8BF98DF-4825-1-PROOF', title: 'Waiting verdicts preserve per-host capacity evidence',
  async run(ctx) {
    const result = exerciseHostWait(ctx.universeRoot);
    ctx.recorder.event('held', result);
    const step = result.result.steps[0];
    if (!step?.why.includes('avoid: avoided') || !step.why.includes('busy: cheap check running') || !step.why.includes('full: room-0'))
      return simWorldFailure(`missing per-host reasons: ${JSON.stringify(result.report.waiting)}`);
    if (!step.why.includes('pregate:overloaded=3') || step.why.includes('unrelated'))
      return simWorldFailure(`incorrect lane capacity evidence: ${step.why}`);
    if (step.code !== 'no lane room' || step.way !== 'gate-room-request' || result.recheck?.steps[0]?.way !== 'closed-hosts-recheck' || result.held?.status !== 'queued')
      return simWorldFailure(`incorrect wait or dispatch: ${JSON.stringify(result)}`);
    return { ok: true };
  },
}];
