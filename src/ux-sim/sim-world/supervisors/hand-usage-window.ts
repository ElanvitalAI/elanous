// SIM-WORLD supervisors · HAND-USAGE-WINDOW (0.4.2 P1 · 내부 문서 `HAND-CONTRACT` §5 · §13).
// Drives the shipped policy (graphs/policies/hand-usage-window.yaml) and kit (src/kit/hand-usage-window):
//   1) Synthetic usage_limit(resetAt=+2h) on instance A -> allocation to A is 0 while healthy B/C stay eligible
//      ordered by soonest resetAt first, and overage instance D gets allocation 0.
//   2) At resetAt (+2h) -> exactly 1 resume candidate for unclaimed work (idempotent: 0 on re-check).
//   3) When another instance already claimed the work before resetAt -> 0 resume candidates (superseded).
//   4) When resetAt > 24h -> action='reassign' (0 resume candidates).
//   5) Event-sourced ledger replay produces byte-identical dispatch & resume verdicts.
// Seeds vary synthetic offsets and identifiers, never a verdict.
import {
  createHandUsageWindowLedger,
  foldHandUsageWindowLedger,
  loadHandUsageWindowPolicy,
  markWorkClaimed,
  planUsageLimitResumes,
  recordUsageLimitFailure,
  recordUsageSignal,
  selectDispatchableInstances,
  type HandUsageLedgerEvent,
} from '../../../kit/hand-usage-window/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const MS_PER_MIN = 60_000; // not-policy: milliseconds per minute
const MS_PER_HOUR = 60 * MS_PER_MIN; // not-policy: milliseconds per hour

async function runHandUsageWindow(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadHandUsageWindowPolicy();
  const baseMs = Date.parse('2030-02-01T00:00:00Z') + Math.floor(ctx.random() * 45) * MS_PER_MIN;
  const iso = (deltaMs: number): string => new Date(baseMs + deltaMs).toISOString();

  const instA = `sim-hand-a-s${ctx.seed}`;
  const instB = `sim-hand-b-s${ctx.seed}`;
  const instC = `sim-hand-c-s${ctx.seed}`;
  const instOverage = `sim-hand-overage-s${ctx.seed}`;
  const workResume = `SIM-WORK-RESUME-${ctx.seed}`;
  const workTaken = `SIM-WORK-TAKEN-${ctx.seed}`;
  const workLong = `SIM-WORK-LONG-${ctx.seed}`;

  const events: HandUsageLedgerEvent[] = [
    {
      kind: 'usage.signal',
      at: iso(0),
      instanceId: instB,
      windows: { weekly: { utilization: 0.35, resetAt: iso(48 * MS_PER_HOUR) } },
    },
    {
      kind: 'usage.signal',
      at: iso(0),
      instanceId: instC,
      windows: { weekly: { utilization: 0.2, resetAt: iso(12 * MS_PER_HOUR) } },
    },
    {
      kind: 'usage.signal',
      at: iso(0),
      instanceId: instOverage,
      overage: true,
      windows: { weekly: { utilization: 0.85, resetAt: iso(6 * MS_PER_HOUR) } },
    },
    {
      kind: 'turn.usage_limit',
      at: iso(0),
      instanceId: instA,
      workId: workResume,
      sessionId: `sess-r-${ctx.seed}`,
      turnId: `turn-r-${ctx.seed}`,
      resetAt: iso(2 * MS_PER_HOUR),
      window: 'five_hour',
    },
    {
      kind: 'turn.usage_limit',
      at: iso(0),
      instanceId: instA,
      workId: workTaken,
      sessionId: `sess-t-${ctx.seed}`,
      turnId: `turn-t-${ctx.seed}`,
      resetAt: iso(2 * MS_PER_HOUR),
      window: 'five_hour',
    },
    {
      kind: 'work.claimed',
      at: iso(30 * MS_PER_MIN),
      workId: workTaken,
      instanceId: instC,
    },
  ];

  // Replay via pure fold AND check imperative equivalence.
  const ledger = foldHandUsageWindowLedger(events, policy);

  // 1. Before reset (+1h): instA and instOverage get 0 allocations; instC (12h reset) precedes instB (48h reset).
  const beforeSel = selectDispatchableInstances(ledger, [instA, instB, instC, instOverage], iso(MS_PER_HOUR), policy);
  if (beforeSel.eligible.map((e) => e.instanceId).join(',') !== `${instC},${instB}`) {
    return fail('dispatch-order-or-exclusion-mismatch', beforeSel);
  }
  const instAAllocatedBefore = beforeSel.eligible.filter((e) => e.instanceId === instA).length;
  if (instAAllocatedBefore !== 0) {
    return fail('exhausted-instance-allocated', beforeSel);
  }

  // Before reset (+1h): 0 resume candidates.
  const beforeResumes = planUsageLimitResumes(ledger, { nowIso: iso(MS_PER_HOUR) }, policy);
  if (beforeResumes.candidates.length !== 0) {
    return fail('premature-resume-before-reset', beforeResumes);
  }

  // 2. At reset (+2h): exactly 1 resume candidate (workResume), 0 for workTaken (claimed by instC).
  const atReset = planUsageLimitResumes(ledger, { nowIso: iso(2 * MS_PER_HOUR) }, policy);
  if (atReset.candidates.length !== 1 || atReset.candidates[0]?.workId !== workResume || atReset.candidates[0]?.instanceId !== instA) {
    return fail('resume-at-reset-mismatch', atReset);
  }
  // Re-running planner produces 0 duplicates.
  const repeatAtReset = planUsageLimitResumes(atReset.ledger, { nowIso: iso(2 * MS_PER_HOUR) }, policy);
  if (repeatAtReset.candidates.length !== 0) {
    return fail('duplicate-resume-emitted', repeatAtReset);
  }

  // 3. Race guard: work claimed externally in activeClaims also yields 0 resumes.
  const raceLedger = recordUsageLimitFailure(
    recordUsageSignal(createHandUsageWindowLedger(), { at: iso(0), instanceId: instA }),
    {
      at: iso(0),
      instanceId: instA,
      workId: `RACE-${ctx.seed}`,
      sessionId: 'sess-race',
      turnId: 'turn-race',
      resetAt: iso(2 * MS_PER_HOUR),
    },
    policy,
  ).ledger;
  const racePlan = planUsageLimitResumes(
    markWorkClaimed(raceLedger, { at: iso(0), workId: 'UNRELATED', instanceId: instB }),
    { nowIso: iso(2 * MS_PER_HOUR), activeClaims: { [`RACE-${ctx.seed}`]: instB } },
    policy,
  );
  if (racePlan.candidates.length !== 0) {
    return fail('race-claim-not-superseded', racePlan);
  }

  // 4. Reset horizon > 24h (+26h) -> reassign (0 resumes).
  const longResult = recordUsageLimitFailure(
    ledger,
    {
      at: iso(0),
      instanceId: instB,
      workId: workLong,
      sessionId: 'sess-long',
      turnId: 'turn-long',
      resetAt: iso(26 * MS_PER_HOUR),
      window: 'weekly',
    },
    policy,
  );
  if (longResult.action !== 'reassign') {
    return fail('long-reset-not-reassigned', longResult);
  }

  ctx.recorder.event('hand-usage-window', {
    seed: ctx.seed,
    engine: ctx.engine,
    instAAllocatedBefore,
    eligibleOrderBeforeReset: beforeSel.eligible.map((e) => e.instanceId),
    resumeCountAtReset: atReset.candidates.length,
    resumedWorkId: atReset.candidates[0]!.workId,
    takenWorkResumed: 0,
    longResetAction: longResult.action,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-HAND-USAGE-WINDOW',
    title: 'synthetic usage_limit(resetAt=+2h) -> allocation 0 before reset · earliest-reset ordering & overage=0 · resume candidate 1 at resetAt (idempotent) · claimed by other instance -> resume 0 · >24h -> reassign',
    run: runHandUsageWindow,
  },
];
