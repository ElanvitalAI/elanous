import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { heldWaitsWhy, type Job } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import type { FlowRow } from '../../../kit/flow-step/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-A1A7A5ED4E74205E231A-5488-PROOF',
  title: 'Held checks wait without repair while actionable waits advance',
  async run(ctx) {
    const now = new Date('2026-12-24T12:00:00Z');
    const job: Job = { schema:  1, key: 'held', kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: '54850' }, status: 'queued', attempt: 1, submittedAt: '2026-12-24T11:00:00Z', queuedAt: '2026-12-24T11:00:00Z', updatedAt: '2026-12-24T11:00:00Z' };
    const file = join(ctx.universeRoot, 'queued-check.json');
    writeFileSync(file, JSON.stringify(job));
    const queued = JSON.parse(readFileSync(file, 'utf8')) as Job;
    const why = heldWaitsWhy(queued, loadJobKinds(), new Set([54850]));
    const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
    // source: #60934
    const p = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    if (why !== 'land hold on #54850: its check waits in its place') return simWorldFailure(String(why), 'held dispatch reason');
    const dispatch = { waiting: [{ key: queued.key, kind: queued.kind, why }] };
    let row: FlowRow | null = null;
    // source: #60934
    for (let i = 0; i < 4; i++) {
      const seen = lookAtVerdicts([queued], dispatch, lanes, row, p, new Date(+now + i * 3600000));
      ctx.recorder.event('held-verdict', { held: seen.row.held, steps: seen.steps });
      if (seen.row.held?.['land hold on #54850: its check waits in its place'] !== 1 || seen.steps.length !== 0)
        return simWorldFailure(JSON.stringify(seen.steps), 'intentional land hold must stay visible without a step');
      row = seen.row;
    }
    const capacity: Job = { ...queued, key: 'capacity', params: { pr: '54851' } };
    const mixed = lookAtVerdicts([queued, capacity], { waiting: [...dispatch.waiting, { key: 'capacity', kind: capacity.kind, why: 'lane cap' }] }, lanes, row, p, now);
    const unread = lookAtVerdicts([queued], { waiting: [] }, lanes, row, p, now);
    const unknown = lookAtVerdicts([queued], { waiting: [{ ...dispatch.waiting[0]!, why: 'land hold on #54850: unexpected error' }] }, lanes, null, p, now);
    ctx.recorder.event('other-waits', { mixed: mixed.steps, unread: unread.row.held, unknown: unknown.steps });
    if (mixed.steps.length !== 1 || mixed.steps[0]?.way !== 'gate-room-request' || unread.row.held !== null || unread.steps.length !== 0 || unknown.steps[0]?.way !== 'repair')
      return simWorldFailure(JSON.stringify({ mixed: mixed.steps, unread: unread.row.held, unknown: unknown.steps }), 'actionable and unread waits');
    return { ok: true };
  },
}];
