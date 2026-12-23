import { failedRunReason } from '../../../graph-runner/failure-reason.js';
import type { SimWorldScenario } from '../types.js';

const DRILL = 'drill';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-51129-2',
  title: 'A failed drill output without why preserves no-reason in failedRunReason',
  async run() {
    const reason = failedRunReason(
      [{ nodeId: DRILL, ok: true, output: { outcome: 'fail', lines: ['PASS S1', 'FAIL E4 guardian tick frozen'] } }],
      'failed',
    );
    const expected = 'no-reason: node drill routed to failed (outcome fail) without a reason';
    if (reason !== expected) {
      return { ok: false, diff: `expected «${expected}», got «${reason}»` };
    }
    return { ok: true };
  },
}];
