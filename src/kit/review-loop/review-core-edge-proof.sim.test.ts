import { expect, test } from 'bun:test';
import { parseReviewResult } from '../../agent-substrate/pr-reviewer.js';
import { loadSimEvidencePolicy, type SimSummaryIn } from '../requirement-judge/sim-evidence.js';
import { reviewSettledOn } from '../../land-graph/train/review-dispatch.js';
import { loadReviewStagePolicy, memoryReviewLedgerStore, projectReviewLedger, recordReviewResult } from '../stage-ledger/review.js';
import { triageReview } from './index.js';
import { addsRecipeScene, edgeRecipes, reviewScenePass, type ReviewFinding } from './proof.js';

const cases = [
  // 출처: #43182 same-head Terra FAIL: detached process coverage and PID reuse.
  [43182, 'relay-detached-child', 'Exercise child cleanup after a detached child exits and its PID is reused.'],
  // 출처: #43204 r7 triage M1: watchdog child stalled in synchronous work.
  [43204, 'watchdog-stalled-child', 'Exercise a stalled child when the detached reaper cannot start.'],
  // 출처: #43636 review-over-strict: test strength and compression timing.
  [43636, 'decide-cache-refresh', 'Exercise a tick at the cache compaction boundary.'],
  // 출처: #43678 review-over-strict: marker refresh at the live capacity boundary.
  [43678, 'live-capacity-refresh', 'Exercise a capacity change during decide.'],
  // 출처: #43684 review-over-strict: catch scope around the provenance check.
  [43684, 'provenance-read-failure', 'Exercise the provenance check when history is unavailable.'],
] as const;

const head = 'a'.repeat(40);
const policy = loadSimEvidencePolicy();
function receipt(pr: number, scene: string, sourceHead = head): SimSummaryIn {
  return {
    runId: `${pr}-${sourceHead.slice(0, 12)}-${scene}`,
    summary: { sourceHead, scenarios: Array.from({ length: policy.minSeeds }, (_, seed) => policy.engines.map(engine => ({
      scenario: scene, seed, engine: engine as 'graph' | 'legacy', world: 'land' as const,
      verdict: 'pass' as const, expected: 'green' as const, actual: 'pass' as const, diffFirstLine: null, observedReason: null, dir: '', wallMs: 0,
    }))).flat() },
  };
}

test.each(cases)('PR #%i closes the edge scene in its first review', (pr, scene, finding) => {
  const before = { verdict: 'FAIL', reviewer: 'terra', security: [], mustFix: [finding], shouldFix: [] };
  expect(triageReview(before).rejected.map(f => f.text)).toEqual([finding]);
  const findings: ReviewFinding[] = [{ text: finding, class: 'edge', scene }];
  const after = { ...before, findings, edgeRecipes: edgeRecipes(findings, 'OP'),
    coreClear: true as const, securityClear: true as const };
  const store = memoryReviewLedgerStore();
  const io = { store, policy: loadReviewStagePolicy().policy! };
  const row = { pr, head, reviewer: 'terra', reviewed: true, actor: 'REVIEW-LOOP', via: 'review-loop' as const,
    verdict: 'fail', must: [finding], securityFindings: [] };
  expect(recordReviewResult(io, row).ok).toBe(true);
  expect(reviewSettledOn(projectReviewLedger(store.rows), pr, head)).toBe(false);
  expect(recordReviewResult(io, { ...row, ...after }).ok).toBe(true);
  expect(reviewSettledOn(projectReviewLedger(store.rows), pr, head)).toBe(true);
  const index = new Map([[scene, 'land']]);
  expect(triageReview(after, reviewScenePass(pr, head, [], index))).toMatchObject({
    disposition: 'clear', pendingScenes: [scene],
  });
  expect(triageReview(after, reviewScenePass(pr, head, [receipt(pr, scene)], index))).toMatchObject({
    disposition: 'clear', must: [], pendingScenes: [],
  });
  expect(triageReview({ ...after, securityClear: undefined }).disposition).toBe('author-card');
});

test('an open core holds; a fixed core needs a PASS receipt on this head', () => {
  const [pr, scene, text] = cases[0];
  const review = { verdict: 'PASS', reviewer: 'terra', security: [], mustFix: [], shouldFix: [],
    coreClear: true as const, securityClear: true as const };
  const index = new Map([[scene, 'land']]);
  const passes = reviewScenePass(pr, head, [receipt(pr, scene)], index);
  expect(triageReview({ ...review, findings: [{ text, class: 'core', scene }] }, passes).disposition).toBe('author-card');
  const fixed = { ...review, findings: [{ text, class: 'core' as const, scene, fixed: true as const }] };
  expect(triageReview(fixed, reviewScenePass(pr, head, [receipt(pr, scene, 'b'.repeat(40))], index)).disposition).toBe('author-card');
  expect(triageReview(fixed, passes).disposition).toBe('clear');
});

test('a security finding overrides an edge label and an asserted clear', () => {
  const review = parseReviewResult([
    'VERDICT: FAIL', 'coreClear: true', 'securityClear: true',
    'MUST-FIX:', '- [edge scene=auth-check] Missing authorization',
    'SECURITY-FINDINGS:', '- Missing authorization | unauth-remote',
  ].join('\n'));
  expect(review.findings).toEqual([{ text: 'Missing authorization', class: 'core', scene: 'auth-check' }]);
  expect(triageReview({ ...review, reviewer: 'terra', security: ['Missing authorization'] }).disposition).toBe('author-card');
});

test('an edge recipe carries the review round only for a matching scene delta', () => {
  const [, scene, text] = cases[0];
  const path = 'src/ux-sim/worlds/packs/land/review.yaml';
  const proof = { edgeRecipes: edgeRecipes([{ text, scene, class: 'edge' }], 'OP') };
  const delta = `@@ -0,0 +1 @@\n+  - id: ${scene}`;
  expect(addsRecipeScene(proof, [path], delta)).toBe(true);
  expect(addsRecipeScene(proof, [path, 'src/land-graph/train/live.ts'], delta)).toBe(false);
  expect(addsRecipeScene(proof, [path], '+  - id: unrelated')).toBe(false);
});
