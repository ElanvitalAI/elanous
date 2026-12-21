import { MUST_47446 } from '../supervisors/GOAL-REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED-PROOF.js';
import { runTriageTick } from '../supervisors/review-fail-auto-classify.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED',
  title: 'Reviewer core must findings survive comment and log markers',
  async run(ctx) {
    // The supervisor fixture creates its fake review store and waiver ledger under tmpdir().
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = ctx.universeRoot;
    try {
      const tick = await runTriageTick([
        { pr: 47446, expect: 'repair', findings: [MUST_47446] },
        { pr: 99046, expect: 'repair', findings: ['[core scene=judge/audit] 실패 원인이 로그에서 사라진다.'] },
      ]);
      const observed = [47446, 99046].map(pr => {
        const gate = tick.admissionAfter.get(pr);
        const finding = tick.triaged.get(pr)?.[0];
        return [pr, tick.verdict.get(pr), finding?.cls, finding?.rule, gate?.admit ? 'admitted' : gate?.cls];
      });
      const expected = [
        [47446, 'repair', 'core', 'reviewer-core-label', 'review-fail'],
        [99046, 'repair', 'core', 'reviewer-core-label', 'review-fail'],
      ];
      const evidence = { observed, waived: tick.waived, waiverRows: tick.waiverRows };
      ctx.recorder.event('review.core-label-triage', evidence);
      if (tick.waiverRows !== 0 || tick.waived.length !== 0 || JSON.stringify(observed) !== JSON.stringify(expected)) {
        return simWorldFailure(JSON.stringify(evidence), 'Expected repair and review-fail for both core findings with zero waivers');
      }
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
    }
  },
}];
