// REVIEW-ROUND1-REQUIREMENT-CHECK (OPS-RULES §리뷰 1라운드):
// Independent-literal verification for:
//   1. `eln self review` (pr-reviewer) round-1 fixed prompt section & round 2+ omission
//   2. `requirementCheck{goal,split,universe,coreEdge}` JSON parsing, missing-field mustFix
//      promotion ahead of code findings, chunk folding, and round 2+ omission
//   3. Judge-bureau review prompt (`classifyBoardRequirements`) round-1 section & JSON output
//   4. Policy YAML (`graphs/policies/judging.yaml`) & domain pack (`graphs/release/release-gate-domain-pack.yaml`)

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  buildReviewPrompt,
  foldReviewResults,
  parseReviewResult,
  renderReview,
  reviewPullRequest,
  type ReviewInput,
} from './pr-reviewer.js';
import { classifyBoardRequirements } from '../kit/requirement-judge/index.js';

const REPO_ROOT = join(import.meta.dir, '../..');

const BASE_INPUT: ReviewInput = {
  prDiff: 'diff --git a/src/sample.ts b/src/sample.ts\n@@ -1 +1 @@\n-old\n+new\n',
  phaseIntent: '판정식과 핵심/엣지 분리 점검',
  acceptance: '관측 가능한 결과로 통과 확인',
};

describe('REVIEW-ROUND1-REQUIREMENT-CHECK — self review prompt & cache prefix', () => {
  test('round 1 includes the 4 fixed requirement-check items and keeps cache prefix byte-identical', () => {
    const r1 = buildReviewPrompt({ ...BASE_INPUT, reviewContext: { round: 1 } });
    const r2 = buildReviewPrompt({ ...BASE_INPUT, reviewContext: { round: 2 } });
    const r3 = buildReviewPrompt({ ...BASE_INPUT, reviewContext: { round: 3 } });

    const r1Dynamic = r1.indexOf('## Phase intent');
    const r2Dynamic = r2.indexOf('## Phase intent');
    const r3Dynamic = r3.indexOf('## Phase intent');
    expect(r1Dynamic).not.toBe(-1);
    expect(r2Dynamic).toBe(r1Dynamic);
    expect(r3Dynamic).toBe(r1Dynamic);
    expect(r1.slice(0, r1Dynamic)).toBe(r2.slice(0, r2Dynamic));
    expect(r1.slice(0, r1Dynamic)).toBe(r3.slice(0, r3Dynamic));

    // Independent literals for all 4 OPS-RULES §리뷰 1라운드 items.
    expect(r1).toContain('요구사항 자체 점검 (리뷰 1라운드');
    expect(r1).toContain('OPS-RULES §리뷰 1라운드');
    expect(r1).toContain('골·판정식');
    expect(r1).toContain('골 쪼개기·기존 구현 중복');
    expect(r1).toContain('IMPL-EXISTING-PRECHECK');
    expect(r1).toContain('시험 우주·시뮬 우주·이벤트 합성 활용');
    expect(r1).toContain('핵심/엣지 분리');
    expect(r1).toContain('REQUIREMENT-CHECK:');
    expect(r1).toContain('- goal:');
    expect(r1).toContain('- split:');
    expect(r1).toContain('- universe:');
    expect(r1).toContain('- coreEdge:');

    // Omitted from round 2+ and when round is unspecified.
    expect(r2).not.toContain('요구사항 자체 점검 (리뷰 1라운드');
    expect(r2).not.toContain('REQUIREMENT-CHECK:');
    expect(r3).not.toContain('요구사항 자체 점검 (리뷰 1라운드');
    expect(buildReviewPrompt(BASE_INPUT)).not.toContain('REQUIREMENT-CHECK:');
  });
});

describe('REVIEW-ROUND1-REQUIREMENT-CHECK — parseReviewResult, folding & renderReview', () => {
  test('round 1 populates requirementCheck{goal,split,universe,coreEdge} and passes when all 4 are present', () => {
    const raw = [
      'VERDICT: PASS',
      'REQUIREMENT-CHECK:',
      '- goal: 완료선이 관측 가능한 JSON 출력으로 적혀 있고 PR이 직접 겨냥함',
      '- split: 단일 골 PR이며 기존 구현 중복 없음',
      '- universe: 격리 단위 시험으로 검증 완료',
      '- coreEdge: 핵심 4항은 본 PR, 확장 UI는 별도 FU로 분리',
      'SHOULD-FIX:',
      '- 문서 주석 오타 확인',
    ].join('\n');

    const result = parseReviewResult(raw, 1);
    expect(result.verdict).toBe('pass');
    expect(result.mustFix).toEqual([]);
    expect(result.requirementCheck).toEqual({
      goal: '완료선이 관측 가능한 JSON 출력으로 적혀 있고 PR이 직접 겨냥함',
      split: '단일 골 PR이며 기존 구현 중복 없음',
      universe: '격리 단위 시험으로 검증 완료',
      coreEdge: '핵심 4항은 본 PR, 확장 UI는 별도 FU로 분리',
    });

    const rendered = renderReview({ ...result, reviewed: true });
    expect(rendered).toContain('요구사항 자체 점검 (리뷰 1라운드)');
    expect(rendered).toContain('- goal: 완료선이 관측 가능한 JSON 출력으로 적혀 있고 PR이 직접 겨냥함');
    expect(rendered).toContain('- coreEdge: 핵심 4항은 본 PR, 확장 UI는 별도 FU로 분리');
  });

  test('round 1 promotes missing or placeholder items to mustFix ahead of code findings and forces FAIL', () => {
    const raw = [
      'VERDICT: PASS',
      'REQUIREMENT-CHECK:',
      '- goal: 판정식 확인됨',
      '- split: 없음',
      '- coreEdge: 핵심/엣지 분리됨',
      'MUST-FIX:',
      '- src/sample.ts:10 경계값 오류',
    ].join('\n');

    const result = parseReviewResult(raw, 1);
    expect(result.verdict).toBe('fail');
    expect(result.requirementCheck).toEqual({
      goal: '판정식 확인됨',
      split: '',
      universe: '',
      coreEdge: '핵심/엣지 분리됨',
    });
    expect(result.mustFix.length).toBe(3);
    expect(result.mustFix[0]).toContain('split');
    expect(result.mustFix[1]).toContain('universe');
    expect(result.mustFix[2]).toBe('src/sample.ts:10 경계값 오류');
  });

  test('round 1 with completely missing REQUIREMENT-CHECK emits all 4 missing items as mustFix', () => {
    const result = parseReviewResult('VERDICT: WARN\nSHOULD-FIX:\n- minor note', 1);
    expect(result.verdict).toBe('fail');
    expect(result.requirementCheck).toEqual({
      goal: '',
      split: '',
      universe: '',
      coreEdge: '',
    });
    expect(result.mustFix.length).toBe(4);
    expect(result.mustFix[0]).toContain('goal');
    expect(result.mustFix[1]).toContain('split');
    expect(result.mustFix[2]).toContain('universe');
    expect(result.mustFix[3]).toContain('coreEdge');
  });

  test('round 2 and unspecified round omit requirementCheck and add no missing-item mustFix', () => {
    const r2 = parseReviewResult('VERDICT: PASS\nSHOULD-FIX:\n- watch item', 2);
    expect(r2.verdict).toBe('pass');
    expect(r2.mustFix).toEqual([]);
    expect('requirementCheck' in r2).toBe(false);

    const unspecified = parseReviewResult('VERDICT: PASS\nSHOULD-FIX:\n- watch item');
    expect(unspecified.verdict).toBe('pass');
    expect(unspecified.mustFix).toEqual([]);
    expect('requirementCheck' in unspecified).toBe(false);
  });

  test('foldReviewResults combines round-1 requirementCheck across chunks and clears satisfied keys', () => {
    const chunk1 = {
      ...parseReviewResult(
        [
          'VERDICT: PASS',
          'REQUIREMENT-CHECK:',
          '- goal: chunk1 goal checked',
          '- split: chunk1 split checked',
        ].join('\n'),
        1,
      ),
      reviewed: true,
    };
    const chunk2 = {
      ...parseReviewResult(
        [
          'VERDICT: PASS',
          'REQUIREMENT-CHECK:',
          '- universe: chunk2 universe checked',
          '- coreEdge: chunk2 coreEdge checked',
        ].join('\n'),
        1,
      ),
      reviewed: true,
    };

    const completeFold = foldReviewResults([chunk1, chunk2]);
    expect(completeFold.verdict).toBe('pass');
    expect(completeFold.mustFix).toEqual([]);
    expect(completeFold.requirementCheck).toEqual({
      goal: 'chunk1 goal checked',
      split: 'chunk1 split checked',
      universe: 'chunk2 universe checked',
      coreEdge: 'chunk2 coreEdge checked',
    });

    const incompleteFold = foldReviewResults([chunk1]);
    expect(incompleteFold.verdict).toBe('fail');
    expect(incompleteFold.requirementCheck?.universe).toBe('');
    expect(incompleteFold.requirementCheck?.coreEdge).toBe('');
    expect(incompleteFold.mustFix.some((line) => line.includes('universe'))).toBe(true);
    expect(incompleteFold.mustFix.some((line) => line.includes('coreEdge'))).toBe(true);
  });

  test('reviewPullRequest propagates round-1 requirementCheck into returned ReviewResult', async () => {
    const capturedPrompts: string[] = [];
    const res = await reviewPullRequest(
      { ...BASE_INPUT, reviewContext: { round: 1 } },
      async (prompt) => {
        capturedPrompts.push(prompt);
        return [
          'VERDICT: PASS',
          'REQUIREMENT-CHECK:',
          '- goal: OK goal',
          '- split: OK split',
          '- universe: OK universe',
          '- coreEdge: OK coreEdge',
        ].join('\n');
      },
    );
    expect(capturedPrompts.length).toBe(1);
    expect(capturedPrompts[0]).toContain('REQUIREMENT-CHECK:');
    expect(res.reviewed).toBe(true);
    expect(res.verdict).toBe('pass');
    expect(res.requirementCheck).toEqual({
      goal: 'OK goal',
      split: 'OK split',
      universe: 'OK universe',
      coreEdge: 'OK coreEdge',
    });
  });
});

describe('REVIEW-ROUND1-REQUIREMENT-CHECK — judge-bureau prompt & JSON output', () => {
  const baseJudgeInput = {
    cellId: 'REVIEW-ROUND1-REQUIREMENT-CHECK',
    requirements: [{ id: 'r1', text: '1라운드 요구사항 점검 4항 강제' }],
    evidence: [{ id: 'e1', text: '독립 리터럴 시험 통과' }],
  };
  const validRows = [
    {
      id: 'r1',
      classification: 'must' as const,
      fulfilled: true,
      evidenceIds: ['e1'],
      reason: 'e1 근거로 확인됨',
      gap: 'none' as const,
      clause: '',
    },
  ];

  test('round 1 injects fixed 4-item prompt section and returns requirementCheck JSON', async () => {
    let seenPrompt = '';
    const judged = await classifyBoardRequirements(
      { ...baseJudgeInput, round: 1 },
      {
        callLLM: async (prompt) => {
          seenPrompt = prompt;
          return JSON.stringify({
            requirements: validRows,
            requirementCheck: {
              goal: '판정식 관측 가능',
              split: '단일 골, 중복 없음',
              universe: '시험 우주 단위 검증',
              coreEdge: '핵심/엣지 분리됨',
            },
          });
        },
      },
    );
    expect(seenPrompt).toContain('요구사항 자체 점검 (리뷰 1라운드');
    expect(seenPrompt).toContain('requirementCheck');
    expect(seenPrompt).toContain('coreEdge');
    expect(judged.trusted).toBe(true);
    if (judged.trusted) {
      expect(judged.requirementCheck).toEqual({
        goal: '판정식 관측 가능',
        split: '단일 골, 중복 없음',
        universe: '시험 우주 단위 검증',
        coreEdge: '핵심/엣지 분리됨',
      });
      expect(judged.mustFix).toBeUndefined();
    }
  });

  test('round 1 flags missing requirementCheck keys in mustFix on judgment JSON', async () => {
    const judged = await classifyBoardRequirements(
      { ...baseJudgeInput, round: 1 },
      {
        callLLM: async () => JSON.stringify({
          requirements: validRows,
          requirementCheck: {
            goal: '판정식 관측 가능',
            split: '',
            universe: '시험 우주 검증',
          },
        }),
      },
    );
    expect(judged.trusted).toBe(true);
    if (judged.trusted) {
      expect(judged.requirementCheck).toEqual({
        goal: '판정식 관측 가능',
        split: '',
        universe: '시험 우주 검증',
        coreEdge: '',
      });
      expect(judged.mustFix?.length).toBe(2);
      expect(judged.mustFix?.[0]).toContain('split');
      expect(judged.mustFix?.[1]).toContain('coreEdge');
    }
  });

  test('round 2 omits requirement-check prompt section and JSON fields', async () => {
    let seenPrompt = '';
    const judged = await classifyBoardRequirements(
      { ...baseJudgeInput, round: 2 },
      {
        callLLM: async (prompt) => {
          seenPrompt = prompt;
          return JSON.stringify({ requirements: validRows });
        },
      },
    );
    expect(seenPrompt).not.toContain('요구사항 자체 점검 (리뷰 1라운드');
    expect(judged.trusted).toBe(true);
    if (judged.trusted) {
      expect('requirementCheck' in judged).toBe(false);
      expect('mustFix' in judged).toBe(false);
    }
  });
});

describe('REVIEW-ROUND1-REQUIREMENT-CHECK — policy YAML & domain pack declarations', () => {
  test('graphs/policies/judging.yaml and release-gate-domain-pack.yaml declare all 4 round-1 fields', () => {
    const judgingYaml = parseYaml(
      readFileSync(join(REPO_ROOT, 'graphs/policies/judging.yaml'), 'utf8'),
    ) as {
      round1_requirement_check?: {
        source?: string;
        required_on_round?: number;
        omit_from_round?: number;
        missing_action?: string;
        items?: Array<{ key?: string; label?: string }>;
      };
    };
    const r1Policy = judgingYaml.round1_requirement_check;
    expect(r1Policy?.source).toBe('OPS-RULES §리뷰 1라운드');
    expect(r1Policy?.required_on_round).toBe(1);
    expect(r1Policy?.omit_from_round).toBe(2);
    expect(r1Policy?.missing_action).toBe('mustFix');
    expect(r1Policy?.items?.map((item) => item.key)).toEqual(['goal', 'split', 'universe', 'coreEdge']);

    const domainPack = parseYaml(
      readFileSync(join(REPO_ROOT, 'graphs/release/release-gate-domain-pack.yaml'), 'utf8'),
    ) as {
      reviewRound1RequirementCheck?: {
        source?: string;
        requiredOnRound?: number;
        omitFromRound?: number;
        missingAction?: string;
        fields?: Array<{ key?: string; label?: string }>;
      };
    };
    const packCheck = domainPack.reviewRound1RequirementCheck;
    expect(packCheck?.source).toBe('OPS-RULES §리뷰 1라운드');
    expect(packCheck?.requiredOnRound).toBe(1);
    expect(packCheck?.omitFromRound).toBe(2);
    expect(packCheck?.missingAction).toBe('mustFix');
    expect(packCheck?.fields?.map((field) => field.key)).toEqual(['goal', 'split', 'universe', 'coreEdge']);
  });
});
