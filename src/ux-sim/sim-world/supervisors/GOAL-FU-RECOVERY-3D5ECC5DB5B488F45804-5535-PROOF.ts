import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, heldWaitsWhy, submit, type Job } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import type { FlowRow } from '../../../kit/flow-step/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-3D5ECC5DB5B488F45804-5535-PROOF',
  title: 'Held land checks wait without false verdict repair',
  async run(ctx) {
    const now = Date.parse('2026-12-24T12:00:00Z');
    const kinds = loadJobKinds();
    const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => now);
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: '54897', head: 'a'.repeat(40) } }, now - 3600000).job;
    const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    let launches = 0;
    let row: FlowRow | null = null;
    for (let i = 0; i < 4; i++) {
      const at = now + i * 3600000;
      const dispatch = dispatchOnce(store, kinds, { nowMs: at, runnerHost: 'hq', alive: () => true, kill: () => {},
        launch: () => { launches++; return 42; }, room: () => [{ host: 'worker', free: 4 }], registryHosts: () => new Set(['worker']),
        held: j => heldWaitsWhy(j, kinds, new Set([54897])) });
      const queued = store.read(job.key);
      const reason = dispatch.waiting?.find(w => w.key === job.key)?.why;
      if (queued?.status !== 'queued' || launches !== 0 || dispatch.launched.length !== 0)
        return simWorldFailure(JSON.stringify({ queued, launches, launched: dispatch.launched }), 'land hold must keep the check queued and unlaunched');
      if (reason !== 'land hold on #54897: its check waits in its place')
        return simWorldFailure(String(reason), 'exact land-hold dispatch reason');
      const seen = lookAtVerdicts([queued], dispatch, lanes, row, policy, new Date(at));
      ctx.recorder.event('held-verdict', { reason, status: queued.status, held: seen.row.held, steps: seen.steps });
      if (seen.row.held?.['land hold on #54897: its check waits in its place'] !== 1 || seen.steps.length !== 0)
        return simWorldFailure(JSON.stringify(seen.steps), 'held verdict must not request repair or doctor');
      row = seen.row;
    }
    const stalled: Job = { ...job, key: 'stalled', params: { pr: '54898' }, status: 'queued' };
    const seen = lookAtVerdicts([stalled], { waiting: [{ key: 'stalled', kind: 'pregate-light', why: 'unexpected stalled verdict' }] }, lanes, null, policy, new Date(now));
    ctx.recorder.event('stalled-verdict', { steps: seen.steps });
    if (seen.steps.length !== 1 || seen.steps[0]?.way !== 'repair')
      return simWorldFailure(JSON.stringify(seen.steps), 'genuinely stalled verdict must escalate');
    const unread = lookAtVerdicts([stalled], null, lanes, null, policy, new Date(now));
    ctx.recorder.event('unread-verdict', { held: unread.row.held, steps: unread.steps });
    if (unread.row.held !== null || unread.steps.length !== 0)
      return simWorldFailure(JSON.stringify(unread), 'unread dispatch must remain unknown');
    return { ok: true };
  },
}];
