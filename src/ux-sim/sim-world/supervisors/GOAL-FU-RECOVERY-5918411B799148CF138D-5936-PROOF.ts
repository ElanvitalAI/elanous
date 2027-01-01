import { join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as deskScenarios } from './gate-body-end-to-verdict.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-5918411B799148CF138D-5936-PROOF',
  title: 'A busy draining spot keeps the verdict held as capacity',
  async run(ctx) {
    const start = Date.parse('2026-12-23T12:00:00Z');
    const store = liveDeskStore(join(ctx.universeRoot, 'desk'));
    const { job } = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: 'a'.repeat(40) } }, start);
    const why = 'avoided, cheap check running, room-0, spot draining, spot-gcp-12240339-c86b76f4 busy (2 slots)';
    const dispatch = { waiting: [{ key: job.key, kind: job.kind, lane: 'pregate', why }] };
    // source: #63689; synthetic policy for deterministic observation after submission.
    const policy = { lateMs: 0, settleMs: 1800000, restMs: 21600000, windowMs: 86400000, idsMax: 10, repairsMax: 2 };
    const now = new Date('2026-12-23T12:20:00Z');
    const seen = lookAtVerdicts([job], dispatch, [], null, policy, now);
    const unknown = lookAtVerdicts([job], { waiting: [] }, [], seen.row, policy, now);
    const broken = lookAtVerdicts([job], { waiting: [{ ...dispatch.waiting[0]!, why: `${why}, database corrupted` }] }, [], null, policy, now);
    ctx.recorder.event('gate-verdict-capacity', { seen, unknown, broken });
    if (JSON.stringify(seen.row.held) !== '{"no lane room":1}' || seen.steps[0]?.code !== 'no lane room' || seen.steps[0]?.way !== 'gate-room-request' || seen.steps[0]?.why !== why || seen.steps[0]?.count !== 1 || seen.row.value !== 20)
      return simWorldFailure(JSON.stringify(seen), 'The observed capacity wait must remain held as no lane room');
    if (unknown.row.held !== null || unknown.steps.length !== 0 || broken.steps[0]?.code !== `${why}, database corrupted` || broken.steps[0]?.way !== 'repair')
      return simWorldFailure(JSON.stringify({ unknown, broken }), 'Unknown dispatch and unrelated errors must not become capacity');
    // Exercise the production desk runner through its existing isolated end-to-end fixture too.
    const desk = await deskScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'runner') });
    ctx.recorder.event('gate-desk-runner', { result: desk });
    if (!desk.ok) return simWorldFailure(JSON.stringify(desk), 'The gate desk runner must notify once and not open a capacity repair');
    return { ok: true };
  },
}];
