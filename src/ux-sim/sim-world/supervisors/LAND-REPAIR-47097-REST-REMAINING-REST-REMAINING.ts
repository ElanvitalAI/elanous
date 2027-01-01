import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { createLiveReviewHold } from '../../../land-graph/review-hold.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { simWorldDevices } from './build-sim-device.js';
import { ask, inRoot, world } from './review-budget-stops-one-pr.js';
import { simWorldScenarios as delivered } from './LAND-REPAIR-47097-REST-REMAINING.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export { simWorldDevices };
const head = 'c'.repeat(40);
const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));

export const simWorldScenarios: readonly SimWorldScenario[] = delivered.map((scenario) => ({
  ...scenario,
  id: 'LAND-REPAIR-47097-REST-REMAINING-REST-REMAINING',
  title: 'The remaining repair keeps the capped review rule through landing',
  devices: ['TWO-TIER-CLOCK-POLICY'],
  async run(ctx) {
    const device = ctx.device<{ file: string }>('TWO-TIER-CLOCK-POLICY');
    const devicePolicy = loadRunTimeoutPolicy(device.file);
    if (devicePolicy.hqMax !== 2 || devicePolicy.defaultSec !== 300)
      return simWorldFailure(`Expected built supervisors device max 2 and timeout 300, observed ${JSON.stringify(devicePolicy)}`);
    const current = await inRoot(join(ctx.universeRoot, 'same-head-train'), async () => {
      const root = join(ctx.universeRoot, 'same-head-train'), pr = 58000 + ctx.seed;
      const fixture = world(root, pr);
      fixture.put('e'.repeat(40), '2026-01-03T00:00:00Z', { verdict: 'pass', mustFix: [], findings: [] });
      const refusal = await fixture.review();
      const gate = createLiveReviewHold({ stateRoot: root, configRoot: root, accept: () => true,
        postLand: () => true, carries: () => ({ same: false, unmeasured: false, reason: 'changed' }),
        repairPushMark: () => false, onPostCheck: () => {} });
      const files = ['src/agent-mission/review-loop.ts'];
      const job = { schema: 1, key: `pregate-${pr}`, kind: 'pregate-light', by: 'test', params: { pr: String(pr), head }, status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'host-a' };
      const payload = { head, focused: ['src/example.test.ts'], steps: [{ name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }], focusedRaw: '1 pass', changedTscRaw: '' };
      const pregate = runPregateLightJob(job, { stateRoot: root, seatState: root, timeoutMs: 1000, ratchet: null,
        ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 0, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(payload)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }) });
      const receipt = 'receiptPath' in pregate && pregate.receiptPath ? readPregateReceipt(dirname(pregate.receiptPath), { expectedPr: pr }) : null;
      if (refusal?.refusal !== 'r1-core-closed' || !receipt || receipt.head !== head || receipt.status !== 'LIGHT_PASS_NOT_FULL_GATE')
        return simWorldFailure(`Expected capped refusal and same-head GREEN pregate ${head}; observed ${JSON.stringify({ refusal, pregate, receipt })}`);
      const landed: string[] = [], admissions: unknown[] = [];
      const result = await runLandTrain([{ pr, head, files, changedLines: 1, priorRefusals: 0, receipt: receipt.dir, reviewCleared: true }], {
        now: () => Date.parse('2026-01-04T00:00:00Z'), main: async () => '9'.repeat(40),
        verifyReceipt: async car => {
          const admission = gate.admission(ask(car.pr, files, car.head), null, null);
          admissions.push({ head: car.head, admission });
          return admission.admit ? { head: car.head, receipt: receipt.dir, reviewRequired: false }
            : { why: `${admission.cls}: ${admission.why}`, ...(admission.cls === 'review-fail' ? { reviewFail: true as const } : {}) };
        },
        build: async (_main, cars) => ({ commit: 'd'.repeat(40), merged: [...cars], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'synthetic green' }),
        land: async car => { landed.push(car.head); return { landed: true, detail: 'synthetic landed' }; }, ledger: () => {},
      }, policy, { root: join(root, 'train') });
      ctx.recorder.event('land.same-head-pregate-train', { head, admissions, landed, sentBack: result.sentBack });
      if (!admissions.length || landed.length !== 1 || landed[0] !== receipt.head)
        return simWorldFailure(`Expected capped PASS admitted and pregate head ${receipt.head} landed once; observed ${JSON.stringify({ admissions, landed, sentBack: result.sentBack })}`);
      return { ok: true as const };
    });
    if (!current.ok) return current;
    return scenario.run(ctx);
  },
}));
