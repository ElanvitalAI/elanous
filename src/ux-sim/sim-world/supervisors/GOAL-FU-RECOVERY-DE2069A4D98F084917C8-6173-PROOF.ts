import { fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import { readFileSync } from 'node:fs';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-DE2069A4D98F084917C8-6173-PROOF',
  title: 'The reported held verdict is classified as a capacity wait',
  async run(ctx) {
    const now = Date.parse('2026-12-23T12:20:00Z');
    const store = fileDeskStore(ctx.universeRoot, () => now);
    const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
    // source: #63689
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: 'a'.repeat(40) } }, now - 20 * 60_000).job;
    const why = 'avoided, room-0, spot draining, spot-gcp-12240339-c86b76f4 busy (2 slots), spot-gcp-12241738-31b273a2 busy (2 slots)';
    const report = { waiting: [{ key: job.key, kind: job.kind, lane: 'pregate', why }] };
    // source: #63689
    const policy = { lateMs: 20 * 60_000, settleMs: 30 * 60_000, restMs: 360 * 60_000, idsMax: 200, repairsMax: 2, windowMs: 60 * 60_000 };
    const seen = lookAtVerdicts(store.open(), report, [], null, policy, new Date(now));
    ctx.recorder.event('verdict.reported-wait', { report, seen });
    const step = seen.steps[0];
    if (seen.row.held?.['no lane room'] !== 1 || seen.steps.length !== 1 || step?.code !== 'no lane room' || step.way !== 'gate-room-request' || step.count !== 1 || step.why !== why)
      return simWorldFailure(`reported capacity wait was not routed to a room request: ${JSON.stringify(seen)}`);
    const broken = lookAtVerdicts(store.open(), { waiting: [{ ...report.waiting[0]!, why: `${why}, unexpected error` }] }, [], null, policy, new Date(now));
    ctx.recorder.event('verdict.unexpected-error', broken);
    if (broken.steps[0]?.code !== `${why}, unexpected error` || broken.steps[0]?.way !== 'repair')
      return simWorldFailure(`unexpected errors must not be classified as capacity: ${JSON.stringify(broken)}`);
    return { ok: true };
  },
}];
