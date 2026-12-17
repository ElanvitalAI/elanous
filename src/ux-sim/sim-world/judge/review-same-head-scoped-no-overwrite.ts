import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { persistReviewedResult } from '../../../agent-substrate/self-review-cli.js';
import { createLiveReviewHold } from '../../../land-graph/review-hold.js';
import { simWorldScenarios as landProof } from '../land/GOAL-REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE',
  title: 'Scoped reviews preserve open same-head Security4 failures across landing lanes',
  async run(ctx) {
    // Replay #46741 through green intake, shared train admission and the single-PR tick.
    const incident = await landProof[0]!.run(ctx);
    if (!incident.ok) return incident;

    // Invert the incident. Only the scoped review found the must, so a full FAIL cannot mask its loss.
    for (const scope of ['merge-resolution', 'delta', 'excerpt']) {
      const configRoot = join(ctx.universeRoot, scope);
      const head = '51e4897900000000000000000000000000000000';
      const canonicalResultPath = join(configRoot, 'review-results', 'pr-46741-51e489790000.json');
      const save = (verdict: string, reviewer: string, mustFix: string[]) => {
        const result = { pr: '46741', headCommit: head, currentHeadCommit: head, reviewed: true, stale: false,
          at: '2026-12-15T16:22:00Z', reviewer, model: reviewer, verdict, mustFix, shouldFix: [], securityFindings: [],
          findings: mustFix.map(text => ({ text, class: 'core' })), ...(verdict === 'pass' ? {} : { reviewScope: scope }) };
        return persistReviewedResult({ enriched: result, pinnedHead: head, pr: '46741', canonicalResultPath,
          normalized: { result, count: 0 }, lessonSignal: false });
      };
      await save('pass', 'full', []);
      const before = readFileSync(canonicalResultPath, 'utf8');
      await save('warn', 'first-look', []);
      const fail = await save('fail', 'authz-r1', ['Missing member token owner check']);
      const original = readFileSync(fail.path, 'utf8');
      const warn = await save('warn', 'second', []);
      const hold = createLiveReviewHold({ configRoot, stateRoot: join(configRoot, 'state'), accept: () => true,
        carries: () => ({ same: false, unmeasured: false, reason: 'distinct diff' }), postLand: () => true,
        nowIso: () => '2026-12-15T16:25:00Z' });
      const decision = hold.admission({ number: 46741, head, title: 'Member authorization', labels: [],
        files: ['src/auth/member-token-provider.ts'] }, null, null);
      ctx.recorder.event('review.repeat-scope', { scope, decision });
      const later = JSON.parse(readFileSync(warn.path, 'utf8'));
      if (fail.path === warn.path || readFileSync(fail.path, 'utf8') !== original || later.reviewScope !== scope
        || later.verdict !== 'warn' || readFileSync(canonicalResultPath, 'utf8') !== before
        || decision.admit || decision.cls !== 'review-fail' || !decision.why.includes('authz-r1')
        || !decision.why.includes('Missing member token owner check')) {
        return { ok: false, reason: 'Repeated scope lost the open must or its attribution', diff: JSON.stringify({ scope, decision }) };
      }
    }
    return { ok: true };
  },
}];
