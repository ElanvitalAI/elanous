// SIM-WORLD supervisors · IMPL-EXISTING-PRECHECK:
// Verifies pre-implementation checks across merged PRs, open PRs, and main code produce deterministic verdicts and evidence lines.
import {
  buildPrecheckEvidenceRecord,
  evaluateImplExistingPrecheck,
  loadImplExistingPrecheckPolicy,
} from '../../../kit/impl-existing-precheck/index.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadImplExistingPrecheckPolicy();
  const nowMs = 1_800_000_000_000 + ctx.seed * 60_000;

  const existing = evaluateImplExistingPrecheck(
    {
      cellId: `CELL-LANDED-${ctx.seed}`,
      targetPaths: [`src/mod/landed-${ctx.seed}.ts`],
      keywords: ['landed-feature'],
      mergedPrs: [
        {
          number: 40000 + ctx.seed,
          title: `feat: CELL-LANDED-${ctx.seed} initial landing`,
          state: 'merged',
          files: [`src/mod/landed-${ctx.seed}.ts`],
        },
      ],
      openPrs: [],
      codeHits: [
        {
          path: `src/mod/landed-${ctx.seed}.ts`,
          line: 1,
          snippet: `// CELL-LANDED-${ctx.seed}`,
        },
      ],
    },
    { policy },
  );

  const partial = evaluateImplExistingPrecheck(
    {
      cellId: `CELL-INFLIGHT-${ctx.seed}`,
      targetPaths: [`src/mod/inflight-${ctx.seed}.ts`],
      keywords: ['inflight-feature'],
      mergedPrs: [],
      openPrs: [
        {
          number: 41000 + ctx.seed,
          title: `feat: CELL-INFLIGHT-${ctx.seed} open work`,
          state: 'open',
          files: [`src/mod/inflight-${ctx.seed}.ts`],
        },
      ],
      codeHits: [],
    },
    { policy },
  );

  const clean = evaluateImplExistingPrecheck(
    {
      cellId: `CELL-FRESH-${ctx.seed}`,
      targetPaths: [`src/mod/fresh-${ctx.seed}.ts`],
      keywords: ['brand-new-token'],
      mergedPrs: [],
      openPrs: [],
      codeHits: [],
    },
    { policy },
  );

  const rec = buildPrecheckEvidenceRecord(existing, nowMs);
  const obs = {
    existingVerdict: `${existing.verdict}:${existing.verdictKo}:${existing.recommendedAction}`,
    partialVerdict: `${partial.verdict}:${partial.verdictKo}:${partial.recommendedAction}`,
    cleanVerdict: `${clean.verdict}:${clean.verdictKo}:${clean.recommendedAction}`,
    evidenceRecorded:
      rec.evidenceLine.includes(`CELL-LANDED-${ctx.seed}`) &&
      rec.evidenceLine.includes(`#${40000 + ctx.seed}`),
  };
  ctx.recorder.event('sup:impl-existing-precheck', obs);

  const want = {
    existingVerdict: 'already_exists:이미 있음:verify_and_record_only',
    partialVerdict: 'partial:부분 있음:extend_or_wire',
    cleanVerdict: 'none:없음:implement_new',
    evidenceRecorded: true,
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'impl-existing-precheck-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-IMPL-EXISTING-PRECHECK',
    title:
      'Pre-implementation check evaluates merged PRs, open PRs, and main code into already_exists, partial, and none verdicts with evidence lines',
    run: runScene,
  },
];
