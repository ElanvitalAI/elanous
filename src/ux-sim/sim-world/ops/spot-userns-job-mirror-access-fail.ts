import { evidenceHostOrder } from '../../../cli/release-checklist-read-cli.js';
import { isInfraOutcome } from '../../../kit/gate-desk/index.js';
import { e4NoReceiptWhy } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

/** SPOT-USERNS-JOB-MIRROR-ACCESS-FAIL (12-17 12:2x–13:0x live): 16 of 85 userns e4 jobs failed «등록 시험 호스트 어디에도 닿지
 *  않았다 — aws2(push-failed rc=128 …) · minih(busy) · msb1(busy)». The desk had picked a capability:userns spot from the world
 *  registry; the evidence door dropped it (not in the nexus host registry) and ran down the nexus list instead. And «no host
 *  reached» failed the job as a red E4 — nothing was measured, so it is an infra outcome the desk re-queues elsewhere. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-USERNS-JOB-MIRROR-ACCESS-FAIL',
  title: 'The desk-picked spot runs the e4 first, and «no test host reached» re-queues as infra',
  async run(ctx) {
    const registry = [{ key: 'aws2', host: 'aws2' }, { key: 'minih', host: 'minih' }, { key: 'msb1', host: 'msb1', aliases: ['MacStudioB1'] }, { key: 'mshq', host: 'mshq' }];
    const listed = ['aws2', 'minih', 'msb1'];
    const out = '❌ 등록 시험 호스트 어디에도 닿지 않았다 — 실행·기록·근거 0: aws2(push-failed rc=128: Please make sure you have the correct access rights | and the repository exists.) · minih(busy (4 slots))';
    const observed = {
      spotFirst: evidenceHostOrder(listed, 'spot-aws-sim-1', registry, ['mshq', 'seat']).join(','),
      registeredAlias: evidenceHostOrder(listed, 'MacStudioB1', registry, ['mshq']).join(','),
      hqRefused: evidenceHostOrder(listed, 'mshq', registry, ['mshq']).join(','),
      unsafeRefused: evidenceHostOrder(listed, 'x;rm -rf', registry, ['mshq']).join(','),
      noHostInfra: isInfraOutcome({ status: 'failed', result: { rc: null, why: e4NoReceiptWhy(out, 1) } }),
      otherNoReceiptNotInfra: isInfraOutcome({ status: 'failed', result: { rc: null, why: e4NoReceiptWhy('TypeError: boom', 1) } }),
    };
    ctx.recorder.event('e4-host-order', observed);
    const expected = { spotFirst: 'spot-aws-sim-1,aws2,minih,msb1', registeredAlias: 'msb1,aws2,minih', hqRefused: 'aws2,minih,msb1', unsafeRefused: 'aws2,minih,msb1',
      noHostInfra: true, otherNoReceiptNotInfra: false };
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
