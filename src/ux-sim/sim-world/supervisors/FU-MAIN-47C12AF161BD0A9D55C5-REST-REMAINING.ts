import {
  assessDeltaReview,
  deltaReviewIntent,
  edgeTextOf,
  type SavedReviewForDelta,
} from '../../../agent-substrate/self-review-cli.js';
import type { ReviewResult } from '../../../agent-substrate/pr-reviewer.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MUST = '`src/kit/review-mix/live.ts:34` treats delta-assessment-incomplete as a reviewer failure';
const MUST2 = '`src/kit/review-loop/index.ts:309` retry classifier misses the `refused:` prefix';

function makeBase(mustFix: string[], extra: Partial<SavedReviewForDelta> = {}): SavedReviewForDelta {
  return {
    file: 'sim',
    headCommit: 'a'.repeat(40),
    mustFix,
    reviewInputChars: 3000,
    reviewDurationMs: 3000,
    result: { findings: [] },
    ...extra,
  };
}

function makeAnswer(mustFix: string[], requirements: string[]): ReviewResult {
  return {
    verdict: mustFix.length ? 'fail' : 'pass',
    reviewed: true,
    mustFix,
    shouldFix: [],
    requirements,
  } as unknown as ReviewResult;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-47C12AF161BD0A9D55C5-REST-REMAINING',
  title: 'Delta review prior EDGE moves out of musts while security-4 prior stays open',
  async run(ctx) {
    const rows = [
      'DELTA-FINDING 1: EDGE | `src/kit/review-mix/live.ts:34` only when two processes start at once',
      'DELTA-FINDING 2: FIXED',
    ];
    const nonSecurityBase = makeBase([MUST, MUST2], { security: [false, false] });
    const intent = deltaReviewIntent(nonSecurityBase, true);
    if (!intent.includes('`EDGE | <근거>`(고쳐짐 아님')) {
      return simWorldFailure('deltaReviewIntent missing EDGE instruction', 'C1 failed');
    }

    const edgeAssessment = assessDeltaReview(makeAnswer([], rows), nonSecurityBase, true);
    if (!edgeAssessment.valid || edgeAssessment.mustFix.length !== 0) {
      return simWorldFailure('Non-security EDGE prior did not clear mustFix', 'C1 failed');
    }
    const d0 = edgeAssessment.deltaFindings[0];
    const d1 = edgeAssessment.deltaFindings[1];
    if (d0?.finding !== MUST || d0?.status !== 'edge' || d1?.finding !== MUST2 || d1?.status !== 'fixed') {
      return simWorldFailure('Unexpected deltaFindings statuses for EDGE + FIXED', 'C1 failed');
    }

    const securityBase = makeBase([MUST, MUST2], { security: [true, false] });
    const securityAssessment = assessDeltaReview(makeAnswer([], rows), securityBase, true);
    if (!securityAssessment.valid || securityAssessment.mustFix.length !== 1) {
      return simWorldFailure('Security-4 prior must stay open in mustFix', 'C1 failed');
    }
    if (securityAssessment.deltaFindings[0]?.status !== 'open' || securityAssessment.deltaFindings[1]?.status !== 'fixed') {
      return simWorldFailure('Security-4 prior status was not kept open', 'C1 failed');
    }

    if (edgeTextOf({ finding: MUST, evidence: '새 기능 미완: not wired' }) !== `새 기능 미완: ${MUST}`) {
      return simWorldFailure('edgeTextOf prefix mismatch for 새 기능 미완', 'E1 failed');
    }
    if (edgeTextOf({ finding: MUST, evidence: 'rare' }) !== MUST) {
      return simWorldFailure('edgeTextOf should return plain finding for rare', 'E1 failed');
    }

    const bareEdge = assessDeltaReview(makeAnswer([], ['DELTA-FINDING 1: EDGE']), makeBase([MUST]), true);
    if (bareEdge.valid) {
      return simWorldFailure('Bare EDGE without evidence must be invalid', 'E1 failed');
    }

    ctx.recorder.event('delta-resolve-prior.s3b-verified', {
      edgeStatus: d0.status,
      securityOpenCount: securityAssessment.mustFix.length,
    });
    return { ok: true };
  },
}];
