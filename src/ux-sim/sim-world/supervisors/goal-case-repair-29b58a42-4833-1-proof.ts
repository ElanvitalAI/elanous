import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Job } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-29B58A42-4833-1-PROOF',
  title: 'Room zero waits request capacity before repair',
  async run(ctx) {
    const now = new Date('2026-12-24T12:00:00Z');
    const jobs: Job[] = ['a', 'b'].map(key => ({ schema: 1, key, kind: 'pregate-light', by: 'sim', params: {}, status: 'queued', attempt: 1, submittedAt: '2026-12-24T11:40:00Z', queuedAt: '2026-12-24T11:40:00Z', updatedAt: '2026-12-24T11:40:00Z' }));
    const file = join(ctx.universeRoot, 'room-zero-jobs.json');
    writeFileSync(file, JSON.stringify(jobs));
    const queued = JSON.parse(readFileSync(file, 'utf8')) as Job[];
    const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    for (const [why, evidence] of [['room-0', 'room-0 (pregate:overloaded=3)'], ['room-0, host-a busy (4 slots), host-b seats unread', 'room-0, host-a busy (4 slots), host-b seats unread (pregate:overloaded=3)']]) {
      const dispatch = { waiting: queued.map(j => ({ key: j.key, kind: j.kind, why: why! })) };
      const first = lookAtVerdicts(queued, dispatch, lanes, null, policy, now);
      ctx.recorder.event('first-verdict', { why, steps: first.steps });
      const step = first.steps[0];
      if (step?.code !== 'no lane room' || step.way !== 'gate-room-request' || step.count !== 2 || step.why !== evidence)
        return simWorldFailure(JSON.stringify(first.steps), 'room-0 must retain evidence and request room');
      const later = new Date(+now + 1800000);
      const judged = lookAtVerdicts(queued, dispatch, lanes, withAct(first.row, step), policy, later);
      const second = lookAtVerdicts(queued, dispatch, lanes, judged.row, policy, later);
      const next = second.steps[0];
      if (next?.way !== 'closed-hosts-recheck') return simWorldFailure(JSON.stringify(second.steps), 'closed hosts recheck must be second');
      const end = new Date(+later + 1800000);
      const judgedAgain = lookAtVerdicts(queued, dispatch, lanes, withAct(second.row, next), policy, end);
      const third = lookAtVerdicts(queued, dispatch, lanes, judgedAgain.row, policy, end);
      if (third.steps[0]?.way !== 'repair') return simWorldFailure(JSON.stringify(third.steps), 'repair must follow both steps');
    }
    const unread = lookAtVerdicts(queued, { waiting: [] }, lanes, null, policy, now);
    const unrelated = lookAtVerdicts(queued, { waiting: queued.map(j => ({ key: j.key, kind: j.kind, why: 'room-01' })) }, lanes, null, policy, now);
    if (unread.row.held !== null || unread.steps.length !== 0 || unrelated.steps[0]?.code !== 'room-01' || unrelated.steps[0]?.way !== 'repair')
      return simWorldFailure(JSON.stringify({ unread: unread.row.held, steps: unrelated.steps }), 'unread and unrelated waits stay distinct');
    return { ok: true };
  },
}];
