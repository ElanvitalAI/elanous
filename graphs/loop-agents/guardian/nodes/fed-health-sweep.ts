/**
 * FEDERATION-HEALTH-SWEEP-AUTONOMOUS — GUARDIAN's 30-minute autonomous federation health sweep nodes.
 *   bun graphs/loop-agents/guardian/nodes/fed-health-sweep.ts observe
 *   bun graphs/loop-agents/guardian/nodes/fed-health-sweep.ts recover
 *   bun graphs/loop-agents/guardian/nodes/fed-health-sweep.ts verify
 *   bun graphs/loop-agents/guardian/nodes/fed-health-sweep.ts autopsy
 *
 * Every mutation attributes actor = GUARDIAN (ELANOUS_ACTOR=GUARDIAN) and writes structured ledger & organ rows.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { effectiveInstanceRoot } from '../../../../src/instance/resolve.js';
import {
  autopsyFederationHealthSweep,
  loadFedHealthSweepPolicy,
  loadLiaisonRouting,
  observeFederationHealth,
  recoverFederationHealth,
  resolveGuardianActor,
  sweepObservationPath,
  verifyFederationHealthSweep,
  type SweepObservation,
} from '../../../../src/kit/fed-health-sweep/index.js';

const REPO_ROOT = resolve(import.meta.dir, '..', '..', '..', '..');

function resolveDecisionFromGraphContext(): string {
  const ctxPath = process.env.ELANOUS_GRAPH_CONTEXT;
  if (ctxPath && existsSync(ctxPath)) {
    try {
      const ctx = JSON.parse(readFileSync(ctxPath, 'utf8')) as {
        input?: { decision?: unknown };
        outputs?: Record<string, { choice?: unknown; outcome?: unknown }>;
      };
      if (typeof ctx.input?.decision === 'string' && ctx.input.decision) return ctx.input.decision;
      const judge = ctx.outputs?.['llm-judge'];
      if (typeof judge?.choice === 'string' && judge.choice) return judge.choice;
    } catch { /* fall through */ }
  }
  return process.env.ELANOUS_SWEEP_DECISION || 'execute-recover';
}

function runCli(): Record<string, unknown> {
  const step = process.argv[2] ?? '';
  const stateRoot = effectiveInstanceRoot();
  const now = new Date();
  const policy = loadFedHealthSweepPolicy(REPO_ROOT);
  const liaison = loadLiaisonRouting(REPO_ROOT);
  const actor = resolveGuardianActor('GUARDIAN');

  if (step === 'observe') {
    const obs = observeFederationHealth(stateRoot, now, policy, liaison, actor);
    return {
      outcome: 'ok',
      checked_count: obs.checkedCount,
      anomaly_count: obs.anomalyCount,
      recoverable_count: obs.recoverableCount,
      tailnet_human_needed: obs.tailnetHumanNeeded,
      stalled_loop_count: obs.stalledLoopCount,
      expired_lease_count: obs.expiredLeaseCount,
      spot_ghost_count: obs.spotGhostCount,
      permanent_ghost_count: obs.permanentGhostCount,
      answerable_block_count: obs.answerableBlockCount,
      grok_expiring_count: obs.grokExpiringCount,
      stale_clamp_count: obs.staleClampCount,
    };
  }

  if (step === 'recover' || step === 'escalate-only') {
    const obsPath = sweepObservationPath(stateRoot);
    const obs: SweepObservation = existsSync(obsPath)
      ? (JSON.parse(readFileSync(obsPath, 'utf8')) as SweepObservation)
      : observeFederationHealth(stateRoot, now, policy, liaison, actor);
    const decision = step === 'escalate-only' ? 'escalate-only' : resolveDecisionFromGraphContext();
    const rec = recoverFederationHealth(stateRoot, obs, decision, now, policy, actor);
    return {
      outcome: decision === 'escalate-only' || rec.unresolved.length === 0 ? 'ok' : 'fail',
      actor: rec.actor,
      actionCount: rec.actions.length,
      signalCount: rec.signals.length,
      unresolvedCount: rec.unresolved.length,
      ledgerPath: rec.ledgerPath,
      signalsPath: rec.signalsPath,
    };
  }

  if (step === 'verify') {
    const obsPath = sweepObservationPath(stateRoot);
    const obsMs = existsSync(obsPath)
      ? Date.parse((JSON.parse(readFileSync(obsPath, 'utf8')) as { at?: string }).at ?? '')
      : 0;
    return verifyFederationHealthSweep(stateRoot, Number.isFinite(obsMs) ? obsMs - 1_000 : 0);
  }

  if (step === 'autopsy') {
    return autopsyFederationHealthSweep(stateRoot, now);
  }

  return { outcome: 'error', error: `unknown step ${step} (observe · recover · verify · autopsy)` };
}

if (import.meta.main) {
  try {
    const out = runCli();
    // FED-HEALTH-JOINT-LEDGER: after every sweep's verify, the P0 rows of the OP ⊕ GUARDIAN joint ledger go to Telegram (one card
    // per fold_min · fail-soft — the ledger row is the record, Telegram only the CEO's glance)
    if (process.argv[2] === 'verify') {
      try {
        const { sendFedHealthTelegram } = await import('../../../../src/kit/fed-health-ledger/live.js');
        const tg = await sendFedHealthTelegram(effectiveInstanceRoot(), new Date());
        out.fedHealthTelegram = tg.sent ? `sent ${tg.count}` : tg.why;
      } catch { /* fail-soft */ }
    }
    console.log(JSON.stringify(out));
    if (out.outcome === 'error') process.exitCode = 1;
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
