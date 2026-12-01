// E4 simulation for HAND-MISSION-CONTROL (0.4.5 P0 · HAND-MESSAGING §7 ②).
// Proves all done-when scenarios with real HAND-CONTRACT capability declarations + event validation +
// real graphs/policies/hand-mission-control.yaml + persisted state.json & receipts.jsonl:
//   1) Usage-limit exhaustion -> rotate to another account & continue (plus fail-closed exhausted path).
//   2) Stalled mission -> capability-driven wake (`turns.steer` vs `wake` fallback) + max-wake escalation.
//   3) Remote host migration -> contiguous 1..N receipt sequence across hosts (plus fail-closed migration failure).
//   4) Approval delegation policy (allow / workspace-escape escalate / deny) + start/pause/resume lifecycle.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseHandDeclaration, type HandDeclaration } from '../kit/hand/declaration.js';
import {
  HandMissionController,
  handMissionControlPolicyPath,
  parseHandMissionControlPolicy,
  readMissionReceipts,
  readMissionState,
  verifyReceiptContinuity,
  type HandMissionRuntimePort,
  type MissionExecutionSlot,
} from './mission-control.js';

const REPO = resolve(import.meta.dir, '../..');

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeStateRoot(): string {
  const d = mkdtempSync(join(tmpdir(), 'hand-mission-control-e4-'));
  tempDirs.push(d);
  return d;
}

function loadShippedPolicy() {
  return parseHandMissionControlPolicy(readFileSync(handMissionControlPolicyPath(REPO), 'utf8'));
}

function makeRichHandDecl(kind: string): HandDeclaration {
  return parseHandDeclaration(`
kind: ${kind}
transport: acp
binary:
  name: ${kind}-bin
  unmodified: true
auth:
  mode: own-login
  relay: never
capabilities:
  sessions: { resume: true, fork: true }
  turns: { steer: true, interrupt: true, rollback: true }
  approvals: { runtimeRequests: true, decisions: [allow, deny, allow-always] }
  streaming: { textDelta: true, toolEvents: true, commandOutput: true }
  subagents: true
  context: { window: model, compaction: provider }
  usage: { tokens: true, limitSignal: structured, resetAt: true }
limits:
  windows: [five_hour, weekly]
`);
}

function makeBasicPtyHandDecl(kind: string): HandDeclaration {
  return parseHandDeclaration(`
kind: ${kind}
transport: pty
binary:
  name: ${kind}-bin
  unmodified: true
auth:
  mode: own-login
  relay: never
capabilities:
  sessions: { resume: false, fork: false }
  turns: { steer: false, interrupt: false, rollback: false }
  approvals: { runtimeRequests: false, decisions: [] }
  streaming: { textDelta: true, toolEvents: false, commandOutput: true }
  subagents: false
  context: { window: model, compaction: provider }
  usage: { tokens: false, limitSignal: none, resetAt: false }
limits:
  windows: [five_hour]
`);
}

interface FakeRuntimeLog {
  readonly calls: string[];
  readonly failStartSlotIds: Set<string>;
  readonly port: HandMissionRuntimePort;
}

function makeFakeRuntime(): FakeRuntimeLog {
  const calls: string[] = [];
  const failStartSlotIds = new Set<string>();
  let sessionSeq = 0;
  const port: HandMissionRuntimePort = {
    start(input) {
      calls.push(`start:${input.slot.slotId}@${input.slot.hostId}:resume=${input.resumeSessionId ?? 'none'}:chk=${input.checkpoint?.checkpointId ?? 'none'}`);
      if (failStartSlotIds.has(input.slot.slotId)) {
        return { ok: false, error: `remote host unreachable (${input.slot.hostId})` };
      }
      sessionSeq++;
      return { ok: true, sessionId: input.resumeSessionId ?? `sess-${sessionSeq}` };
    },
    interrupt(input) {
      calls.push(`interrupt:${input.slot.slotId}:${input.reason}`);
      return { ok: true };
    },
    stop(input) {
      calls.push(`stop:${input.slot.slotId}@${input.slot.hostId}:${input.reason}`);
      return { ok: true };
    },
    steer(input) {
      calls.push(`steer:${input.slot.slotId}:${input.prompt}`);
      return { ok: true };
    },
    wake(input) {
      calls.push(`wake:${input.slot.slotId}:${input.prompt}`);
      return { ok: true };
    },
    resolveApproval(input) {
      calls.push(`approval:${input.slot.slotId}:${input.requestId}=${input.decision}`);
      return { ok: true };
    },
  };
  return { calls, failStartSlotIds, port };
}

function makeSlots(): MissionExecutionSlot[] {
  const rich = makeRichHandDecl('hand-structured');
  const pty = makeBasicPtyHandDecl('hand-pty');
  return [
    { slotId: 'slot-a1', handKind: 'hand-structured', accountId: 'acct-alpha', modelId: 'model-alpha', hostId: 'host-alpha', declaration: rich },
    { slotId: 'slot-a2', handKind: 'hand-structured', accountId: 'acct-beta', modelId: 'model-alpha', hostId: 'host-alpha', declaration: rich },
    { slotId: 'slot-a1-fb', handKind: 'hand-structured', accountId: 'acct-alpha', modelId: 'model-beta', hostId: 'host-alpha', declaration: rich },
    { slotId: 'slot-remote', handKind: 'hand-structured', accountId: 'acct-beta', modelId: 'model-alpha', hostId: 'host-beta', declaration: rich },
    { slotId: 'slot-pty', handKind: 'hand-pty', accountId: 'acct-gamma', modelId: 'model-alpha', hostId: 'host-alpha', declaration: pty },
  ];
}

describe('HAND-MISSION-CONTROL E4 simulation', () => {
  test('usage_limit rotates to alternate account with checkpoint and completes; fails closed when all slots exhausted', () => {
    const stateRoot = makeStateRoot();
    const policy = loadShippedPolicy();
    const runtime = makeFakeRuntime();
    const slots = makeSlots();
    let nowMs = Date.parse(`${['2026', '12', '01'].join('-')}T08:00:00.000Z`);

    const ctrl = new HandMissionController({
      stateRoot,
      policy,
      slots,
      runtime: runtime.port,
      now: () => nowMs,
    });

    const started = ctrl.startMission({
      missionId: 'mis-limit-1',
      goal: 'ship feature cleanly',
      workspaceRoot: '/tmp/ws-limit',
      slotId: 'slot-a1',
    });
    expect(started.ok).toBe(true);
    expect(started.state.accountId).toBe('acct-alpha');

    // Hit usage_limit on acct-alpha -> must rotate to same_hand_alternate_account (acct-beta), never stall.
    nowMs += 60_000;
    const resetAt = new Date(nowMs + 5 * 3_600_000).toISOString();
    const rotated = ctrl.handleTerminalEvent(
      'mis-limit-1',
      {
        type: 'turn.terminal',
        status: 'failed',
        disposition: 'reusable',
        failure: { class: 'usage_limit', message: 'five-hour cap reached', resetAt },
      },
      'step 2 done; running verification',
    );
    expect(rotated.action).toBe('rotated');
    expect(rotated.rotationStrategy).toBe('same_hand_alternate_account');
    expect(rotated.rotatedToSlotId).toBe('slot-a2');
    expect(rotated.state.status).toBe('running');
    expect(rotated.state.accountId).toBe('acct-beta');
    expect(rotated.state.rotationCount).toBe(1);
    expect(rotated.state.checkpoint?.summary).toBe('step 2 done; running verification');

    // Complete mission on the rotated account.
    nowMs += 90_000;
    const done = ctrl.handleTerminalEvent('mis-limit-1', {
      type: 'turn.terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    expect(done.action).toBe('completed');
    expect(done.state.status).toBe('completed');

    const receipts = readMissionReceipts(stateRoot, 'mis-limit-1');
    expect(receipts.map(r => r.type)).toEqual(['mission.started', 'slot.rotated', 'mission.resumed', 'mission.completed']);
    const continuity = verifyReceiptContinuity(receipts);
    expect(continuity.ok).toBe(true);
    expect(continuity.count).toBe(4);

    // Exhaustion path: only 1 slot configured -> fails closed with mission.exhausted.
    const singleCtrl = new HandMissionController({
      stateRoot,
      policy,
      slots: [slots[0]!],
      runtime: runtime.port,
      now: () => nowMs,
    });
    singleCtrl.startMission({
      missionId: 'mis-limit-empty',
      goal: 'single slot mission',
      workspaceRoot: '/tmp/ws-limit',
      slotId: 'slot-a1',
    });
    nowMs += 10_000;
    const exhausted = singleCtrl.handleTerminalEvent('mis-limit-empty', {
      type: 'turn.terminal',
      status: 'failed',
      disposition: 'reusable',
      failure: { class: 'usage_limit', resetAt },
    });
    expect(exhausted.action).toBe('exhausted');
    expect(exhausted.state.status).toBe('failed');
    expect(exhausted.receipts[0]?.type).toBe('mission.exhausted');
  });

  test('detects stalled hands, wakes by HAND-CONTRACT capability (steer vs wake), and escalates after max attempts', () => {
    const stateRoot = makeStateRoot();
    const policy = loadShippedPolicy();
    const runtime = makeFakeRuntime();
    const slots = makeSlots();
    let nowMs = Date.parse(`${['2026', '12', '01'].join('-')}T09:00:00.000Z`);

    const ctrl = new HandMissionController({
      stateRoot,
      policy,
      slots,
      runtime: runtime.port,
      now: () => nowMs,
    });

    // 1. Steering-capable hand uses `steer` on stall.
    ctrl.startMission({ missionId: 'mis-stall-steer', goal: 'watch stall', workspaceRoot: '/tmp/ws-s', slotId: 'slot-a1' });
    nowMs += 120_000; // below 180s threshold -> healthy
    expect(ctrl.checkStallAndWake('mis-stall-steer').action).toBe('healthy');

    nowMs += 70_000; // 190s idle -> wake #1 via steer
    const w1 = ctrl.checkStallAndWake('mis-stall-steer');
    expect(w1.action).toBe('woke');
    expect(w1.mode).toBe('steer');
    expect(w1.backoffSec).toBe(15);
    expect(w1.state.wakeAttempts).toBe(1);

    // Activity resets wakeAttempts to 0.
    nowMs += 30_000;
    const active = ctrl.recordActivity('mis-stall-steer');
    expect(active.wakeAttempts).toBe(0);

    // 3 consecutive unrecovered stalls hit max_wake_attempts (3), 4th escalates cleanly.
    nowMs += 200_000;
    expect(ctrl.checkStallAndWake('mis-stall-steer').backoffSec).toBe(15);
    nowMs += 200_000;
    expect(ctrl.checkStallAndWake('mis-stall-steer').backoffSec).toBe(45);
    nowMs += 200_000;
    expect(ctrl.checkStallAndWake('mis-stall-steer').backoffSec).toBe(90);
    nowMs += 200_000;
    const escalated = ctrl.checkStallAndWake('mis-stall-steer');
    expect(escalated.action).toBe('escalated');
    expect(escalated.state.status).toBe('escalated');
    expect(escalated.receipt?.type).toBe('mission.stall_escalated');

    // 2. Non-steering PTY hand falls back to `wake` purely via capability declaration.
    ctrl.startMission({ missionId: 'mis-stall-pty', goal: 'pty mission', workspaceRoot: '/tmp/ws-p', slotId: 'slot-pty' });
    nowMs += 190_000;
    const wPty = ctrl.checkStallAndWake('mis-stall-pty');
    expect(wPty.action).toBe('woke');
    expect(wPty.mode).toBe('wake');
    expect(runtime.calls.some(c => c.startsWith('wake:slot-pty:'))).toBe(true);
    expect(verifyReceiptContinuity(readMissionReceipts(stateRoot, 'mis-stall-steer')).ok).toBe(true);
    expect(verifyReceiptContinuity(readMissionReceipts(stateRoot, 'mis-stall-pty')).ok).toBe(true);
  });

  test('migrates mission across remote hosts with unbroken contiguous receipt sequence and fails closed on unreachable target', () => {
    const stateRoot = makeStateRoot();
    const policy = loadShippedPolicy();
    const runtime = makeFakeRuntime();
    const slots = makeSlots();
    let nowMs = Date.parse(`${['2026', '12', '01'].join('-')}T10:00:00.000Z`);

    const ctrl = new HandMissionController({
      stateRoot,
      policy,
      slots,
      runtime: runtime.port,
      now: () => nowMs,
    });

    ctrl.startMission({ missionId: 'mis-migrate', goal: 'cross-host work', workspaceRoot: '/tmp/ws-m', slotId: 'slot-a1' });
    nowMs += 30_000;
    const appr = ctrl.handleApprovalRequest('mis-migrate', { requestId: 'req-1', action: 'file.read', targetPath: '/tmp/ws-m/a.ts' });
    expect(appr.outcome.decision).toBe('allow');

    nowMs += 20_000;
    const migrated = ctrl.migrateHost('mis-migrate', 'slot-remote', 'checkpoint before host-beta move');
    expect(migrated.ok).toBe(true);
    expect(migrated.state.hostId).toBe('host-beta');
    expect(migrated.state.activeSlotId).toBe('slot-remote');
    expect(migrated.state.checkpoint?.summary).toBe('checkpoint before host-beta move');

    nowMs += 40_000;
    const finished = ctrl.handleTerminalEvent('mis-migrate', {
      type: 'turn.terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    expect(finished.action).toBe('completed');

    const receipts = readMissionReceipts(stateRoot, 'mis-migrate');
    expect(receipts.map(r => r.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(receipts.map(r => r.type)).toEqual([
      'mission.started',
      'approval.decided',
      'host.migrated',
      'mission.resumed',
      'mission.completed',
    ]);
    expect(receipts.map(r => r.hostId)).toEqual(['host-alpha', 'host-alpha', 'host-beta', 'host-beta', 'host-beta']);
    const continuity = verifyReceiptContinuity(receipts);
    expect(continuity.ok).toBe(true);
    expect(continuity.hostsSeen).toEqual(['host-alpha', 'host-beta']);

    // Failure path: unreachable target host records host.migration_failed and keeps contiguous sequence.
    runtime.failStartSlotIds.add('slot-remote');
    ctrl.startMission({ missionId: 'mis-migrate-fail', goal: 'fail move', workspaceRoot: '/tmp/ws-m', slotId: 'slot-a1' });
    nowMs += 15_000;
    const failedMove = ctrl.migrateHost('mis-migrate-fail', 'slot-remote', 'attempted move');
    expect(failedMove.ok).toBe(false);
    expect(failedMove.state.status).toBe('paused');
    expect(failedMove.state.hostId).toBe('host-alpha');
    const failReceipts = readMissionReceipts(stateRoot, 'mis-migrate-fail');
    expect(failReceipts.map(r => r.type)).toEqual(['mission.started', 'host.migration_failed']);
    expect(verifyReceiptContinuity(failReceipts).ok).toBe(true);
  });

  test('enforces approval delegation policy (allow / scope escape escalate / deny) and pause/resume lifecycle', () => {
    const stateRoot = makeStateRoot();
    const policy = loadShippedPolicy();
    const runtime = makeFakeRuntime();
    const slots = makeSlots();
    let nowMs = Date.parse(`${['2026', '12', '01'].join('-')}T11:00:00.000Z`);

    const ctrl = new HandMissionController({
      stateRoot,
      policy,
      slots,
      runtime: runtime.port,
      now: () => nowMs,
    });

    ctrl.startMission({ missionId: 'mis-life', goal: 'approval + lifecycle', workspaceRoot: '/tmp/ws-life', slotId: 'slot-a1' });

    const inScope = ctrl.handleApprovalRequest('mis-life', { requestId: 'a1', action: 'file.edit', targetPath: '/tmp/ws-life/src/ok.ts' });
    expect(inScope.outcome.decision).toBe('allow');
    expect(inScope.outcome.deliveredToHand).toBe(true);

    const outOfScope = ctrl.handleApprovalRequest('mis-life', { requestId: 'a2', action: 'file.edit', targetPath: '/tmp/ws-life/../secret.txt' });
    expect(outOfScope.outcome.decision).toBe('escalate');
    expect(outOfScope.outcome.deliveredToHand).toBe(false);
    expect(outOfScope.receipt.type).toBe('approval.escalated');

    const destructive = ctrl.handleApprovalRequest('mis-life', { requestId: 'a3', action: 'git.push_force' });
    expect(destructive.outcome.decision).toBe('deny');
    expect(destructive.outcome.deliveredToHand).toBe(true);

    const unknownAction = ctrl.handleApprovalRequest('mis-life', { requestId: 'a4', action: 'cloud.delete_project' });
    expect(unknownAction.outcome.decision).toBe('escalate');

    nowMs += 10_000;
    const paused = ctrl.pauseMission('mis-life', 'operator review', 'halfway checkpoint');
    expect(paused.ok).toBe(true);
    expect(paused.mode).toBe('interrupt');
    expect(paused.state.status).toBe('paused');

    nowMs += 15_000;
    const resumed = ctrl.resumeMission('mis-life');
    expect(resumed.ok).toBe(true);
    expect(resumed.mode).toBe('session-resume');
    expect(resumed.state.status).toBe('running');

    const persisted = readMissionState(stateRoot, 'mis-life');
    expect(persisted?.status).toBe('running');
    expect(verifyReceiptContinuity(readMissionReceipts(stateRoot, 'mis-life')).ok).toBe(true);

    expect(() => parseHandMissionControlPolicy('schema: 2\n')).toThrow('schema must be 1');
  });
});
