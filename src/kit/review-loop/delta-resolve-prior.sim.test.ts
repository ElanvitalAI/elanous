// REVIEW-DELTA-RESOLVE-PRIOR (0.4.18 P0 · OP 12-17) — a delta round closes prior rows by structured judgment, not by prompt prose.
// Scenes (REAL assessDeltaReview · REAL deltaReviewIntent · REAL assessDeltaEdges · LLM 0 · no network):
//   S1 prior must 1 · DELTA-FINDING 1: FIXED → clear.
//   S2 prior must FIXED and the same text re-printed as a [NEW-…] must → folded into the FIXED row → clear.
//   S3 prior must OPEN with evidence → kept.
//   S4 prior must unjudged (all-or-fail base) → delta-assessment-invalid/incomplete (schema not met).
//   S5 prior should rows (#47044 r1c shape) are shown numbered; RESOLVED with evidence closes · OPEN keeps · bare RESOLVED is invalid.
import { describe, expect, test } from 'bun:test';
import { assessDeltaReview, edgeTextOf, deltaBaseEdges, deltaReviewIntent, type SavedReviewForDelta } from '../../agent-substrate/self-review-cli.js';
import type { ReviewResult } from '../../agent-substrate/pr-reviewer.js';
import { assessDeltaEdges, deltaPriorEdges } from './delta-prior.js';

const MUST = '`src/kit/review-mix/live.ts:34` treats delta-assessment-incomplete as a reviewer failure';
const MUST2 = '`src/kit/review-loop/index.ts:309` retry classifier misses the `refused:` prefix';
// #47044 r1b → r1c: the two shoulds carried word for word.
const EDGE1 = '§4.9의 현재 표는 TC의 deputy가 없다고 명시하지만 R0는 COS deputy를 유지한다고 전제한다.';
const EDGE2 = '§4.9 현재 표는 RUN-DOCTOR의 up을 OP로 기록하지만 §6 T9는 up을 COS에서 TC로 옮긴다고 기술한다.';
const base = (mustFix: string[], extra: Partial<SavedReviewForDelta> = {}, findings: unknown[] = []): SavedReviewForDelta => ({
  file: 'sim', headCommit: 'a'.repeat(40), mustFix, reviewInputChars: 3000, reviewDurationMs: 3000, result: { findings }, ...extra,
});
const answer = (mustFix: string[], requirements: string[]): ReviewResult =>
  ({ verdict: mustFix.length ? 'fail' : 'pass', reviewed: true, mustFix, shouldFix: [], requirements } as unknown as ReviewResult);

describe('REVIEW-DELTA-RESOLVE-PRIOR', () => {
  test('S1 a FIXED prior must → clear', () => {
    const a = assessDeltaReview(answer([], ['DELTA-FINDING 1: FIXED']), base([MUST]), true);
    expect(a).toMatchObject({ valid: true, mustFix: [] });
  });

  test('S2 FIXED and re-printed as [NEW-…] in the same answer → folded → clear (all-or-fail and partial bases)', () => {
    for (const extra of [{}, { security: [false, false], partialAssessment: true }]) {
      const a = assessDeltaReview(answer([`[NEW-CORRECTNESS] ${MUST}`], ['DELTA-FINDING 1: FIXED', `DELTA-FINDING 2: FIXED`]),
        base([MUST, MUST2], extra), true);
      expect(a).toMatchObject({ valid: true, mustFix: [], foldedResolved: 1 });
    }
  });

  test('S3 a truly open prior must stays (with its evidence)', () => {
    const a = assessDeltaReview(answer([], ['DELTA-FINDING 1: OPEN | `src/kit/review-mix/live.ts:34` unchanged']), base([MUST]), true);
    expect(a).toMatchObject({ valid: true, foldedResolved: 0 });
    expect((a as { mustFix: string[] }).mustFix).toEqual([`앞 지적(직전 head must #1): ${MUST} — 근거: \`src/kit/review-mix/live.ts:34\` unchanged`]);
  });

  test('S3b a prior that still holds but is no real harm → out of the musts, not called fixed; a security-4 prior stays open', () => {
    const rows = ['DELTA-FINDING 1: EDGE | `src/kit/review-mix/live.ts:34` only when two processes start at once', 'DELTA-FINDING 2: FIXED'];
    const b = base([MUST, MUST2], { security: [false, false] });
    expect(deltaReviewIntent(b, true)).toContain('`EDGE | <근거>`(고쳐짐 아님');
    expect(assessDeltaReview(answer([], rows), b, true)).toMatchObject({ valid: true, mustFix: [],
      deltaFindings: [{ finding: MUST, status: 'edge' }, { finding: MUST2, status: 'fixed' }] });
    const security = assessDeltaReview(answer([], rows), base([MUST, MUST2], { security: [true, false] }), true);
    expect((security as { mustFix: string[] }).mustFix).toHaveLength(1);
    expect(security).toMatchObject({ deltaFindings: [{ status: 'open' }, { status: 'fixed' }] });
    expect(edgeTextOf({ finding: MUST, evidence: '새 기능 미완: not wired' })).toBe(`새 기능 미완: ${MUST}`);
    expect(edgeTextOf({ finding: MUST, evidence: '증명 부족: the scene goes around it' })).toBe(`증명 부족: ${MUST}`);
    expect(edgeTextOf({ finding: MUST, evidence: 'rare' })).toBe(MUST);
    // a bare EDGE names nothing: the row is unjudged, as a bare OPEN is
    expect(assessDeltaReview(answer([], ['DELTA-FINDING 1: EDGE']), base([MUST]), true)).toMatchObject({ valid: false });
  });

  test('S4 schema not met → delta-assessment-invalid / incomplete (never a clear)', () => {
    expect(assessDeltaReview(answer([], []), base([MUST]), true)).toMatchObject({ valid: false, reason: 'delta-assessment-invalid' });
    expect(assessDeltaReview(answer([], ['DELTA-FINDING 1: FIXED']), base([MUST, MUST2]), true))
      .toMatchObject({ valid: false, reason: 'delta-assessment-incomplete' });
  });

  test('S5 prior should rows: numbered in the prompt · RESOLVED closes · OPEN keeps · bare RESOLVED invalid · re-print folds', () => {
    const findings = [{ text: EDGE1, class: 'edge' }, { text: EDGE2, class: 'edge' }, { text: 'old', class: 'edge', fixed: true },
      { text: MUST, class: 'core', fixed: true }];
    const b = base([], {}, findings);
    expect(deltaBaseEdges(b)).toEqual([EDGE1, EDGE2]);
    const prompt = deltaReviewIntent(b, true);
    expect(prompt).toContain(`앞 엣지(E1): ${EDGE1}`);
    expect(prompt).toContain(`앞 엣지(E2): ${EDGE2}`);
    expect(prompt).toContain('DELTA-EDGE <번호>: RESOLVED');
    const a = assessDeltaReview(answer([`[NEW-CORRECTNESS] ${EDGE1}`],
      ['DELTA-EDGE 1: RESOLVED | docs/x.md:41 R0 now sets the deputy', 'DELTA-EDGE 2: OPEN | docs/x.md:88 still COS→TC']), b, true);
    expect(a).toMatchObject({ valid: true, mustFix: [], foldedResolved: 1,
      edgeAssessment: { judged: [{ n: 1, status: 'resolved' }, { n: 2, status: 'open' }], invalid: [] } });
    const bare = assessDeltaEdges(['DELTA-EDGE 1: RESOLVED', 'DELTA-EDGE 3: OPEN | docs/x.md:1', 'DELTA-EDGE E2: N/A | docs/x.md §6 removed'], [EDGE1, EDGE2]);
    expect(bare.judged).toEqual([{ n: 2, finding: EDGE2, status: 'n/a', evidence: 'docs/x.md §6 removed' }]);
    expect(bare.invalid.map((r) => r.n).sort()).toEqual([1, 3]);
    // #47052 r1 must ②: a 근거 with no checkable location (`| x`) is invalid — the edge carries.
    expect(assessDeltaEdges(['DELTA-EDGE 1: RESOLVED | x', 'DELTA-EDGE 2: RESOLVED | done'], [EDGE1, EDGE2])).toMatchObject({ judged: [], invalid: [{ n: 1 }, { n: 2 }] });
    // #47052 r1b: a backticked word is no location either.
    expect(assessDeltaEdges(['DELTA-EDGE 1: RESOLVED | `x`'], [EDGE1])).toMatchObject({ judged: [], invalid: [{ n: 1 }] });
    // #47052 r1b: a valid row plus an invalid row for the same number (either order) → unjudged, both counted.
    for (const rows of [['DELTA-EDGE 1: RESOLVED | docs/x.md:41', 'DELTA-EDGE 1: OPEN | x'], ['DELTA-EDGE 1: MAYBE | docs/x.md:41', 'DELTA-EDGE 1: RESOLVED | docs/x.md:41']]) {
      expect(assessDeltaEdges(rows, [EDGE1])).toMatchObject({ judged: [], invalid: [{ n: 1 }, { n: 1 }] });
    }
    // #47052 r1 must ①: a number answered twice is unjudged in any order (never decided by the first or the last row).
    for (const rows of [['DELTA-EDGE 1: RESOLVED | docs/x.md:41', 'DELTA-EDGE 1: OPEN | docs/x.md:41'],
      ['DELTA-EDGE 1: OPEN | docs/x.md:41', 'DELTA-EDGE 1: RESOLVED | docs/x.md:41'],
      ['DELTA-EDGE 1: RESOLVED | docs/x.md:41', 'DELTA-EDGE 1: RESOLVED | docs/x.md:42']]) {
      const d = assessDeltaEdges(rows, [EDGE1]);
      expect(d.judged).toEqual([]);
      expect(d.invalid).toHaveLength(2);
    }
    // #47052 r1 should ①: an unknown status is counted invalid (observable), not silently skipped.
    expect(assessDeltaEdges(['DELTA-EDGE 1: MAYBE | docs/x.md:41', 'DELTA-EDGE: RESOLVED'], [EDGE1]).invalid.map((r) => r.n).sort()).toEqual([0, 1]);
    // No edges → no edge section in the prompt (the old prompt unchanged).
    expect(deltaReviewIntent(base([MUST]), true)).not.toContain('DELTA-EDGE');
    expect(deltaPriorEdges([{ text: EDGE1, class: 'edge' }, { text: `앞 지적(직전 head must #1): ${EDGE1}`, class: 'edge' }])).toEqual([EDGE1]);
  });
});

test('REVIEW-DELTA-RESOLVE-PRIOR S6 a different finding citing the same symbol as a FIXED prior is NOT folded (#45073 ensureInstance)', () => {
  const prior = '`ensureInstance` does not check the machine shape and network tags of an existing VM';
  const other = '`ensureInstance` does not check the IP and service account of an existing VM';
  const a = assessDeltaReview(answer([`[NEW-CORRECTNESS] ${other}`], ['DELTA-FINDING 1: FIXED']), base([prior]), true);
  expect(a).toMatchObject({ valid: true, mustFix: [other], foldedResolved: 0 });
  const again = assessDeltaReview(answer([`[NEW-CORRECTNESS] ${prior}.`], ['DELTA-FINDING 1: FIXED']), base([prior]), true);
  expect(again).toMatchObject({ valid: true, mustFix: [], foldedResolved: 1 });
});

// #47052 r1 must proofs (OP 결정 (a) · named by the must id so a delta round can close each by name).
test('r1-m1: E1 RESOLVED then E1 OPEN (and the reverse · and valid beside invalid) → E1 unjudged · every row invalid', () => {
  for (const rows of [
    ['DELTA-EDGE 1: RESOLVED | src/a.ts:3', 'DELTA-EDGE 1: OPEN | src/a.ts:3'],
    ['DELTA-EDGE 1: OPEN | src/a.ts:3', 'DELTA-EDGE 1: RESOLVED | src/a.ts:3'],
    ['DELTA-EDGE 1: RESOLVED | src/a.ts:3', 'DELTA-EDGE 1: OPEN | x'],
    ['DELTA-EDGE 1: OPEN | x', 'DELTA-EDGE 1: RESOLVED | src/a.ts:3'],
  ]) {
    const d = assessDeltaEdges(rows, [EDGE1]);
    expect(d.judged).toEqual([]);
    expect(d.invalid).toHaveLength(2);
  }
});

test('r1-m2: 근거 `x` · a:1 · done · empty → invalid · the edge is not closed (carried)', () => {
  for (const ev of ['`x`', 'a:1', 'done', 'x', '']) {
    const d = assessDeltaEdges([`DELTA-EDGE 1: RESOLVED${ev ? ` | ${ev}` : ''}`], [EDGE1]);
    expect(d.judged).toEqual([]);
    expect(d.invalid).toHaveLength(1);
  }
  expect(assessDeltaEdges(['DELTA-EDGE 1: RESOLVED | src/a.ts:3'], [EDGE1]).judged).toHaveLength(1);
  expect(assessDeltaEdges(['DELTA-EDGE 1: RESOLVED | docs/x.md §4.9 R0'], [EDGE1]).judged).toHaveLength(1);
});

test('r1-m2b: `§6` with no file → invalid · the edge is not closed (carried) · `docs/x.md §6` is a location', () => {
  for (const ev of ['§6', '§ 4.9 R0', 'N/A §6']) {
    const d = assessDeltaEdges([`DELTA-EDGE 1: N/A | ${ev}`, `DELTA-EDGE 2: RESOLVED | ${ev}`], [EDGE1, EDGE2]);
    expect(d.judged).toEqual([]);
    expect(d.invalid).toHaveLength(2);
  }
  expect(assessDeltaEdges(['DELTA-EDGE 1: N/A | docs/x.md §6'], [EDGE1]).judged).toHaveLength(1);
});
