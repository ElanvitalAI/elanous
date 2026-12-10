// OP-SIGNAL-OWNER-BATCH unit & synthetic-clock tests (4-rule alignment, 14m/15m/30m, bus, CEO/P0, failure paths, KPI).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCosDoorPolicy } from './cos-door.js';
import {
  checkFourRuleAlignment,
  measureOpSignalWindowKpi,
  SignalOwnerBatchEngine,
} from './signal-owner-batch.js';

const tempDirs: string[] = [];
const makeDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'op-signal-owner-batch-'));
  tempDirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('shipped cos-door.yaml, liaison-map.yaml, upward-mail.yaml, and steward-mail.yaml align on all 4 rules', () => {
  const policy = readCosDoorPolicy();
  expect(policy?.signalOwnerBatch).toBeDefined();
  expect(policy?.signalOwnerBatch?.ownerA).toBe('COS');
  expect(policy?.signalOwnerBatch?.subscriptionHandAssign).toBe('DSP');
  expect(policy?.signalOwnerBatch?.primaryQuestionOwners).toEqual(['TC', 'DSP', 'COS', 'JUDGE-BUTLER']);
  expect(policy?.signalOwnerBatch?.decisionEscalateAfterMin).toBe(15);
  expect(policy?.signalOwnerBatch?.batchWindowMin).toBe(30);

  const alignment = checkFourRuleAlignment();
  expect(alignment.issues).toEqual([]);
  expect(alignment.ok).toBe(true);
  expect(alignment.rules).toEqual({
    ownersAndResponsibilities: true,
    escalate15mBatch30m: true,
    loopBusCommitmentStatus: true,
    ceoP0ImmediateOnly: true,
  });
});

test('synthetic clock: 14m no-escalate, 15m unresolved -> 30m batch, loop bus, CEO/P0 immediate, missing owner & loop delay', () => {
  const root = makeDir();
  const oneMinute = 60_000;
  let clock = Date.parse('2026-12-01T00:00:00Z');
  let stewardAge = 0;

  const engine = new SignalOwnerBatchEngine({
    dbPath: join(root, 'state.db'),
    busStateRoot: join(root, 'bus'),
    nowMs: () => clock,
    stewardAgeMs: () => stewardAge,
  });

  try {
    // Existing writers preserved untouched
    engine.preserveWriter('RNR-ACTION-RIGHTS', 'HAND-04');
    engine.preserveWriter('AGENT-INBOX-SCHEDULER', 'HAND-08');

    // Hand questions -> primary owners or COS fallback (never wake OP)
    const q1 = engine.ingest({ id: 'q1', kind: 'hand_question', from: 'HAND-01', targetOwner: 'TC', body: 'build question' });
    expect(q1).toEqual({ signalId: 'q1', action: 'owner_routed', target: 'TC', wokeOp: false });
    const qMissing = engine.ingest({ id: 'q2', kind: 'hand_question', from: 'HAND-02', targetOwner: 'UNKNOWN-OWNER', body: 'orphan question' });
    expect(qMissing).toEqual({ signalId: 'q2', action: 'owner_fallback', target: 'COS', wokeOp: false });

    // Loop commitment & status -> ContextBus (0 OP mail)
    const lc = engine.ingest({
      id: 'lc1', kind: 'loop_commitment', from: 'DSP', body: 'block-clock repair commitment',
      owner: 'DSP', doneWhen: 'b-00mx3z6cjs-d68d7a verified', correlationKey: 'commit:block-clock',
    });
    const ls = engine.ingest({
      id: 'ls1', kind: 'loop_status', from: 'TRAIN-MANAGER', body: 'train green 5/5', correlationKey: 'status:train-1',
    });
    expect(lc).toEqual({ signalId: 'lc1', action: 'bus_posted', target: 'bus:OP', wokeOp: false });
    expect(ls).toEqual({ signalId: 'ls1', action: 'bus_posted', target: 'bus:OP', wokeOp: false });

    // Unresolved decisions (with duplicate concurrent burst)
    const d1 = engine.ingest({ id: 'd1', kind: 'decision', from: 'HAND-03', targetOwner: 'DSP', correlationKey: 'dec:alloc-1', body: 'need scope decision' });
    const d1Dup = engine.ingest({ id: 'd1-dup', kind: 'decision', from: 'HAND-03', targetOwner: 'DSP', correlationKey: 'dec:alloc-1', body: 'duplicate burst' });
    const d2 = engine.ingest({ id: 'd2', kind: 'decision', from: 'HAND-04', targetOwner: 'TC', correlationKey: 'dec:fast-close', body: 'resolved early' });
    expect(d1.wokeOp).toBe(false);
    expect(d1Dup.action).toBe('deduplicated');
    expect(d2.wokeOp).toBe(false);

    // Resolve d2 at t+10m
    clock += 10 * oneMinute;
    expect(engine.resolveDecision('dec:fast-close')).toBe(true);

    // At t+14m: d1 is 14m old -> NOT escalated
    clock += 4 * oneMinute;
    const sweep14 = engine.sweep();
    expect(sweep14.escalatedCount).toBe(0);
    expect(sweep14.batchFlushed).toBe(false);

    // At t+15m: d1 reaches 15m unresolved -> staged into 30m batch, NOT individual OP turn
    clock += 1 * oneMinute;
    const sweep15 = engine.sweep();
    expect(sweep15.escalatedCount).toBe(1);
    expect(sweep15.batchFlushed).toBe(false);

    // CEO & P0 -> immediate wake
    const ceo = engine.ingest({ id: 'ceo1', kind: 'ceo', from: 'CEO', body: 'immediate directive' });
    const p0 = engine.ingest({ id: 'p0-1', kind: 'p0', from: 'GUARDIAN', body: 'p0 incident' });
    expect(ceo).toEqual({ signalId: 'ceo1', action: 'op_immediate', target: 'OP', wokeOp: true });
    // seat_reader: organ (OP-SENDERS-REROUTE) — P0 wakes the OP organ through its captain intake (COS · door-tier:urgent)
    expect(p0).toEqual({ signalId: 'p0-1', action: 'op_immediate', target: 'COS', wokeOp: true });

    // Inject loop delay at t+20m -> observed without losing staged decision
    clock += 5 * oneMinute;
    stewardAge = 20 * oneMinute;
    const sweepDelay = engine.sweep();
    expect(sweepDelay.loopDelayObserved).toBe(true);
    expect(sweepDelay.batchFlushed).toBe(false);

    // Recover loop and advance to t+30m -> ONE consolidated 30m batch flush
    stewardAge = 0;
    clock += 10 * oneMinute;
    const sweep30 = engine.sweep();
    expect(sweep30.loopDelayObserved).toBe(false);
    expect(sweep30.batchFlushed).toBe(true);
    expect(sweep30.flushedIds).toEqual(['d1']);

    const snap = engine.snapshot();
    expect(snap.nonUrgentIndividualOpTurns).toBe(0);
    expect(snap.immediateWakes).toBe(2);
    expect(snap.batchWakes).toBe(1);
    expect(snap.busItems).toHaveLength(2);
    expect(snap.writers).toEqual({
      'AGENT-INBOX-SCHEDULER': 'HAND-08',
      'RNR-ACTION-RIGHTS': 'HAND-04',
    });
  } finally {
    engine.close();
  }
});

test('failure paths: bus write failure + recovery, concurrent duplicate signals, and restart durability', () => {
  const root = makeDir();
  const dbPath = join(root, 'state.db');
  const busRoot = join(root, 'bus');
  const oneMinute = 60_000;
  let clock = Date.parse('2026-12-01T01:00:00Z');
  let failBus = true;

  const makeEngine = () => new SignalOwnerBatchEngine({
    dbPath,
    busStateRoot: busRoot,
    nowMs: () => clock,
    busWriter: (stateRoot, input, bo) => {
      if (failBus) throw new Error('injected bus write failure');
      const { busPost } = require('../../op-context-bus/bus.js') as typeof import('../../op-context-bus/bus.js');
      busPost(stateRoot, input, bo);
    },
  });

  const first = makeEngine();
  try {
    // 1. Bus write failure injected -> deferred to durable outbox, zero silent loss
    const failed = first.ingest({
      id: 'bus-fail-1', kind: 'loop_status', from: 'GUARDIAN', body: 'host health check', correlationKey: 'status:fail-1',
    });
    expect(failed.action).toBe('bus_deferred_retry');
    expect(failed.error).toContain('injected bus write failure');

    // 2. Concurrent burst of duplicate signals -> single tracked decision + recorded duplicates
    const burst = ['c1', 'c2', 'c3'].map(id => first.ingest({
      id, kind: 'decision', from: 'HAND-09', targetOwner: 'JUDGE-BUTLER', correlationKey: 'dec:concurrent-1', body: 'concurrent burst',
    }));
    expect(burst.map(r => r.action)).toEqual(['owner_routed', 'deduplicated', 'deduplicated']);

    // Escalate at t+15m so it is pending in the 30m batch BEFORE restart
    clock += 15 * oneMinute;
    const preRestart = first.sweep();
    expect(preRestart.escalatedCount).toBe(1);
    expect(preRestart.batchFlushed).toBe(false);
  } finally {
    first.close();
  }

  // 3. Restart engine on same DB & bus root, heal bus writer, advance to t+30m -> both batch & failed bus write recover!
  failBus = false;
  clock += 15 * oneMinute;
  const restarted = makeEngine();
  try {
    const recovered = restarted.sweep();
    expect(recovered.busRecoveredCount).toBe(1);
    expect(recovered.batchFlushed).toBe(true);
    expect(recovered.flushedIds).toEqual(['c1']);

    const snap = restarted.snapshot();
    expect(snap.busItems).toHaveLength(1);
    expect(snap.outbox.every(o => o.delivered_ms !== null)).toBe(true);
    expect(snap.decisions[0]?.duplicate_count).toBe(2);
    expect(snap.nonUrgentIndividualOpTurns).toBe(0);
  } finally {
    restarted.close();
  }
});

test('same-window KPI distinguishes CEO baselines (33/h, 67%) from measured targets (<=10/h, <=30%)', () => {
  const kpi = measureOpSignalWindowKpi({
    windowMs: 3_600_000,
    opInboundCount: 4,
    mailTriggerTurns: 2,
    allTurns: 10,
  });
  expect(kpi.ceoBaseline).toEqual({
    source: 'CEO제시 기준선',
    opInboundPerHour: 33,
    mailTriggerTurnRatio: 0.67,
  });
  expect(kpi.targets).toEqual({
    opInboundPerHourMax: 10,
    mailTriggerTurnRatioMax: 0.3,
  });
  expect(kpi.opInboundPerHour).toBe(4);
  expect(kpi.mailTriggerTurnRatio).toBe(0.2);
  expect(kpi.meetsTargets).toBe(true);
});

test('KPI fails closed on missing, invalid or contradictory observations and does not round excess into green', () => {
  const valid = { windowMs: 3_600_000, opInboundCount: 10, mailTriggerTurns: 3, allTurns: 10 };
  expect(measureOpSignalWindowKpi(valid).meetsTargets).toBe(true);
  expect(measureOpSignalWindowKpi({ ...valid, windowMs: 3_599_000 }).meetsTargets).toBe(false);
  expect(measureOpSignalWindowKpi({ ...valid, mailTriggerTurns: 30001, allTurns: 100000 }).meetsTargets).toBe(false);
  for (const invalid of [
    { ...valid, windowMs: 0 }, { ...valid, windowMs: NaN },
    { ...valid, allTurns: 0, mailTriggerTurns: 0 },
    { ...valid, opInboundCount: -1 }, { ...valid, opInboundCount: 1.5 },
    { ...valid, mailTriggerTurns: 11 },
  ]) expect(() => measureOpSignalWindowKpi(invalid)).toThrow('invalid or insufficient');
});
