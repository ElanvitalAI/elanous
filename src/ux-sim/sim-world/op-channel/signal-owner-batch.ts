// SIM-WORLD op-channel · OP-SIGNAL-OWNER-BATCH (0.4.2 P0 · CEO 12-01).
// Verifies 4-rule alignment (liaison-map / cos-door / upward-mail / steward-mail), synthetic-clock 14m/15m/30m batching,
// loop commitment/status -> real ContextBus, CEO/P0 immediate wake only (non-urgent individual OP turns = 0),
// duplicate/missing-owner/loop-delay handling, writer lease preservation (RNR-ACTION-RIGHTS, AGENT-INBOX-SCHEDULER),
// 3 required failure paths (bus write failure + recovery, concurrent burst, restart persistence), and same-window KPIs
// with explicit CEO baseline separation across seeds 1-5 and both engines (legacy + graph).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { busPost } from '../../../op-context-bus/bus.js';
import {
  checkFourRuleAlignment,
  measureOpSignalWindowKpi,
  SignalOwnerBatchEngine,
} from '../../../kit/mail-door/signal-owner-batch.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const msPerMinute = 60_000;
const msPerHour = 3_600_000;

async function runOpSignalOwnerBatch(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const alignment = checkFourRuleAlignment();
  if (!alignment.ok) return fail('four-rule-alignment', alignment);

  const root = mkdtempSync(join(tmpdir(), `sim-op-signal-s${ctx.seed}-`));
  try {
    const dbPath = join(root, 'batch.db');
    const busRoot = join(root, 'bus');
    let clock = Date.parse('2026-12-01T00:00:00Z') + ctx.seed * msPerHour;
    let stewardAge = 0;
    let failNextBusWrite = true;

    const openEngine = () => new SignalOwnerBatchEngine({
      dbPath,
      busStateRoot: busRoot,
      nowMs: () => clock,
      stewardAgeMs: () => stewardAge,
      busWriter: (stateRoot, input, bo) => {
        if (failNextBusWrite && input.key === `status:fault-s${ctx.seed}`) {
          failNextBusWrite = false;
          throw new Error('injected bus write failure');
        }
        busPost(stateRoot, input, bo);
      },
    });

    const owners = ['TC', 'DSP', 'COS', 'JUDGE-BUTLER'] as const;
    const pickOwner = (): string => owners[Math.floor(ctx.random() * owners.length)]!;

    const first = openEngine();
    try {
      // Preserve existing writers untouched
      first.preserveWriter('RNR-ACTION-RIGHTS', 'HAND-04');
      first.preserveWriter('AGENT-INBOX-SCHEDULER', 'HAND-08');

      // 1) Hand questions -> primary owners + missing owner fallback (never wake OP)
      for (let i = 0; i < 6; i++) {
        const res = first.ingest({
          id: `hq-${ctx.seed}-${i}`,
          kind: 'hand_question',
          from: `HAND-0${i + 1}`,
          targetOwner: i === 5 ? 'NO-SUCH-OWNER' : pickOwner(),
          body: `hand question ${i}`,
        });
        if (res.wokeOp) return fail('hand-question-woke-op', res);
        if (i === 5 && (res.action !== 'owner_fallback' || res.target !== 'COS')) {
          return fail('missing-owner-fallback', res);
        }
      }

      // 2) Loop commitment & status -> ContextBus (0 OP mail) + 1 injected bus write failure
      const lc = first.ingest({
        id: `commit-${ctx.seed}`,
        kind: 'loop_commitment',
        from: 'DSP',
        owner: 'DSP',
        doneWhen: 'b-00mx3z6cjs-d68d7a verified',
        correlationKey: `commit:s${ctx.seed}`,
        body: 'block-clock operational repair',
      });
      if (lc.action !== 'bus_posted' || lc.wokeOp) return fail('loop-commitment-bus', lc);

      const lsFail = first.ingest({
        id: `status-fail-${ctx.seed}`,
        kind: 'loop_status',
        from: 'GUARDIAN',
        correlationKey: `status:fault-s${ctx.seed}`,
        body: 'loop heartbeat under injected bus fault',
      });
      if (lsFail.action !== 'bus_deferred_retry' || lsFail.wokeOp) return fail('bus-write-fault', lsFail);

      const lsOk = first.ingest({
        id: `status-ok-${ctx.seed}`,
        kind: 'loop_status',
        from: 'TRAIN-MANAGER',
        correlationKey: `status:ok-s${ctx.seed}`,
        body: 'land train healthy',
      });
      if (lsOk.action !== 'bus_posted' || lsOk.wokeOp) return fail('loop-status-bus', lsOk);

      // 3) Unresolved decisions + concurrent duplicate burst + early-resolved decision
      const decKeep = first.ingest({
        id: `dec-keep-${ctx.seed}`,
        kind: 'decision',
        from: 'HAND-03',
        targetOwner: 'DSP',
        correlationKey: `dec:keep-s${ctx.seed}`,
        body: 'unresolved decision for 30m batch',
      });
      const decDup1 = first.ingest({
        id: `dec-dup1-${ctx.seed}`,
        kind: 'decision',
        from: 'HAND-03',
        targetOwner: 'DSP',
        correlationKey: `dec:keep-s${ctx.seed}`,
        body: 'concurrent duplicate 1',
      });
      const decDup2 = first.ingest({
        id: `dec-dup2-${ctx.seed}`,
        kind: 'decision',
        from: 'HAND-03',
        targetOwner: 'DSP',
        correlationKey: `dec:keep-s${ctx.seed}`,
        body: 'concurrent duplicate 2',
      });
      const decFast = first.ingest({
        id: `dec-fast-${ctx.seed}`,
        kind: 'decision',
        from: 'HAND-04',
        targetOwner: 'TC',
        correlationKey: `dec:fast-s${ctx.seed}`,
        body: 'resolved before 15m',
      });
      if (decKeep.wokeOp || decFast.wokeOp || decDup1.action !== 'deduplicated' || decDup2.action !== 'deduplicated') {
        return fail('decision-dedupe', { decKeep, decDup1, decDup2, decFast });
      }

      // Resolve fast decision at t+10m
      clock += 10 * msPerMinute;
      if (!first.resolveDecision(`dec:fast-s${ctx.seed}`)) return fail('resolve-fast', 'failed to resolve');

      // t+14m: unresolved decision MUST NOT escalate yet; failed bus write recovers on sweep
      clock += 4 * msPerMinute;
      const sweep14 = first.sweep();
      if (sweep14.escalatedCount !== 0 || sweep14.batchFlushed || sweep14.busRecoveredCount !== 1) {
        return fail('sweep-14m', sweep14);
      }

      // t+15m: unresolved decision escalates into pending 30m batch (NOT individual OP turn)
      clock += 1 * msPerMinute;
      const sweep15 = first.sweep();
      if (sweep15.escalatedCount !== 1 || sweep15.batchFlushed) {
        return fail('sweep-15m', sweep15);
      }

      // CEO & P0 -> immediate wake
      const ceo = first.ingest({ id: `ceo-${ctx.seed}`, kind: 'ceo', from: 'CEO', body: 'urgent CEO check' });
      const p0 = first.ingest({ id: `p0-${ctx.seed}`, kind: 'p0', from: 'GUARDIAN', body: 'urgent P0 alert' });
      if (!ceo.wokeOp || !p0.wokeOp) return fail('ceo-p0-immediate', { ceo, p0 });

      // Inject loop delay at t+20m
      clock += 5 * msPerMinute;
      stewardAge = 20 * msPerMinute;
      const sweepDelay = first.sweep();
      if (!sweepDelay.loopDelayObserved || sweepDelay.batchFlushed) {
        return fail('loop-delay-sweep', sweepDelay);
      }
    } finally {
      first.close();
    }

    // 4) Restart injection at t+30m: reopen SQLite DB & ContextBus -> pending batch flushes cleanly as ONE card
    stewardAge = 0;
    clock += 10 * msPerMinute;
    const restarted = openEngine();
    try {
      const sweep30 = restarted.sweep();
      if (!sweep30.batchFlushed || sweep30.flushedIds.join(',') !== `dec-keep-${ctx.seed}`) {
        return fail('restart-30m-flush', sweep30);
      }

      const snap = restarted.snapshot();
      if (snap.nonUrgentIndividualOpTurns !== 0) return fail('non-urgent-individual-turns', snap.nonUrgentIndividualOpTurns);
      if (snap.immediateWakes !== 2 || snap.batchWakes !== 1) return fail('wake-counts', { immediate: snap.immediateWakes, batch: snap.batchWakes });
      if (snap.busItems.length !== 3) return fail('bus-items-count', snap.busItems.length);
      if (snap.outbox.some(o => o.delivered_ms === null)) return fail('bus-outbox-undelivered', snap.outbox);
      if (snap.writers['RNR-ACTION-RIGHTS'] !== 'HAND-04' || snap.writers['AGENT-INBOX-SCHEDULER'] !== 'HAND-08') {
        return fail('writers-not-preserved', snap.writers);
      }

      // 5) Same-window KPI check (1h window: 3 OP inbound deliveries [2 urgent + 1 30m batch], 3 mail-trigger / 12 total turns = 25%)
      const kpi = measureOpSignalWindowKpi({
        windowMs: msPerHour,
        opInboundCount: snap.immediateWakes + snap.batchWakes,
        mailTriggerTurns: snap.immediateWakes + snap.batchWakes,
        allTurns: 12,
      });
      if (!kpi.meetsTargets || kpi.ceoBaseline.source !== 'CEO제시 기준선') {
        return fail('kpi-check', kpi);
      }

      // Record deterministic summary for legacy/graph replay equality
      ctx.recorder.event('op-signal-owner-batch.receipt', {
        seed: ctx.seed,
        rules: alignment.rules,
        immediateWakes: snap.immediateWakes,
        batchWakes: snap.batchWakes,
        nonUrgentIndividualOpTurns: snap.nonUrgentIndividualOpTurns,
        busItems: snap.busItems.length,
        writers: snap.writers,
        kpi: {
          opInboundPerHour: kpi.opInboundPerHour,
          mailTriggerTurnRatio: kpi.mailTriggerTurnRatio,
          meetsTargets: kpi.meetsTargets,
          ceoBaseline: kpi.ceoBaseline,
        },
      });
      return { ok: true };
    } finally {
      restarted.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OP-SIGNAL-OWNER-BATCH',
    title: 'OP-SIGNAL-OWNER-BATCH: 4-rule alignment, 14m/15m/30m batch, loop bus, CEO/P0 immediate, fault+restart & KPI',
    run: runOpSignalOwnerBatch,
  },
];
