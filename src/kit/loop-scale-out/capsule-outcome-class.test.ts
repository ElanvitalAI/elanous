// CAPSULE-OUTCOME-CLASS — a failed capsule door is classified from its own output (judged · infra · permanent · plain failure)
// and the executor treats each class differently: judged commits the shard unsigned (a result) · infra spends no attempt ·
// permanent parks at once · plain failure counts an attempt (SCALE-POISON-PARK). 12-06 live: 140 judge «red» ⊕ ~18 review
// verdicts were retried as failures · 101 review-slot refusals and the pregate `--host` exit 2 burnt attempts.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy } from '../fleet-conductor/graph-nodes.js';
import { capsuleHealth } from '../pipeline/index.js';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';
import { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import { classifyDoorFailure, executeLeasedCapsules, type CapsuleDoorOutcome } from './capsule-executor.js';
import { ScaleOutExecutor, type ScaleHostCapacity, type ScaleWorkItem } from './index.js';

const REPO = resolve(import.meta.dir, '../../..');
const policy = loadFleetConductorPolicy(join(REPO, 'graphs/policies/fleet-conductor.yaml'));
const HEAD = 'abcdef0123456789abcdef0123456789abcdef01';
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

const base = { exitCode: 1, stdout: '', tail: '', review: null, head: HEAD } as const;

test('classify: pregate RED = judged · not open = permanent · requeue exit = infra · review pinned verdict = judged', () => {
  // PREGATE-INFRA-RED-NOT-REUSED: a measured RED carries its receipt pointer (one without it requeues as infra)
  const red = '{"status":"RED","mode":"light","head":"' + HEAD + '","failure":"focused_RED","receipt":"r.json"}';
  expect(classifyDoorFailure({ ...base, kind: 'e4-run', door: 'land-graph-pregate', pr: 7, stdout: red, tail: red }, policy)).toBe('judged');
  const merged = 'PREGATE_PR_NOT_OPEN pr=7 state=MERGED';
  expect(classifyDoorFailure({ ...base, kind: 'e4-run', door: 'land-graph-pregate', pr: 7, exitCode: 3, stdout: merged, tail: merged }, policy)).toBe('permanent');
  const argparse = "pregate.py: error: argument --host: invalid choice: 'spot-aws-1'";
  expect(classifyDoorFailure({ ...base, kind: 'e4-run', door: 'land-graph-pregate', pr: 7, exitCode: 2, tail: argparse }, policy)).toBe('infra');
  expect(classifyDoorFailure({ ...base, kind: 'e4-run', door: 'land-graph-pregate', tail: 'write failed: No space left on device' }, policy)).toBe('infra');
  expect(classifyDoorFailure({ ...base, kind: 'e4-run', door: 'land-graph-pregate', tail: '❌ 없는 칸: X' }, policy)).toBeUndefined();
  const review = { pr: '9', reviewed: true, headCommit: HEAD, verdict: 'fail', mustFix: ['x'] };
  expect(classifyDoorFailure({ ...base, kind: 'security-review', door: 'self-review-remote', pr: 9, review }, null)).toBe('judged');
  expect(classifyDoorFailure({ ...base, kind: 'security-review', door: 'self-review-remote', pr: 9, review: { ...review, error: 'not pinned' } }, null)).toBeUndefined();
  expect(classifyDoorFailure({ ...base, kind: 'security-review', door: 'self-review-remote', pr: 9, review: { ...review, headCommit: 'f'.repeat(40) } }, null)).toBeUndefined();
});

test('classify: an E4 criterion measured red = judged · infra error or no measurement = not judged (JUDGE-E4-RED-JUDGED)', () => {
  const bunRed = ' 2 fail\n 179 expect() calls\nRan 37 tests across 1 file. [959.00ms]';
  expect(classifyDoorFailure({ ...base, kind: 'e4-run', door: 'land-graph-pregate', stdout: bunRed, tail: bunRed }, policy)).toBe('judged');
  const simRed = '  ✗ no passing run\n  receipt /var/tmp/elanous-evidence-run-x/tmp/simkit/simkit-1/simkit-receipt.json';
  expect(classifyDoorFailure({ ...base, kind: 'e4-run', door: 'land-graph-pregate', pr: 7, stdout: simRed, tail: simRed }, policy)).toBe('judged');
  const simInfra = simRed + '\nINFRA X seed 1 legacy=infra-error graph=infra-error';
  expect(classifyDoorFailure({ ...base, kind: 'e4-run', door: 'land-graph-pregate', stdout: simInfra, tail: simInfra }, policy)).toBeUndefined();
  const bunGreen = ' 0 fail\nRan 37 tests across 1 file.';
  expect(classifyDoorFailure({ ...base, kind: 'e4-run', door: 'land-graph-pregate', stdout: bunGreen, tail: bunGreen }, policy)).toBeUndefined();
  expect(classifyDoorFailure({ ...base, kind: 'e4-run', door: 'land-graph-pregate', exitCode: 3, stdout: bunRed, tail: bunRed }, policy)).toBeUndefined();
  expect(classifyDoorFailure({ ...base, kind: 'judge-candidate', door: 'land-graph-pregate', stdout: bunRed, tail: bunRed }, policy)).toBeUndefined();
  const health = capsuleHealth([{ doorOutcome: { ok: false, outcomeClass: classifyDoorFailure({ ...base, kind: 'e4-run', door: 'land-graph-pregate', stdout: bunRed, tail: bunRed }, policy) } }, { doorOutcome: { ok: true } }], 18);
  expect([health.successRatio, health.failStreak]).toEqual([1, 0]);
});

test('executor: judged commits unsigned and counts as health success · infra spends no attempt · permanent parks at once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'capsule-class-')); dirs.push(dir);
  let now = Date.parse('2026-12-06T05:00:00Z');
  const registry = new WorkerRegistryStore(join(dir, 'wr.sqlite'));
  try {
    registry.upsertHost({ name: 'h1' });
    const agentDir = join(REPO, 'graphs', 'loop-agents', 'judge-butler');
    const agent = lintAgentDir(agentDir, { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled!;
    const ex = new ScaleOutExecutor({ agentId: agent.id, policy: agent.scale!, registry, now: () => now });
    const item = (id: string, pr: number): ScaleWorkItem => ({ id, kind: 'e4-run', cell: `CELL-${id}`, head: HEAD, pr, enqueuedAtMs: now - 3_600_000, estDurationMs: 60_000, estCostUsd: 0 });
    ex.enqueue([item('RED', 1), item('BUSY', 2), item('GONE', 3)], now);
    const hosts: ScaleHostCapacity[] = [{ name: 'h1', freeSlots: 3, healthy: true }];
    const leases = ex.dispatchTick({ hosts, budgetGate: { authorize: () => ({ ok: true }) }, nowMs: now });
    expect(leases.length).toBe(3);
    const outcomes: Record<string, CapsuleDoorOutcome> = {
      RED: { ok: false, exitCode: 1, summary: 'RED', outcomeClass: 'judged' },
      BUSY: { ok: false, exitCode: 1, summary: 'review slot unavailable: cap-full', outcomeClass: 'infra' },
      GONE: { ok: false, exitCode: 3, summary: 'PREGATE_PR_NOT_OPEN pr=3 state=MERGED', outcomeClass: 'permanent' },
    };
    let signs = 0;
    const batch = await executeLeasedCapsules({ executor: ex, leases, runner: { async run(ctx) { return outcomes[ctx.lease.item.id]!; } },
      signSink: { signerId: 'JUDGE-BUTLER', sign: () => { signs += 1; } }, renewIntervalMs: 0, now: () => now });
    expect(signs).toBe(0);
    expect(batch.failed).toBe(2); // judged is not a failure
    const byId = Object.fromEntries(batch.receipts.map((r) => [r.cell, r.commitReason]));
    expect(byId).toEqual({ 'CELL-RED': 'judged', 'CELL-BUSY': 'door-infra', 'CELL-GONE': 'door-permanent' });
    expect(capsuleHealth(batch.receipts.filter((r) => r.cell === 'CELL-RED'), 50).successRatio).toBe(1);
    // infra refusals leave the health window: RED ⊕ BUSY = ratio 1 · streak 0 (a busy slot never opens the breaker)
    const h = capsuleHealth(batch.receipts.filter((r) => r.cell !== 'CELL-GONE'), 50);
    expect([h.successRatio, h.failStreak, h.window]).toEqual([1, 0, 1]);
    // RED never re-runs at this head · GONE parked · BUSY waits behind a flat back-off with no attempt spent
    expect(ex.enqueue([item('RED', 1)], now)).toBe(0);
    expect(ex.parkedItems().map((p) => p.id)).toEqual(['GONE']);
    expect(ex.queuedItems().map((i) => i.id)).toEqual(['BUSY']);
    // BUSY can fail on infra again and again — it is never parked for it
    for (let k = 0; k < 4; k++) {
      now += agent.scale!.retryBackoffMin! * 60_000 + 1;
      const [l] = ex.dispatchTick({ hosts, budgetGate: { authorize: () => ({ ok: true }) }, nowMs: now });
      expect(l?.item.id).toBe('BUSY');
      await executeLeasedCapsules({ executor: ex, leases: [l!], runner: { async run() { return outcomes.BUSY!; } },
        signSink: { signerId: 'JUDGE-BUTLER', sign: () => { signs += 1; } }, renewIntervalMs: 0, now: () => now });
    }
    expect(ex.parkedItems().map((p) => p.id)).toEqual(['GONE']);
  } finally { registry.close(); }
});

test('permanent parks at once even without retry_max in agent.yaml (terra r1)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'capsule-class-perm-')); dirs.push(dir);
  const now = Date.parse('2026-12-06T05:00:00Z');
  const registry = new WorkerRegistryStore(join(dir, 'wr.sqlite'));
  try {
    registry.upsertHost({ name: 'h1' });
    const ex = new ScaleOutExecutor({ agentId: 'legacy', policy: { queueAgeTargetMin: 10, maxParallel: 2, perHost: 2, shardBy: 'cell+head', leaseTtlMin: 2 }, registry, now: () => now });
    ex.enqueue([{ id: 'GONE', kind: 'e4-run', cell: 'CELL-GONE', head: HEAD, pr: 3, enqueuedAtMs: now - 3_600_000, estDurationMs: 60_000, estCostUsd: 0 }], now);
    const leases = ex.dispatchTick({ hosts: [{ name: 'h1', freeSlots: 2, healthy: true }], budgetGate: { authorize: () => ({ ok: true }) }, nowMs: now });
    await executeLeasedCapsules({ executor: ex, leases, runner: { async run() { return { ok: false, exitCode: 3, summary: 'PREGATE_PR_NOT_OPEN pr=3 state=MERGED', outcomeClass: 'permanent' }; } },
      signSink: { signerId: 'X', sign: () => {} }, renewIntervalMs: 0, now: () => now });
    expect(ex.parkedItems().map((p) => p.id)).toEqual(['GONE']);
    expect(ex.queuedItems().length).toBe(0);
  } finally { registry.close(); }
});

test('REVIEW-LOOP-SCALE-ORGANS-BUDGET: infra never retries forever — every (retry_max+1)-th infra in a row is counted, so an infra-only item parks (Terra #43807 r1)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'capsule-class-infra-cap-')); dirs.push(dir);
  let now = Date.parse('2026-12-06T05:00:00Z');
  const registry = new WorkerRegistryStore(join(dir, 'wr.sqlite'));
  try {
    registry.upsertHost({ name: 'h1' });
    // retry_max 2 · back-off 10 min (independent literals, not read from agent.yaml)
    const ex = new ScaleOutExecutor({ agentId: 'cap', policy: { queueAgeTargetMin: 10, maxParallel: 2, perHost: 2, shardBy: 'cell+head', leaseTtlMin: 2, retryMax: 2, retryBackoffMin: 10, parkMin: 240 }, registry, now: () => now });
    ex.enqueue([{ id: 'BUSY', kind: 'e4-run', cell: 'CELL-BUSY', head: HEAD, pr: 2, enqueuedAtMs: now - 3_600_000, estDurationMs: 60_000, estCostUsd: 0 }], now);
    const parkedAfter: boolean[] = [];
    for (let k = 0; k < 6; k++) {
      const [l] = ex.dispatchTick({ hosts: [{ name: 'h1', freeSlots: 2, healthy: true }], budgetGate: { authorize: () => ({ ok: true }) }, nowMs: now });
      expect(l?.item.id).toBe('BUSY');
      await executeLeasedCapsules({ executor: ex, leases: [l!], runner: { async run() { return { ok: false, exitCode: 1, summary: 'review slot unavailable: cap-full', outcomeClass: 'infra' }; } },
        signSink: { signerId: 'X', sign: () => {} }, renewIntervalMs: 0, now: () => now });
      parkedAfter.push(ex.parkedItems().some((p) => p.id === 'BUSY'));
      now += 10 * 60_000 + 1;
    }
    // infra #3 and #6 are counted (attempt 1 · attempt 2 = retry_max → parked); the other four spend nothing
    expect(parkedAfter).toEqual([false, false, false, false, false, true]);
  } finally { registry.close(); }
});
