// Partial evidence: an unreadable FAIL cannot be silently waived by the real waiver graph.
import assert from 'node:assert/strict';
import { runTriageTick } from '../supervisors/review-fail-auto-classify.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HANDS-OFF-RULING-BY-A-SECOND-BRAIN',
  title: 'An unreadable failed review cannot be automatically waived',
  async run(ctx) {
    const result = await runTriageTick([{ pr: 45651, expect: 'repair', findings: ['PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).'] }], { root: ctx.universeRoot });
    assert.deepEqual(result.waived, [], 'unreadable FAIL must not receive a waiver');
    assert.equal(result.verdict.get(45651), 'repair');
    assert.deepEqual(result.repair.map(row => row.pr), [45651]);
    assert.equal(result.admissionAfter.get(45651)?.admit, false);
    ctx.recorder.event('unparsed-review-held', { pr: 45651 });
    return { ok: true };
  },
}];
