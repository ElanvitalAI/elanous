import { fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { readFileSync } from 'node:fs';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-C3B30A0B9B0A88DCBB2F-5174-PROOF',
  title: 'A busy spot host is a capacity wait, not a verdict failure',
  async run(ctx) {
    const start = Date.parse('2026-12-23T12:00:00Z');
    const store = fileDeskStore(ctx.universeRoot, () => start);
    const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
    const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: 'a'.repeat(40), head_move_not_measured: '1' } }, start);
    const why = 'room-0, spot-gcp-12240819-369f7338 busy (2 slots)';
    const dispatch = { waiting: [{ key: job.key, kind: 'pregate-light', lane: 'pregate', why }] };
    // source: #63689 — flow policy used by the gate verdict path.
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    const lanes = [{ lane: 'pregate', roomZero: {} }];
    const first = lookAtVerdicts(store.open(), dispatch, lanes, null, policy, new Date('2026-12-23T12:20:00Z'));
    const firstStep = first.steps[0];
    if (!firstStep || firstStep.code !== 'no lane room' || firstStep.way !== 'gate-room-request' || firstStep.count !== 1 || firstStep.why !== why) {
      ctx.recorder.event('busy-verdict', { first });
      return simWorldFailure(`busy host was not a capacity wait: ${JSON.stringify(first)}`);
    }
    const settled = lookAtVerdicts(store.open(), dispatch, lanes, withAct(first.row, firstStep), policy, new Date('2026-12-23T12:50:00Z'));
    const second = lookAtVerdicts(store.open(), dispatch, lanes, settled.row, policy, new Date('2026-12-23T12:50:00.001Z'));
    const unread = lookAtVerdicts(store.open(), null, lanes, null, policy, new Date('2026-12-23T12:20:00Z'));
    const broken = lookAtVerdicts(store.open(), { waiting: [{ ...dispatch.waiting[0]!, why: `${why}, unexpected error` }] }, lanes, null, policy, new Date('2026-12-23T12:20:00Z'));
    ctx.recorder.event('busy-verdict', { first, settled, second, unread, broken });
    if (settled.undo.length !== 1 || second.steps[0]?.code !== 'no lane room' || second.steps[0]?.way !== 'closed-hosts-recheck' || unread.row.held !== null || unread.steps.length !== 0 || broken.steps[0]?.way !== 'repair')
      return simWorldFailure('recheck, unread, or unrelated-error verdict mismatch');
    return { ok: true };
  },
}];
