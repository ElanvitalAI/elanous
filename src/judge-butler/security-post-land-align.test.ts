// SECURITY-REVIEW-POST-LAND-ALIGN (대표 12-07 21:5x «보안 리뷰는 사후 리뷰로 모두» · 12-09 14:5x «평소에는 체크만 해 두고 일반 리뷰만»):
// ① the judge butler's green sign: an unreviewed security-4 path holds the cell (security → immediate security-only review) only
//    in the blocking rule; post-land it signs with the post-land line · a real finding still vetoes either way.
// ② the review prompt: a general review carries no security-4 audit · the security-only judgment (judge-standards context) keeps it.
import { describe, expect, test } from 'bun:test';
import { judgeCell, type PrFacts } from './done-when.js';
import { buildReviewPrompt, isSecurityOnlyReview, SECURITY_ONLY_REVIEW_MARKER, type ReviewInput } from '../agent-substrate/pr-reviewer.js';
import { loadJudgeStandards } from '../kit/judge-standards/index.js';

describe('judge butler green sign under post-land security', () => {
  const h = 'a'.repeat(40);
  const cell = { id: 'C-1', status: 'yellow', evidence: '#40324' };
  const facts = (over: Partial<PrFacts> = {}) => new Map([[40324, { pr: 40324, merged: true, landedHead: h, files: ['src/oauth/refresh.ts'], securityFindings: [],
    binding: { declared: ['C-1'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
    receipt: { head: h, dir: `PREGATE-GREEN/40324-${h.slice(0, 12)}-hostx`, focusedFiles: 1, focused: { pass: 5, fail: 0 } }, ...over } satisfies PrFacts]]);

  test('unreviewed security-4 path: blocking → security (review request) · post-land → sign with the post-land line', () => {
    expect(judgeCell(cell, facts())).toMatchObject({ kind: 'security', hits: ['auth:src/oauth/refresh.ts'] });
    const v = judgeCell(cell, facts({ securityPostLand: true }));
    expect(v.kind).toBe('sign');
    expect(v.why).toContain('사후 리뷰(security-review.yaml 창 · 점수 FU)');
  });
  test('a real security finding still vetoes post-land', () => {
    expect(judgeCell(cell, facts({ securityPostLand: true, securityFindings: ['secret:token in log'] })).kind).toBe('security');
  });
});

describe('review prompt: general review carries no security-4 audit', () => {
  const input: ReviewInput = { prDiff: 'diff', phaseIntent: 'fixture' };
  test('general review', () => {
    const p = buildReviewPrompt(input);
    expect(isSecurityOnlyReview(input)).toBe(false);
    expect(p).toContain('This is a general (core/edge) review. The security-4 audit');
    expect(p).not.toContain('securityClear: true only after explicitly checking all security-4 categories');
    expect(p).not.toContain('Security-4 always uses core');
    expect(p).toContain('SECURITY-FINDINGS:'); // an obvious one still has a place to go (→ post-land FU)
  });
  test('the security-only judgment (the shipped judge-standards context) keeps the security-4 audit', () => {
    const ctx = loadJudgeStandards().security4.reviewRequest?.context ?? '';
    expect(ctx.startsWith(SECURITY_ONLY_REVIEW_MARKER)).toBe(true);
    const sec: ReviewInput = { ...input, reviewerContext: [{ label: 'provided text', body: ctx }] };
    expect(isSecurityOnlyReview(sec)).toBe(true);
    const p = buildReviewPrompt(sec);
    expect(p).toContain('securityClear: true only after explicitly checking all security-4 categories');
    expect(p).not.toContain('This is a general (core/edge) review.');
  });
});
