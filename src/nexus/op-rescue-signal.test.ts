import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createInitialOpRescueState,
  evaluateOpRescueLadder,
  loadNexusOpRescuePolicy,
  readOpRescueLedger,
  recordOpHeartbeat,
} from './op-rescue-signal.js';

const BASE_NOW_MS = 1_800_000_000_000;
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempLedger(): string {
  const d = mkdtempSync(join(tmpdir(), 'op-rescue-'));
  dirs.push(d);
  return join(d, 'op-rescue.jsonl');
}

describe('NEXUS-OP-RESCUE-SIGNAL', () => {
  test('loads declarative YAML policy cleanly', () => {
    const policy = loadNexusOpRescuePolicy();
    expect(policy.schema).toBe(1);
    expect(policy.heartbeatIntervalMs).toBe(60_000);
    expect(policy.approvalWaitThresholdMs).toBe(30_000);
    expect(policy.turnDurationThresholdMs).toBe(600_000);
    expect(policy.heartbeatSilenceThresholdMs).toBe(180_000);
    expect(policy.escalationTarget).toBe('ELS-HQ-ACTING');
  });

  test('detects approval wait (30s+), long turn (10m+), missing heartbeat (3m+), and mail backlog stall', () => {
    const policy = loadNexusOpRescuePolicy();
    const s0 = createInitialOpRescueState('SEAT-OP-MAIN');

    // Healthy heartbeat
    const sHealthy = recordOpHeartbeat(s0, {
      seatId: 'SEAT-OP-MAIN',
      turnState: 'idle',
      pendingMailCount: 0,
      lastMailProcessedAtMs: BASE_NOW_MS - 10_000,
      sentAtMs: BASE_NOW_MS - 5_000,
    });
    const evHealthy = evaluateOpRescueLadder(sHealthy, BASE_NOW_MS, { policy });
    expect(evHealthy.stalled).toBe(false);
    expect(evHealthy.stage).toBe('healthy');

    // Approval wait > 30s + long turn > 10m + mail backlog with 0 processed
    const sStuck = recordOpHeartbeat(s0, {
      seatId: 'SEAT-OP-MAIN',
      turnState: 'awaiting_approval',
      turnStartedAtMs: BASE_NOW_MS - policy.turnDurationThresholdMs - 5_000,
      approvalWaitingSinceMs: BASE_NOW_MS - policy.approvalWaitThresholdMs - 5_000,
      pendingMailCount: 4,
      lastMailProcessedAtMs: BASE_NOW_MS - policy.mailStallWindowMs - 5_000,
      sentAtMs: BASE_NOW_MS - 10_000,
    });
    const evStuck = evaluateOpRescueLadder(sStuck, BASE_NOW_MS, { policy });
    expect(evStuck.stalled).toBe(true);
    expect(evStuck.stage).toBe('self_heal_signal');
    expect(evStuck.reasons).toEqual([
      'approval_wait_stalled',
      'turn_duration_exceeded',
      'mail_backlog_stalled',
    ]);
    expect(evStuck.directives).toEqual([
      'checkpoint_and_resume_turn',
      'drain_approval_policy',
      'flush_mail_inbox',
    ]);

    // Heartbeat missing >= 3m
    const evSilent = evaluateOpRescueLadder(
      sHealthy,
      BASE_NOW_MS + policy.heartbeatSilenceThresholdMs + 10_000,
      { policy },
    );
    expect(evSilent.stalled).toBe(true);
    expect(evSilent.reasons).toContain('heartbeat_missing');
  });

  test('climbs rescue ladder from self-heal attempts to ELS-HQ-ACTING escalation and records recovery in ledger', () => {
    const policy = loadNexusOpRescuePolicy();
    const ledgerPath = tempLedger();
    let state = createInitialOpRescueState('SEAT-OP-MAIN');

    state = recordOpHeartbeat(state, {
      seatId: 'SEAT-OP-MAIN',
      turnState: 'tool_running',
      turnStartedAtMs: BASE_NOW_MS - 350_000,
      toolRunningSinceMs: BASE_NOW_MS - policy.toolRunThresholdMs - 10_000,
      pendingMailCount: 0,
      sentAtMs: BASE_NOW_MS - 5_000,
    });

    // Attempt 1
    const r1 = evaluateOpRescueLadder(state, BASE_NOW_MS, { policy, ledgerPath });
    expect(r1.stage).toBe('self_heal_signal');
    expect(r1.selfHealAttempt).toBe(1);
    expect(r1.directives).toEqual(['background_long_tool']);
    state = r1.nextState;

    // Within grace window: no duplicate attempt
    const rWait = evaluateOpRescueLadder(state, BASE_NOW_MS + 30_000, { policy, ledgerPath });
    expect(rWait.stage).toBe('self_heal_signal');
    expect(rWait.selfHealAttempt).toBe(1);
    state = rWait.nextState;

    // Attempt 2 after grace
    const t2 = BASE_NOW_MS + policy.selfHealGraceMs + 5_000;
    const r2 = evaluateOpRescueLadder(state, t2, { policy, ledgerPath });
    expect(r2.stage).toBe('self_heal_signal');
    expect(r2.selfHealAttempt).toBe(2);
    state = r2.nextState;

    // Escalate to ELS-HQ-ACTING after maxSelfHealAttempts exhausted + grace elapsed
    const t3 = t2 + policy.selfHealGraceMs + 5_000;
    const r3 = evaluateOpRescueLadder(state, t3, { policy, ledgerPath });
    expect(r3.stage).toBe('escalate_acting_op');
    expect(r3.escalationTarget).toBe('ELS-HQ-ACTING');
    state = r3.nextState;

    // Healthy heartbeat clears incident and logs recovery
    const t4 = t3 + 15_000;
    state = recordOpHeartbeat(state, {
      seatId: 'SEAT-OP-MAIN',
      turnState: 'idle',
      pendingMailCount: 0,
      lastMailProcessedAtMs: t4 - 1_000,
      sentAtMs: t4 - 1_000,
    });
    const r4 = evaluateOpRescueLadder(state, t4, { policy, ledgerPath });
    expect(r4.stalled).toBe(false);
    expect(r4.stage).toBe('recovered');
    expect(r4.nextState.selfHealAttempts).toBe(0);

    const ledger = readOpRescueLedger(ledgerPath);
    expect(ledger.map((e) => e.stage)).toEqual([
      'self_heal_signal',
      'self_heal_signal',
      'escalate_acting_op',
      'recovered',
    ]);
  });
});
