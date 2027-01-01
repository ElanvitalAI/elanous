import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore } from '../gate-desk/index.js';
import { loadJobKinds } from '../gate-desk/live.js';
import { fleetFailures, type FleetFailure } from '../fleet-conductor/doctor-triage.js';
import { repairQueue } from './run-repair.js';
import { loadCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import type { BodyCtx } from '../../loop-agent/runtime.js';
import type { RunDoctorDeps } from '../../loop-agent/bodies/run-doctor.js';
import type { BatchRow, GoalRow } from '../fleet-conductor/graph-nodes.js';
import { exercise } from '../../ux-sim/sim-world/supervisors/goal-case-repair-734be81b-5270-1-proof.js';
import { proveRepeatedDone } from '../../ux-sim/sim-world/supervisors/goal-case-repair-1c487e00-4928-1-proof.js';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');

function triageUnnamedStartLimit() {
  const reason = 'worker exited before the body wrote its result';
  const batch = {
    id: 'batch-8ec-a', host: 'fleet-host-a', goals: ['goal-8ec-a'], at: new Date(NOW - 60_000).toISOString(),
    finishedAt: new Date(NOW - 60_000).toISOString(), state: 'ended', executionPath: 'capsule', account: null,
    outcomes: [{ goal: 'goal-8ec-a', class: 'agent-fail', action: 'retry', reason }],
  } as unknown as BatchRow;
  const goal = {
    id: 'goal-8ec-a', version: '0.4.31', status: 'verified', route: 'goal', batch: batch.id,
    wait: { code: 'again-cause', since: new Date(NOW - 30_000).toISOString() },
  } as unknown as GoalRow;
  return { reason, reading: fleetFailures({ [goal.id]: goal }, { [batch.id]: batch }, { now: NOW, windowMs: 24 * 3600_000, settleMs: 0, waitMs: 0 }) };
}

function startLimitFailure(goal: string, batch: string, host: string, reason: string): FleetFailure {
  return { goal, version: '0.4.31', batch, host, at: NOW, cause: 'unnamed', way: null, action: 'investigate', reason, times: 1, startLimit: true, before: [] };
}

describe('unnamed fleet repair intake', () => {
  test('triage keeps one observed unnamed outcome and marks the start-limit hold', () => {
    const { reason, reading } = triageUnnamedStartLimit();
    expect(reading.open).toHaveLength(1);
    expect(reading.open[0]).toMatchObject({ cause: 'unnamed', reason, times: 1, way: null, startLimit: true });
  });

  test('single carded unnamed failure retries via sendGoal without claiming repetition', () => {
    const root = mkdtempSync(join(tmpdir(), 'unnamed-carded-retry-'));
    const sent: FleetFailure[] = [];
    const reports: { line: string; report: Record<string, unknown> }[] = [];
    try {
      const batch = {
        id: 'batch-carded-1', host: 'fleet-host-c', goals: ['goal-carded-1'], at: new Date(NOW - 60_000).toISOString(),
        finishedAt: new Date(NOW - 60_000).toISOString(), state: 'ended', executionPath: 'capsule', account: null,
        outcomes: [{ goal: 'goal-carded-1', class: 'agent-fail', action: 'retry', reason: 'transient exit' }],
      } as unknown as BatchRow;
      const goal = {
        id: 'goal-carded-1', version: '0.4.31', status: 'carded', route: 'goal', batch: batch.id,
        progressAt: new Date(NOW - 60_000).toISOString(),
      } as unknown as GoalRow;
      const reading = fleetFailures({ [goal.id]: goal }, { [batch.id]: batch }, { now: NOW, windowMs: 24 * 3600_000, settleMs: 0, waitMs: 0 });
      expect(reading.open).toHaveLength(1);
      expect(reading.open[0]).toMatchObject({ cause: 'unnamed', way: 'again', times: 1 });
      expect(reading.open[0]!.startLimit).toBeUndefined();

      const store = fileDeskStore(join(root, 'desk'));
      const deps = {
        desk: () => ({ store, kinds: loadJobKinds(), prs: [] }),
        retries: () => [],
        sendGoal: (f: FleetFailure) => sent.push(f),
        openRepair: (line: string, report: Record<string, unknown>) => reports.push({ line, report }),
      } as unknown as RunDoctorDeps;
      const card = loadCard('run-doctor');
      const state = fileAgentMemory(root, card.id, card.supervisor).readState();
      const ctx = { now: new Date(NOW), card, state, recall: null, level: 'L1' } as BodyCtx;
      const queue = repairQueue(root, deps);
      const pending = queue.select(ctx, [], [], undefined, () => ({ kind: 'unknown' }) as never, new Map(), new Map(), 24 * 3600_000, [], () => false, reading.open, 2);
      expect(pending).toHaveLength(1);
      expect(pending[0]!.action).toBe('run-relaunch');
      expect(queue.run(pending[0]!.action, pending[0]!.target, ctx).ok).toBe(true);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.goal).toBe('goal-carded-1');
      expect(reports).toHaveLength(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('repair intake preserves reason and identifiers without claiming a repeated unnamed cause', () => {
    const root = mkdtempSync(join(tmpdir(), 'unnamed-repair-'));
    const reports: { line: string; report: Record<string, unknown> }[] = [];
    try {
      const store = fileDeskStore(join(root, 'desk'));
      const deps = {
        desk: () => ({ store, kinds: loadJobKinds(), prs: [] }),
        retries: () => [],
        openRepair: (line: string, report: Record<string, unknown>) => reports.push({ line, report }),
      } as unknown as RunDoctorDeps;
      const card = loadCard('run-doctor');
      const state = fileAgentMemory(root, card.id, card.supervisor).readState();
      const ctx = { now: new Date(NOW), card, state, recall: null, level: 'L1' } as BodyCtx;
      const failures = [
        startLimitFailure('goal-8ec-a', 'batch-8ec-a', 'fleet-host-a', 'worker exited before the body wrote its result'),
        startLimitFailure('goal-8ec-b', 'batch-8ec-b', 'fleet-host-b', 'host returned an empty envelope'),
      ];
      const queue = repairQueue(root, deps);
      const pending = queue.select(ctx, [], [], undefined, () => ({ kind: 'unknown' }) as never, new Map(), new Map(), 24 * 3600_000, [], () => false, failures, 0);
      expect(pending).toHaveLength(2);
      for (const item of pending) expect(queue.run(item.action, item.target, ctx).ok).toBe(true);

      expect(reports).toHaveLength(2);
      for (const { line, report } of reports) {
        expect(String(report.evidence)).toContain(`goal=${report.ref?.toString().split(':')[1]}`);
        expect(String(report.evidence)).toContain('cause=unnamed');
        expect(line).not.toContain('twice with the same cause');
        expect(String(report.signature)).not.toBe('unnamed');
      }
      expect(reports[0]!.report.evidence).toContain('batch=batch-8ec-a');
      expect(reports[0]!.report.evidence).toContain('host=fleet-host-a');
      expect(reports[0]!.report.evidence).toContain('worker exited before the body wrote its result');
      expect(reports[1]!.report.evidence).toContain('batch=batch-8ec-b');
      expect(reports[1]!.report.evidence).toContain('host=fleet-host-b');
      expect(reports[1]!.report.evidence).toContain('host returned an empty envelope');
      expect(reports[0]!.report.signature).not.toBe(reports[1]!.report.signature);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test('repeated body time limits preserve the affected batch and outcome reason in the repair record', () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-repair-'));
  try { exercise(root); } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an empty outcome reason is not invented', () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-repair-empty-'));
  try { exercise(root, ''); } finally { rmSync(root, { recursive: true, force: true }); }
});

test('repeated completed goals use the evidence gate while repeated retries and notTaken escalate', async () => {
  const root = mkdtempSync(join(tmpdir(), 'run-repair-done-'));
  try { await proveRepeatedDone(root); } finally { rmSync(root, { recursive: true, force: true }); }
});
