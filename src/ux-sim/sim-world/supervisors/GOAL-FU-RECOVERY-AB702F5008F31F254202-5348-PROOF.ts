import { join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-AB702F5008F31F254202-5348-PROOF',
  title: 'Busy spots are treated as server capacity waits',
  async run(ctx) {
    const start = Date.UTC(2026, 11, 23, 12);
    const store = liveDeskStore(join(ctx.universeRoot, 'desk'));
    const { job } = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: 'a'.repeat(40) } }, start);
    const why = 'room-0, spot-gcp-12231850-928b91e4 busy (2 slots), spot-gcp-12231858-2680da7e busy (2 slots), spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240819-369f7338 busy (2 slots)';
    // source: src/kit/gate-desk/verdict-wait.test.ts
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    const result = lookAtVerdicts([job], { waiting: [{ key: job.key, kind: job.kind, lane: 'pregate', why }] }, [], null, policy, new Date(start + 1200000));
    ctx.recorder.event('verdict.busy-spots', { steps: result.steps });
    const step = result.steps[0];
    if (result.steps.length !== 1 || step?.code !== 'no lane room' || step.way !== 'gate-room-request' || step.count !== 1 || step.why !== why)
      return { ok: false, reason: 'busy spots did not request room', diff: JSON.stringify(result.steps) };
    return { ok: true };
  },
}];
