// SIM-WORLD supervisors · NEXUS-OP-RESCUE-SIGNAL:
// Verifies 1m OP heartbeat stall detection, self-heal directives, ELS-HQ-ACTING escalation, and recovery logging.
import { join } from 'node:path';
import {
  createInitialOpRescueState,
  evaluateOpRescueLadder,
  loadNexusOpRescuePolicy,
  readOpRescueLedger,
  recordOpHeartbeat,
} from '../../../nexus/op-rescue-signal.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadNexusOpRescuePolicy();
  const ledgerPath = join(ctx.universeRoot, `op-rescue-s${ctx.seed}.jsonl`);
  const t0 = 1_800_000_000_000 + ctx.seed * 60_000;
  const seatId = `SEAT-OP-${ctx.seed}`;

  let state = createInitialOpRescueState(seatId);
  state = recordOpHeartbeat(state, {
    seatId,
    turnState: 'awaiting_approval',
    turnStartedAtMs: t0 - policy.turnDurationThresholdMs - 1_000,
    approvalWaitingSinceMs: t0 - policy.approvalWaitThresholdMs - 1_000,
    pendingMailCount: 2,
    lastMailProcessedAtMs: t0 - policy.mailStallWindowMs - 1_000,
    sentAtMs: t0 - 5_000,
  });

  const step1 = evaluateOpRescueLadder(state, t0, { policy, ledgerPath });
  state = step1.nextState;

  const t1 = t0 + policy.selfHealGraceMs + 1_000;
  const step2 = evaluateOpRescueLadder(state, t1, { policy, ledgerPath });
  state = step2.nextState;

  const t2 = t1 + policy.selfHealGraceMs + 1_000;
  const step3 = evaluateOpRescueLadder(state, t2, { policy, ledgerPath });
  state = step3.nextState;

  const t3 = t2 + 10_000;
  state = recordOpHeartbeat(state, {
    seatId,
    turnState: 'idle',
    pendingMailCount: 0,
    lastMailProcessedAtMs: t3 - 1_000,
    sentAtMs: t3 - 1_000,
  });
  const step4 = evaluateOpRescueLadder(state, t3, { policy, ledgerPath });

  const ledger = readOpRescueLedger(ledgerPath);
  const obs = {
    step1Stage: step1.stage,
    step1Directives: step1.directives,
    step2Attempt: step2.selfHealAttempt,
    step3Stage: step3.stage,
    step3Target: step3.escalationTarget,
    step4Stage: step4.stage,
    ledgerStages: ledger.map((e) => e.stage),
  };
  ctx.recorder.event('sup:nexus-op-rescue-signal', obs);

  const want = {
    step1Stage: 'self_heal_signal',
    step1Directives: [
      'checkpoint_and_resume_turn',
      'drain_approval_policy',
      'flush_mail_inbox',
    ],
    step2Attempt: 2,
    step3Stage: 'escalate_acting_op',
    step3Target: 'ELS-HQ-ACTING',
    step4Stage: 'recovered',
    ledgerStages: [
      'self_heal_signal',
      'self_heal_signal',
      'escalate_acting_op',
      'recovered',
    ],
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'nexus-op-rescue-signal-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-NEXUS-OP-RESCUE-SIGNAL',
    title:
      'Nexus OP rescue ladder detects approval/turn/heartbeat/mail stalls, emits self-heal signals, escalates to ELS-HQ-ACTING, and logs recovery',
    run: runScene,
  },
];
