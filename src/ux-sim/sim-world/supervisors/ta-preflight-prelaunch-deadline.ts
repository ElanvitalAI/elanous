// SIM-WORLD supervisors · TA-PREFLIGHT-PRELAUNCH-DEADLINE:
// Verifies condition-4 code-default resolution and fail-closed over-cap WO launch refusal + ledger.
import { join } from 'node:path';
import type { TaPreflightEvidence } from '../../../task-agent/ta-preflight.js';
import {
  evaluatePrelaunchDeadlineGate,
  loadPrelaunchDeadlinePolicy,
  readPrelaunchRefusalLedger,
} from '../../../task-agent/preflight-prelaunch-deadline.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadPrelaunchDeadlinePolicy();
  const ledgerPath = join(ctx.universeRoot, 'prelaunch-refusals.jsonl');
  const sha = String(ctx.seed).padStart(40, '0');
  const digest = `sha256:${String(ctx.seed).padStart(64, 'a')}`;
  const nowMs = 1_750_000_000_000 + ctx.seed * 1000;

  const base: TaPreflightEvidence = {
    cardId: `card-sim-${ctx.seed}`,
    source: { requestedPin: sha, childHead: sha, privateRepo: true },
    image: { expectedDigest: digest, observedDigest: digest },
    workOrder: {
      cellId: 'TA-PREFLIGHT-PRELAUNCH-DEADLINE',
      boundary: 'src/task-agent/',
      budget: 'default-cap',
      contract: 'prelaunch cap contract',
      escalation: 'OP',
      unknownFields: [],
      owner: 'TC',
      card: `card-sim-${ctx.seed}`,
      noAutoMerge: true,
    },
    launchArgv: ['harness', 'say', '--no-auto-merge', '--', 'sim goal'],
    mergePolicy: { taLandEnv: false, liveMovesProposeLand: false },
    owner: { card: 'TC', lease: 'TC', pod: 'TC' },
    launch: { cardClaimed: false, activeSameGoalRuns: 0, opHoldActive: false },
    entrance: {
      name: 'hand',
      targetPathsValid: true,
      targetHostBound: true,
      groundingConfigured: false,
      groundingPolicy: { off: true, reason: 'sim policy off' },
    },
  };

  // 1. Omitted WO numeric limits -> code defaults resolve condition 4 to PASS (ADMITTED).
  const admitted = evaluatePrelaunchDeadlineGate(base, { policy, ledgerPath, nowMs });

  // 2. Over-cap WO -> REFUSED + recorded in refusal ledger.
  const overCap: TaPreflightEvidence = {
    ...base,
    workOrder: {
      ...base.workOrder!,
      budgetLimits: { timeSec: policy.maxWallClockSec + 100, usdCap: policy.maxUsdCap + 10 },
    },
  };
  const refused = evaluatePrelaunchDeadlineGate(overCap, { policy, ledgerPath, nowMs: nowMs + 100 });
  const ledger = readPrelaunchRefusalLedger(ledgerPath);

  const obs = {
    admittedDecision: admitted.decision,
    admittedCond4: admitted.report.conditions[3]?.status,
    refusedDecision: refused.decision,
    refusedReasons: refused.refusalEntry?.reasonCodes ?? [],
    ledgerCount: ledger.length,
  };
  ctx.recorder.event('sup:ta-preflight-prelaunch-deadline', obs);

  const want = {
    admittedDecision: 'ADMITTED',
    admittedCond4: 'PASS',
    refusedDecision: 'REFUSED',
    refusedReasons: ['wo_time_exceeds_max', 'wo_usd_exceeds_max'],
    ledgerCount: 1,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'ta-preflight-prelaunch-deadline-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-TA-PREFLIGHT-PRELAUNCH-DEADLINE',
    title:
      'TA preflight resolves missing WO numeric limits via code defaults and refuses over-cap WOs with a durable refusal ledger',
    run: runScene,
  },
];
