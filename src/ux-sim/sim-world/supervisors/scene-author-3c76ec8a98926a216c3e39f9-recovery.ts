import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts, verdictHolds } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import type { SimWorldScenario } from '../types.js';

// The capacity-wait regression and its policy timings are documented by #61164.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-3C76EC8A98926A216C3E39F9-RECOVERY',
  title: 'A capacity wait requests room, rechecks hosts, and preserves non-capacity errors',
  async run(ctx) {
    const now = new Date('2026-12-23T12:00:00Z');
    const store = fileDeskStore(ctx.universeRoot, () => +now);
    const kinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
    // source: #61164
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '12', head: 'a'.repeat(40), merged: 'true' } }, +now - policy.lateMs);
    const dispatch = dispatchOnce(store, kinds, { nowMs: +now, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => { throw new Error('no room to launch'); }, room: () => [{ host: 'full-host', free: 0, tags: [] }], registryHosts: () => new Set(['full-host']) });
    const jobs = store.open();
    assert.ok(jobs);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0]?.status, 'queued');
    assert.equal(verdictHolds(jobs, dispatch, [])?.[0]?.code, 'no lane room');
    assert.equal(verdictHolds(null, dispatch, []), null);
    const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
    const why = 'avoided, room-0, cheap check running, spot draining, host-a busy (2 slots)';
    const waiting = { waiting: [{ key: jobs[0]!.key, kind: 'pregate-light', lane: 'pregate', why }] };
    const first = lookAtVerdicts(jobs, waiting, lanes, null, policy, now);
    assert.equal(first.steps[0]?.code, 'no lane room');
    assert.equal(first.steps[0]?.way, 'gate-room-request');
    assert.equal(first.steps[0]?.why, 'avoided, room-0, cheap check running, spot draining, host-a busy (2 slots) (pregate:overloaded=3)');
    const later = new Date(+now + policy.settleMs);
    const judged = lookAtVerdicts(jobs, waiting, lanes, withAct(first.row, first.steps[0]!), policy, later);
    assert.equal(judged.undo.length, 1);
    const second = lookAtVerdicts(jobs, waiting, lanes, judged.row, policy, later);
    assert.equal(second.steps[0]?.way, 'closed-hosts-recheck');
    const error = { waiting: [{ ...waiting.waiting[0]!, why: 'unexpected error, room-0' }] };
    assert.equal(lookAtVerdicts(jobs, error, lanes, null, policy, now).steps[0]?.way, 'repair');
    ctx.recorder.event('recovery-capacity', { dispatch: dispatch.waiting, first: first.steps, second: second.steps });
    return { ok: true };
  },
}];
