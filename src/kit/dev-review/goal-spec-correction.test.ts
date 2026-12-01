import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import {
  authorizeScopeCoordinatorApproval,
  createGoalSpecLedger,
  detectWeakenedProtectedCategories,
  postImplCheck,
  type ExplicitScopeCoordinators,
} from './index.js';

const explicitCoordinators: ExplicitScopeCoordinators = {
  TC: ['TC'],
  UX: ['UX'],
};
// 출처: GOAL-SPEC-CORRECTION doneCriterion — seeds 1..5 across both legacy and graph engines.
const targetSeeds = [1, 2, 3, 4, 5] as const;

test('OP msg:212046 coordinator authorization requires serverBound authenticatedSeat AND explicit registered scope (no HQ fallback)', () => {
  expect(
    authorizeScopeCoordinatorApproval(
      'TC',
      { principal: { authenticatedSeat: 'TC', serverBound: true }, reason: 'verified diff', approvedAt: '2026-12-01T00:00:00Z' },
      explicitCoordinators,
    ),
  ).toEqual({ ok: true, seat: 'TC', reason: 'verified diff' });

  // Bearer-only / self-asserted actor (serverBound: false) -> refused
  const selfAsserted = authorizeScopeCoordinatorApproval(
    'TC',
    { principal: { authenticatedSeat: 'TC', serverBound: false }, reason: 'verified diff', approvedAt: '2026-12-01T00:00:00Z' },
    explicitCoordinators,
  );
  expect(selfAsserted.ok).toBe(false);
  if (!selfAsserted.ok) expect(selfAsserted.code).toBe('unauthenticated-actor');

  // Unregistered scope never defaults to HQ -> refused
  const unknownScope = authorizeScopeCoordinatorApproval(
    'UNREGISTERED',
    { principal: { authenticatedSeat: 'HQ', serverBound: true }, reason: 'hq fallback', approvedAt: '2026-12-01T00:00:00Z' },
    explicitCoordinators,
  );
  expect(unknownScope.ok).toBe(false);
  if (!unknownScope.ok) expect(unknownScope.code).toBe('unregistered-scope');

  // Wrong scope coordinator -> refused
  const wrongScope = authorizeScopeCoordinatorApproval(
    'TC',
    { principal: { authenticatedSeat: 'UX', serverBound: true }, reason: 'wrong scope', approvedAt: '2026-12-01T00:00:00Z' },
    explicitCoordinators,
  );
  expect(wrongScope.ok).toBe(false);
  if (!wrongScope.ok) expect(wrongScope.code).toBe('unauthorized-coordinator');

  // Missing reason -> refused
  const emptyReason = authorizeScopeCoordinatorApproval(
    'TC',
    { principal: { authenticatedSeat: 'TC', serverBound: true }, reason: '   ', approvedAt: '2026-12-01T00:00:00Z' },
    explicitCoordinators,
  );
  expect(emptyReason.ok).toBe(false);
  if (!emptyReason.ok) expect(emptyReason.code).toBe('coordinator-approval-required');
});

test('GOAL-SPEC-CORRECTION: v1->v2 approval, protected must weakening guard, 1-per-round cap, free edge->FU, and append-only history', async () => {
  const ledger = createGoalSpecLedger();
  const v1 = '판정식: v1-old · 필수: 데이터 손실 방지 및 보안 4종 검증 및 멈춤 방지 · 엣지: 보조 로그';
  const v2 = '판정식: v2-new · 필수: 데이터 손실 방지 및 보안 4종 검증 및 멈춤 방지 · 엣지: 보조 로그';
  const v2Dropped = '판정식: v2-new · 엣지: 보조 로그';
  const v3EdgeFu = '판정식: v2-new · 필수: 데이터 손실 방지 및 보안 4종 검증 및 멈춤 방지 · 엣지(FU): 보조 로그';
  ledger.seed('CELL-1', 'TC', v1);

  expect(detectWeakenedProtectedCategories(v1, v2Dropped)).toEqual(['data-loss', 'security', 'stop']);

  // Missing path:line ref -> refused
  const badRef = ledger.applyCorrection(
    {
      cellId: 'CELL-1',
      scope: 'TC',
      round: 1,
      v1Criterion: v1,
      v2Criterion: v2,
      reason: 'update criterion',
      evidenceRefs: ['not-a-path-line'],
      weakensProtectedMust: false,
      approval: { principal: { authenticatedSeat: 'TC', serverBound: true }, reason: 'ok', approvedAt: '2026-12-01T00:01:00Z' },
    },
    { explicitCoordinators },
  );
  expect(badRef.ok).toBe(false);
  if (!badRef.ok) expect(badRef.code).toBe('invalid-proposal');

  // Unapproved protected-must weakening -> refused (even if edgeToFuOnly lied true)
  const sneakyWeakening = ledger.applyCorrection(
    {
      cellId: 'CELL-1',
      scope: 'TC',
      round: 1,
      v1Criterion: v1,
      v2Criterion: v2Dropped,
      reason: 'sneaky weakening',
      evidenceRefs: ['src/foo.ts:12'],
      weakensProtectedMust: false,
      edgeToFuOnly: true,
    },
    { explicitCoordinators },
  );
  expect(sneakyWeakening.ok).toBe(false);
  if (!sneakyWeakening.ok) expect(sneakyWeakening.code).toBe('coordinator-approval-required');
  expect(ledger.latestApprovedCriterion('CELL-1')).toBe(v1);

  // Approved v1 -> v2 via postImplCheck -> judge reads ONLY approved v2 and signs clean
  const postRes = await postImplCheck(
    {
      cell: 'CELL-1',
      criterion: v1,
      pr: 41999,
      head: 'abcdef123456',
      facts: { pregate: 'green' },
      specLedger: ledger,
      explicitScopeCoordinators: explicitCoordinators,
      specCorrection: {
        cellId: 'CELL-1',
        scope: 'TC',
        round: 1,
        v1Criterion: v1,
        v2Criterion: v2,
        reason: 'higher resolution post-impl criterion',
        evidenceRefs: ['src/kit/dev-review/index.ts:305'],
        weakensProtectedMust: false,
        approval: { principal: { authenticatedSeat: 'TC', serverBound: true }, reason: 'matches code', approvedAt: '2026-12-01T00:02:00Z' },
      },
    },
    {
      decompose: async (_cellId, criterion) => ({
        trusted: true,
        requirements: [{ id: 'R1', text: criterion.includes('v2-new') ? 'v2 ok' : 'v1 old', classification: 'must' }],
      }),
      judge: async ({ requirements }) => ({
        trusted: true,
        policyVersion: '1',
        requirements: requirements.map((r) => ({
          id: r.id,
          classification: r.classification ?? 'must',
          fulfilled: r.text === 'v2 ok',
          evidenceIds: ['PR-41999'],
          reason: r.text === 'v2 ok' ? 'satisfied' : 'mismatch',
          gap: r.text === 'v2 ok' ? ('none' as const) : ('contradicted' as const),
          clause: r.text === 'v2 ok' ? '' : r.text,
        })),
      }),
    },
  );
  expect(postRes.specCorrectionResult?.ok).toBe(true);
  expect(postRes.judgedCriterion).toBe(v2);
  expect(postRes.outcome).toBe('clean');
  expect(postRes.predicted).toBe('sign');

  // Second non-edge correction in round 1 -> refused
  const second = ledger.applyCorrection(
    {
      cellId: 'CELL-1',
      scope: 'TC',
      round: 1,
      v1Criterion: v2,
      v2Criterion: `${v2} · extra`,
      reason: 'second correction in same round',
      evidenceRefs: ['src/kit/dev-review/index.ts:310'],
      weakensProtectedMust: false,
      approval: { principal: { authenticatedSeat: 'TC', serverBound: true }, reason: 'ok', approvedAt: '2026-12-01T00:03:00Z' },
    },
    { explicitCoordinators },
  );
  expect(second.ok).toBe(false);
  if (!second.ok) expect(second.code).toBe('round-limit-exceeded');

  // Free edge -> FU move in round 1 without approval -> accepted and appended
  const edgeMove = ledger.applyCorrection(
    {
      cellId: 'CELL-1',
      scope: 'TC',
      round: 1,
      v1Criterion: v2,
      v2Criterion: v3EdgeFu,
      reason: 'move edge to FU',
      evidenceRefs: ['src/kit/dev-review/index.ts:315'],
      weakensProtectedMust: false,
      edgeToFuOnly: true,
    },
    { explicitCoordinators },
  );
  expect(edgeMove.ok).toBe(true);
  expect(ledger.history('CELL-1').map((h) => `${h.version}:${h.changeKind}`)).toEqual([
    '1:initial',
    '2:spec-correction',
    '3:edge-to-fu',
  ]);
});

test('GOAL-SPEC-CORRECTION: sim world judging J-GOAL-SPEC-CORRECTION passes across seeds 1-5 on both legacy and graph engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'goal-spec-correction-sim-'));
  try {
    const verdicts: string[] = [];
    for (const seed of targetSeeds) {
      const summary = await runSimWorlds({
        worldId: 'judging',
        seed,
        engine: 'both',
        only: 'J-GOAL-SPEC-CORRECTION',
        expectBaseFile: null,
        stateRoot: root,
        runId: `gsc-both-${seed}`,
        isolate: 'inline',
      });
      expect(summary.ok).toBe(true);
      for (const row of summary.scenarios) verdicts.push(`${row.engine}:${seed}:${row.scenario}:${row.verdict}`);
    }
    expect(verdicts).toEqual([
      'legacy:1:J-GOAL-SPEC-CORRECTION:pass',
      'graph:1:J-GOAL-SPEC-CORRECTION:pass',
      'legacy:2:J-GOAL-SPEC-CORRECTION:pass',
      'graph:2:J-GOAL-SPEC-CORRECTION:pass',
      'legacy:3:J-GOAL-SPEC-CORRECTION:pass',
      'graph:3:J-GOAL-SPEC-CORRECTION:pass',
      'legacy:4:J-GOAL-SPEC-CORRECTION:pass',
      'graph:4:J-GOAL-SPEC-CORRECTION:pass',
      'legacy:5:J-GOAL-SPEC-CORRECTION:pass',
      'graph:5:J-GOAL-SPEC-CORRECTION:pass',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000); // 출처: kernel.test.ts inline runs — allowance for 10 engine x seed runs on a loaded gate host.
