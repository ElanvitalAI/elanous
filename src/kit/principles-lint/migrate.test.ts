import { expect, test } from 'bun:test';
import {
  lintStage, loadPrinciplesPolicy, principlesCoreEdgeForm, principlesLiveMarkers,
  principlesSplitCriteria, principlesSyntheticMarkers,
} from './index.js';
import { authorPrompt, defaultDevReviewPolicy, postImplCheck } from '../dev-review/index.js';
import { DEFAULT_SIM_POLICY } from '../requirement-judge/sim-evidence.js';
import { correctAfterReview } from '../../self-implement/goal-revise.js';
import { precheckGoalDocument } from '../../self-dev/goal-precheck.js';
import { parseGoalRubric } from '../../self-dev/goal-rubric.js';
import { decideNextRun, lintSupervisorSplitPieces } from '../../self-dev/run-supervisor.js';

const NOW = new Date('2026-12-01T00:00:00Z');
const POLICY = loadPrinciplesPolicy();
const MISSING_POLICY = loadPrinciplesPolicy('/nonexistent/principles-lint.yaml');

test('single policy SSOT: markers, core/edge form, and split thresholds load from graphs/policies/principles-lint.yaml', () => {
  expect(POLICY.problems).toEqual([]);
  const synthetic = principlesSyntheticMarkers(POLICY);
  const live = principlesLiveMarkers(POLICY);
  expect(synthetic).toContain('시뮬');
  expect(synthetic).toContain('synthetic');
  expect(live).toContain('운영 실측');
  expect(live).toContain('live');

  // dev-review default universe & authorPrompt must_edge read from principles-lint.yaml (no TS copy drift)
  for (const marker of ['시뮬', '시험 우주', '합성', 'synthetic']) {
    expect(defaultDevReviewPolicy.sections.judgeLine.universe).toContain(marker);
  }
  const coreEdge = principlesCoreEdgeForm(POLICY);
  const prompt = authorPrompt({ id: 'CELL-1', title: 'test' }, 'write', ['must_edge'], defaultDevReviewPolicy);
  expect(prompt).toContain(coreEdge.mustEdgePrompt);

  // sim-evidence default synthetic markers & rubric verification_cost fallback read from principles-lint.yaml
  expect(DEFAULT_SIM_POLICY.markers).toEqual(synthetic);
  const rubricYaml = [
    'version: 1',
    'axes:',
    '  behaviors: { max_core: 1, non_behavior_markers: ["불변"] }',
    '  blast_radius: { max_modules: 2, hot_file_commits_7d: 8 }',
    '  uncertainty: { markers: ["미상"] }',
    '  verification_cost: {}',
    '  size: { max_target_paths: 8, max_new_files: 3 }',
    '  dependencies: { markers: ["선행:"] }',
    '  security_over_spec: { markers: ["승인"], keep_markers: ["토큰"], scope_widening_markers: ["보안 경로"] }',
    '  edges: { markers: ["범위 밖"] }',
    '  yaml_definable: { policy_markers: ["상한"], home_markers: ["graphs/policies/"] }',
    'verdict_order: [hand, probe-first, split, launch]',
    'tier: { luna_max: 2, terra_max: 5 }',
  ].join('\n');
  expect(parseGoalRubric(rubricYaml).verificationCost.markers).toEqual(live);

  // split thresholds from principles-lint.yaml + goal-precheck flipped away from «FU 칸으로»
  const split = principlesSplitCriteria(POLICY);
  expect(split.maxTargetPaths).toBe(8);
  expect(split.minSplitPieces).toBe(2);
  const wide = Array.from({ length: split.maxTargetPaths + 1 }, (_, i) => `src/m/f${i}.ts`).join(' · ');
  const pre = precheckGoalDocument(`대상 경로: ${wide}\n\n완료선:\n- bun test src/m/f0.test.ts\n`);
  expect(pre.verdict).toBe('needs-rewrite');
  expect(pre.reasons[0]).toContain('FU 칸 생성 금지');
  expect(pre.reasons[0]).not.toContain('나머지는 FU 칸으로');
});

test('③ post-impl stage delegates to lintPrinciples via lintStage (normal · policy-read-failure · empty · large)', async () => {
  const stubJudgeDeps = {
    decompose: async () => ({ trusted: true, requirements: [{ id: 'R1', text: '동작', classification: 'must' as const }], card: { reason: 'ok', counts: { must: 1, edge: 0 } } } as never),
    judge: async () => ({ trusted: true, rows: [{ id: 'R1', verdict: 'met' as const, evidenceIds: ['PR-41100'] }], card: { reason: 'ok' } } as never),
  };
  // Normal: live-wait cell without synthetic E4 triggers warn at post-impl
  const liveSubject = { subject: 'cell' as const, id: 'POST-LIVE', kind: 'postpub', origin: { by: 'generator' as const, generator: 'dev-review', purpose: 'edge-fu' as const } };
  const expectedNormal = lintStage('post-impl', liveSubject, POLICY, { now: NOW });
  const rNormal = await postImplCheck(
    { cell: 'POST-LIVE', criterion: '판정식: 시뮬 PASS · 필수: 동작 · 실패 경로: 거부', pr: 41100, head: 'abcdef1234567890', facts: { ok: true }, kind: 'postpub', origin: liveSubject.origin },
    { ...stubJudgeDeps, principlesPolicy: POLICY, now: NOW },
  );
  expect(rNormal.principlesFindings).toEqual(expectedNormal.findings);
  expect(rNormal.principlesLines).toEqual(expectedNormal.lines);
  expect(expectedNormal.findings.map((f) => f.rule).sort()).toEqual(['live-wait-done', 'no-edge-fu']);

  // Failure path 1: policy read failure produces deterministic policy-unreadable evidence line matching lintStage
  const expectedFail = lintStage('post-impl', { subject: 'cell', id: 'POST-FAIL' }, MISSING_POLICY, { now: NOW });
  const rFail = await postImplCheck(
    { cell: 'POST-FAIL', criterion: '', pr: 41101, head: 'abcdef1234567890', facts: {} },
    { ...stubJudgeDeps, principlesPolicy: MISSING_POLICY, now: NOW },
  );
  expect(rFail.principlesLines).toEqual(expectedFail.lines);
  expect(rFail.principlesLines?.[0]).toContain('principles-lint policy-unreadable @post-impl · POST-FAIL:');

  // Failure path 2: empty input (empty criterion + empty facts)
  const expectedEmpty = lintStage('post-impl', { subject: 'cell', id: 'POST-EMPTY' }, POLICY, { now: NOW });
  const rEmpty = await postImplCheck(
    { cell: 'POST-EMPTY', criterion: '', pr: 41102, head: '000000000000', facts: {} },
    { ...stubJudgeDeps, principlesPolicy: POLICY, now: NOW },
  );
  expect(rEmpty.principlesFindings ?? []).toEqual(expectedEmpty.findings);
  expect(rEmpty.principlesLines ?? []).toEqual(expectedEmpty.lines);

  // Failure path 3: large input (oversized criterion + facts)
  const largeCriterion = `판정식: 시뮬 PASS · 필수: ${'핵심 검증 '.repeat(400)} · 엣지: ${'보조 '.repeat(400)}`;
  const largeSubject = { subject: 'cell' as const, id: 'POST-LARGE', doneProof: { universe: 'live', command: '' } };
  const expectedLarge = lintStage('post-impl', largeSubject, POLICY, { now: NOW });
  const rLarge = await postImplCheck(
    { cell: 'POST-LARGE', criterion: largeCriterion, pr: 41103, head: 'fedcba9876543210', facts: { files: Array.from({ length: 120 }, (_, i) => `src/f${i}.ts`) }, doneProof: largeSubject.doneProof },
    { ...stubJudgeDeps, principlesPolicy: POLICY, now: NOW },
  );
  expect(rLarge.principlesFindings).toEqual(expectedLarge.findings);
  expect(rLarge.principlesLines).toEqual(expectedLarge.lines);
});

test('④ round stage (correctAfterReview) delegates to lintPrinciples via lintStage (normal · policy-read-failure · empty · large)', () => {
  // Normal: edge finding triggers no-edge-fu at stage `round`
  const edge = '원격 경로는 이 칸 범위 밖이다 — 후속 칸';
  const rEdge = correctAfterReview({
    cellId: 'ROUND-EDGE',
    mustFix: [edge],
    previousMustFix: [],
    targetPaths: ['src/loops/a.ts'],
    principlesPolicy: POLICY,
    now: NOW,
  });
  const expectedEdge = lintStage('round', { subject: 'cell', id: 'ROUND-EDGE', origin: { by: 'generator', generator: 'goal-revise', purpose: 'edge-fu' } }, POLICY, { now: NOW });
  expect(rEdge.principlesFindings).toEqual(expectedEdge.findings);
  expect(rEdge.principlesLines).toEqual(expectedEdge.lines);
  expect(rEdge.principlesFindings?.map((f) => f.rule)).toEqual(['no-edge-fu']);

  // Failure path 1: policy read failure
  const rFail = correctAfterReview({
    cellId: 'ROUND-FAIL',
    mustFix: [],
    previousMustFix: [],
    targetPaths: [],
    principlesPolicy: MISSING_POLICY,
    now: NOW,
  });
  const expectedFail = lintStage('round', { subject: 'cell', id: 'ROUND-FAIL' }, MISSING_POLICY, { now: NOW });
  expect(rFail.principlesLines).toEqual(expectedFail.lines);
  expect(rFail.principlesLines?.[0]).toContain('principles-lint policy-unreadable @round · ROUND-FAIL:');

  // Failure path 2: empty input
  const rEmpty = correctAfterReview({
    cellId: 'ROUND-EMPTY',
    mustFix: [],
    previousMustFix: [],
    targetPaths: [],
    principlesPolicy: POLICY,
    now: NOW,
  });
  const expectedEmpty = lintStage('round', { subject: 'cell', id: 'ROUND-EMPTY' }, POLICY, { now: NOW });
  expect(rEmpty.principlesFindings ?? []).toEqual(expectedEmpty.findings);
  expect(rEmpty.principlesLines ?? []).toEqual(expectedEmpty.lines);

  // Failure path 3: large input (60 findings + live-wait dispatchKind)
  const manyFindings = Array.from({ length: 60 }, (_, i) => i % 5 === 0 ? `항목 ${i}: 범위 밖 — 후속 칸` : `항목 ${i}: 기능 누락`);
  const rLarge = correctAfterReview({
    cellId: 'ROUND-LARGE',
    mustFix: manyFindings,
    previousMustFix: manyFindings.slice(0, 10),
    targetPaths: Array.from({ length: 20 }, (_, i) => `src/m/f${i}.ts`),
    dispatchKind: 'measure',
    principlesPolicy: POLICY,
    now: NOW,
  });
  const expectedLarge = lintStage('round', {
    subject: 'cell',
    id: 'ROUND-LARGE',
    dispatchKind: 'measure',
    origin: { by: 'generator', generator: 'goal-revise', purpose: 'edge-fu' },
  }, POLICY, { now: NOW });
  expect(rLarge.principlesFindings).toEqual(expectedLarge.findings);
  expect(rLarge.principlesLines).toEqual(expectedLarge.lines);
  expect(rLarge.principlesFindings?.map((f) => f.rule).sort()).toEqual(['live-wait-done', 'no-edge-fu']);
});

test('⑤ split stage (lintSupervisorSplitPieces ⊕ decideNextRun) delegates to lintPrinciples via lintStage (normal · policy-read-failure · empty · large)', () => {
  // Normal: reauthor followUp (부분 착지 + FU) triggers no-edge-fu refuse at stage `split`
  const reauthored = decideNextRun({
    results: [{
      taskId: 'task-split-1',
      feature: 'SPLIT-CELL',
      status: 'failed',
      stage: 'review',
      prNumber: 41110,
      targetPaths: ['src/a.ts'],
      rework: { rounds: 4 },
      reviewMustFix: ['존재하지 않는 명령을 참조한다 — 저작 결함'],
    } as never],
    history: [{ round: 0, landed: 0, actionable: 1 }],
    principlesPolicy: POLICY,
    now: NOW,
  });
  const expectedReauthor = lintStage('split', {
    subject: 'cell',
    id: reauthored.reauthor!.prescription.followUp.goalId,
    origin: { by: 'generator', generator: 'run-supervisor', purpose: 'edge-fu' },
  }, POLICY, { now: NOW });
  expect(reauthored.principlesFindings).toEqual(expectedReauthor.findings);
  expect(reauthored.principlesLines).toEqual(expectedReauthor.lines);
  expect(reauthored.principlesFindings?.[0]?.level).toBe('refuse');

  // Failure path 1: policy read failure on both empty pieces and decideNextRun decomposable-no-progress
  const emptyFail = lintSupervisorSplitPieces([], { parentId: 'SPLIT-EMPTY-FAIL', policy: MISSING_POLICY, now: NOW });
  const expectedEmptyFail = lintStage('split', { subject: 'cell', id: 'SPLIT-EMPTY-FAIL' }, MISSING_POLICY, { now: NOW });
  expect(emptyFail.lines).toEqual(expectedEmptyFail.lines);
  expect(emptyFail.lines[0]).toContain('principles-lint policy-unreadable @split · SPLIT-EMPTY-FAIL:');

  const stalledFail = decideNextRun({
    results: [{
      taskId: 'task-stall-fail',
      feature: 'STALL-FAIL',
      status: 'done',
      stage: 'pr-opened',
      decomposeProposal: { pieces: [{ id: 'p1', feature: 'src/a.ts piece 1', dependsOn: [] }, { id: 'p2', feature: 'src/b.ts piece 2', dependsOn: ['p1'] }] },
    } as never],
    history: [{ round: 0, landed: 0, actionable: 1 }, { round: 1, landed: 0, actionable: 1 }],
    limits: { maxRounds: 9, stallRounds: 2 },
    principlesPolicy: MISSING_POLICY,
    now: NOW,
  });
  expect(stalledFail.stopReason).toBe('decomposable-no-progress');
  expect(stalledFail.principlesLines).toEqual([
    ...lintStage('split', { subject: 'cell', id: 'p1' }, MISSING_POLICY, { now: NOW }).lines,
    ...lintStage('split', { subject: 'cell', id: 'p2' }, MISSING_POLICY, { now: NOW }).lines,
  ]);

  // Failure path 2: empty pieces with healthy policy
  const emptyOk = lintSupervisorSplitPieces([], { parentId: 'SPLIT-EMPTY', policy: POLICY, now: NOW });
  expect(emptyOk.findings).toEqual([]);
  expect(emptyOk.lines).toEqual([]);

  // Failure path 3: large input (20 split pieces including live-wait + edge-fu + dead owner)
  const ownerAnswer = (seat: string) => seat === 'RES' ? { guide: '옛 자리', forward: 'OPS' } : null;
  const largePieces = Array.from({ length: 20 }, (_, i) => ({
    id: `PIECE-${i}`,
    feature: `piece ${i}`,
    ...(i === 3 ? { kind: 'postpub' } : {}),
    ...(i === 7 ? { origin: { by: 'generator' as const, generator: 'run-supervisor', purpose: 'edge-fu' as const } } : {}),
    ...(i === 15 ? { owner: 'RES' } : {}),
  }));
  const largeLint = lintSupervisorSplitPieces(largePieces, { parentId: 'SPLIT-LARGE', policy: POLICY, now: NOW, ownerAnswer });
  const expectedLargeFindings = largePieces.flatMap((p) => lintStage('split', { subject: 'cell', ...p }, POLICY, { now: NOW, ownerAnswer }).findings);
  const expectedLargeLines = [...new Set(largePieces.flatMap((p) => lintStage('split', { subject: 'cell', ...p }, POLICY, { now: NOW, ownerAnswer }).lines))];
  expect(largeLint.findings).toEqual(expectedLargeFindings);
  expect(largeLint.lines).toEqual(expectedLargeLines);
  expect(largeLint.findings.map((f) => f.rule).sort()).toEqual(['live-wait-done', 'no-edge-fu', 'owner-valid']);
});
