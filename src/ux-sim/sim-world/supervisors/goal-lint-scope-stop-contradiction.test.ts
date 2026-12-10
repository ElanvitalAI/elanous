import { expect, test } from 'bun:test';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import { detectScopeStopContradiction, lintGoalFile } from '../../../self-implement/goal-author.js';
import { classifyTerminalHarnessFailure, classifyZeroChangeBlockedJob, isZeroChangeScopeBlocked, scopeBlockedNextMove } from '../../../self-implement/run-stop.js';
import type { SimWorldScenarioContext } from '../types.js';
import { renderCanonicalGoal, simWorldScenarios } from './goal-lint-scope-stop-contradiction.js';

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const contextFor = (seed: number, engine: 'legacy' | 'graph'): SimWorldScenarioContext => ({
  world: 'supervisors',
  scenarioId: 'GOAL-LINT-SCOPE-STOP-CONTRADICTION',
  seed,
  engine,
  universeRoot: '/nonexistent',
  recorder: { event: () => {} },
  random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)),
  device: () => { throw new Error('no device'); },
} as unknown as SimWorldScenarioContext);

const contractBlock = (): string => {
  const contract: GoalContract = {
    contract: 'goal-contract@1',
    core: [{ id: 'C1', claim: 'Verify real entry point', security4: 'none', proof: { kind: 'test', ref: 'src/self-implement/goal-file-lint.test.ts', status: 'exists' } }],
    sim: { device: 'supervisors', status: 'exists' },
    edges: [{ id: 'E1', case: 'Out-of-scope edge preserved', expect: 'fixed', proof: { kind: 'test', ref: 'src/self-implement/goal-file-lint.test.ts', status: 'exists' } }],
    universe: [{ id: 'U1', universe: 'test', event: 'Synthetic launch refusal', proof: { kind: 'synthetic', ref: 'bun test src/self-implement/goal-file-lint.test.ts', status: 'exists' } }],
  };
  return contractDocumentBlock(contract);
};

test('GOAL-LINT-SCOPE-STOP-CONTRADICTION passes across seeds 1-5 on both engines', async () => {
  const outcomes: string[] = [];
  for (const engine of ['legacy', 'graph'] as const) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const result = await simWorldScenarios[0]!.run(contextFor(seed, engine));
      outcomes.push(`${engine}/${seed} ${result.ok ? 'green' : `${result.reason}: ${result.diff}`}`);
    }
  }
  expect(outcomes).toEqual([
    'legacy/1 green', 'legacy/2 green', 'legacy/3 green', 'legacy/4 green', 'legacy/5 green',
    'graph/1 green', 'graph/2 green', 'graph/3 green', 'graph/4 green', 'graph/5 green',
  ]);
}, 30_000);

test('detectScopeStopContradiction refuses unlisted wiring targets and allows listed targets (E1)', () => {
  const contradicting = renderCanonicalGoal({
    id: 'CONTRADICTION-SAMPLE',
    declaredTargets: ['src/kit/immune/vaccine.ts'],
    stopClause: 'Do not edit outside target paths; stop immediately if out-of-list files must change.',
    wiringClause: '- [wiring] Wire vaccine telemetry into src/guardian-agent/pulse.ts',
  });
  const findings = lintGoalFile(contradicting, 'main');
  expect(findings).toContainEqual(expect.objectContaining({
    level: 'ERROR',
    tag: 'out-of-target-requirement',
    message: expect.stringMatching(/scope-stop-contradiction.*src\/guardian-agent\/pulse\.ts/),
  }));

  const listed = renderCanonicalGoal({
    id: 'LISTED-SAMPLE',
    declaredTargets: ['src/kit/immune/vaccine.ts', 'src/guardian-agent/pulse.ts'],
    stopClause: 'Do not edit outside target paths; stop immediately if out-of-list files must change.',
    wiringClause: '- [wiring] Wire vaccine telemetry into src/guardian-agent/pulse.ts',
  });
  expect(lintGoalFile(listed, 'main').some((finding) => finding.level === 'ERROR' && finding.message.includes('scope-stop-contradiction'))).toBe(false);
});

test('does not false-positive when exclusion wording mentions non-target paths or standard preservation prose', () => {
  const nonContradicting = [
    '# PRESERVE-SAMPLE',
    '대상 경로: src/kit/immune/vaccine.ts',
    '보존 계약: 다른 명령·화면의 기본 동작은 지금과 같다 · 칸 범위 밖은 건드리지 않는다.',
    '',
    '## PROBLEM', 'Problem.', '',
    '## WHAT TO BUILD', 'Do not edit src/guardian-agent/pulse.ts; update src/kit/immune/vaccine.ts only.', '',
    '## ACCEPTANCE CRITERIA', '- Checkable requested criterion: Update src/kit/immune/vaccine.ts', '',
    '## REQUIRED EVIDENCE', '- [requested] Unit test passes', '',
    '## TRACED PATHS', '- src/kit/immune/vaccine.ts', '',
    '## SCOPE BOUNDARY', '- Do not modify src/guardian-agent/pulse.ts; stay inside 대상 경로.', '',
    '## 답하지 못하는 것', '- none', '',
    '## 불변식', '- 칸 범위 밖은 건드리지 않는다.', '',
    '## 판정 신호', '- Observed: stays inside target', '',
    contractBlock(),
  ].join('\n');
  expect(detectScopeStopContradiction(nonContradicting).contradicted).toBe(false);
  expect(lintGoalFile(nonContradicting, 'main').some((finding) => finding.level === 'ERROR' && finding.message.includes('scope-stop-contradiction'))).toBe(false);
});

test('zero-change blocked run classifies as scope-blocked with nextMove instead of unclassified aborted', () => {
  const contradicting = renderCanonicalGoal({
    id: 'ZERO-CHANGE-BLOCK',
    declaredTargets: ['src/kit/immune/treg.ts'],
    stopClause: '목록 밖 수정 시 즉시 중단 (`stop-if-out-of-list`).',
    wiringClause: 'Connect into src/kit/fleet-conductor/graph-nodes.ts',
  });
  const result = {
    taskId: 't-zero-change',
    feature: contradicting,
    status: 'failed' as const,
    stage: 'aborted' as const,
    completionDisposition: 'completed-without-changes' as const,
    error: { code: 'SELF_IMPL_FAILED', message: 'aborted with zero changes' },
  };

  const classified = classifyZeroChangeBlockedJob(result);
  expect(classified).toMatchObject({
    taskId: 't-zero-change',
    kind: 'scope-blocked',
    action: 'needs-human',
    nextMove: expect.stringContaining('src/kit/fleet-conductor/graph-nodes.ts'),
  });
  expect(isZeroChangeScopeBlocked({
    completionDisposition: 'completed-without-changes',
    worktreeClean: true,
    goalText: contradicting,
  })).toBe(true);
  expect(classifyTerminalHarnessFailure({
    stage: 'aborted',
    completionDisposition: 'completed-without-changes',
    worktreeClean: true,
    goalText: contradicting,
  })).toBe('scope-blocked');
  expect(scopeBlockedNextMove(['src/kit/fleet-conductor/graph-nodes.ts'])).toContain('대상 경로');
});
