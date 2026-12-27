import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { loadReviewTriagePolicy, parseReviewTriagePolicy, REVIEW_TRIAGE_POLICY_FILE, triageFindings } from './review-finding-triage.js';

test('an unparsed failed review cannot be automatically delegated', () => {
  const policy = loadReviewTriagePolicy();
  for (const finding of ['', 'PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).']) {
    const result = triageFindings({ findings: [finding] }, policy);
    expect(result.verdict).toBe('repair');
    expect(result.blocking[0]?.rule).toBe('unparsed');
    const reviewer = { head: 'abcdef123456', by: 'OP', lines: [{ cls: 'edge', reason: 'not a defect' }] };
    expect(triageFindings({ findings: [finding], reviewer, reviewerHead: reviewer.head }, policy).verdict).toBe('repair');
  }
  const yaml = readFileSync(REVIEW_TRIAGE_POLICY_FILE, 'utf8');
  expect(() => parseReviewTriagePolicy(yaml.replace('unparsed_class: unclassified', 'unparsed_class: edge'))).toThrow(/unparsed_class must be a blocking class/);
});
