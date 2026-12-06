// CAPSULE-EXECUTOR (0.4.4 P0) — focused + E4 tests for remote capsule execution:
// 1. Existing door routing by ScaleWorkKind (land-graph pregate · eln self review · eln mission) — argv parse = capsule-executor.argv.test.ts
// 2. Guardian LLM supply plan routing + GLM/z-ai/zhipu fail-closed refusal
// 3. D1 lease renewal heartbeat during long remote execution (never prematurely reaped)
// 4. Generation fencing (stale/dead capsule completing late -> 0 double-signs)
// 5. Burst proof (doneCriterion): >= 2 concurrent remote capsules executing & committing signed receipts, 0 double-signs, persisted across wakes
import { afterEach, expect, test } from 'bun:test';
import { runScaleOutDispatchTick } from '../../loop-agent/v3/scale-out-kind.js';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  buildCapsuleDoorInvocation,
  createFileCapsuleSignSink,
  executeLeasedCapsule,
  executeLeasedCapsules,
  readCapsuleReceipts,
  resolveCapsuleSupplyRoute,
  type CapsuleDoorInvocation,
  type CapsuleDoorRunner,
  type CapsuleSignSink,
  type CapsuleSupplyPlan,
} from './capsule-executor.js';
import {
  ScaleOutExecutor,
  type GuardianBudgetGate,
  type LeasedCapsule,
  type ScaleHostCapacity,
  type ScaleWorkItem,
} from './index.js';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';
import { scaleDispatchAndExecute, type ScaleDispatchExecuteDeps } from '../../loop-agent/v3/scale-dispatch.js';
import { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';

const repoRoot = resolve(import.meta.dir, '../../..');
const epochMs = Date.parse('2026-12-01T10:00:00.000Z');
const openGate: GuardianBudgetGate = { authorize: () => ({ ok: true }) };
const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'capsule-exec-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function loadCompiledAgent(id: string) {
  const lint = lintAgentDir(join(repoRoot, 'graphs', 'loop-agents', id), { triggersDir: join(repoRoot, 'graphs', 'triggers') });
  if (!lint.ok || !lint.compiled?.scale) throw new Error(`lint ${id}: ${lint.errors.join('; ')}`);
  return lint.compiled;
}

function makeRegistry(nowRef: { ms: number }, hosts: readonly string[]): WorkerRegistryStore {
  const registry = new WorkerRegistryStore(':memory:', () => new Date(nowRef.ms));
  for (const [idx, name] of hosts.entries()) {
    registry.upsertHost({ name, principal: `principal-${name}`, elsEndpoint: `http://127.0.0.1:${8891 + idx}`, heartbeatTtlMs: 3_600_000 });
  }
  return registry;
}

function makeItem(over: Partial<ScaleWorkItem> & Pick<ScaleWorkItem, 'id' | 'kind' | 'cell'>): ScaleWorkItem {
  return {
    head: 'abcdef0123456789abcdef0123456789abcdef01',
    pr: 42001,
    enqueuedAtMs: epochMs - 540_000,
    estDurationMs: 60_000,
    estCostUsd: 0.05,
    ...over,
  };
}

test('buildCapsuleDoorInvocation routes each ScaleWorkKind to its existing remote door with zero new runners', () => {
  const baseLease = (item: ScaleWorkItem, lane?: string): LeasedCapsule => ({
    capsuleId: 'judge-butler-cap-1',
    workerId: `scale:judge-butler:${item.cell}@abcdef012345`,
    paneId: 'els-tab:judge-butler-cap-1',
    shardKey: `${item.cell}@abcdef012345`,
    generation: 1,
    host: 'sim-host-a',
    item,
    startedAtMs: epochMs,
    leaseExpiresAtMs: epochMs + 120_000,
    ...(lane ? { lane } : {}),
  });

  const supplyPlan: CapsuleSupplyPlan = {
    lanes: [
      { name: 'reviewer-half-a', cap: 4, healthy: true },
      { name: 'reviewer-half-b', cap: 4, healthy: true },
    ],
    specs: {
      'reviewer-half-a': { lane: 'reviewer-half-a', engine: 'api', model: 'sim-model-alpha' },
      'reviewer-half-b': { lane: 'reviewer-half-b', engine: 'acp', acpBackend: 'sim-acp', acpModel: 'sim-model-beta' },
    },
  };

  // 1. judge-candidate with PR -> land-graph pregate host path
  const judgePr = buildCapsuleDoorInvocation(
    baseLease(makeItem({ id: 'J-1', kind: 'judge-candidate', cell: 'CELL-J1', pr: 42100 })),
    { pregateToolPath: '/srv/res/tools/pregate' },
  );
  expect(judgePr.ok).toBe(true);
  if (judgePr.ok) {
    expect(judgePr.invocation.door).toBe('land-graph-pregate');
    expect(judgePr.invocation.command).toBe('/srv/res/tools/pregate');
    expect(judgePr.invocation.args).toEqual(['42100', '--light', '--host', 'sim-host-a']);
  }

  // 2. e4-run without PR -> existing release checklist evidence CLI door routed to host
  const e4CellOnly = buildCapsuleDoorInvocation(
    baseLease(makeItem({ id: 'E-1', kind: 'e4-run', cell: 'CELL-E1', pr: undefined })),
    { elanousBin: 'eln', releaseVersion: '0.4.4' },
  );
  expect(e4CellOnly.ok).toBe(true);
  if (e4CellOnly.ok) {
    expect(e4CellOnly.invocation.door).toBe('land-graph-pregate');
    expect(e4CellOnly.invocation.command).toBe('eln');
    expect(e4CellOnly.invocation.args).toEqual(['release', 'checklist', 'evidence', 'run', 'CELL-E1', '--host', 'sim-host-a', '--version', '0.4.4']);
  }

  // 3. security-review -> `eln self review <pr> --json` (no host flag exists) + guardian LLM supply plan flags
  const secApi = buildCapsuleDoorInvocation(
    baseLease(makeItem({ id: 'S-1', kind: 'security-review', cell: 'CELL-S1', pr: 42101 }), 'reviewer-half-a'),
    { supplyPlan },
  );
  expect(secApi.ok).toBe(true);
  if (secApi.ok) {
    expect(secApi.invocation.door).toBe('self-review-remote');
    expect(secApi.invocation.command).toBe('eln');
    expect(secApi.invocation.args).toEqual(['self', 'review', '42101', '--json', '--model', 'sim-model-alpha']);
  }

  const secAcp = buildCapsuleDoorInvocation(
    baseLease(makeItem({ id: 'S-2', kind: 'security-review', cell: 'CELL-S2', pr: 42102 }), 'reviewer-half-b'),
    { supplyPlan },
  );
  expect(secAcp.ok).toBe(true);
  if (secAcp.ok) {
    expect(secAcp.invocation.args).toEqual([
      'self', 'review', '42102', '--json', '--acp', '--acp-backend', 'sim-acp', '--acp-model', 'sim-model-beta',
    ]);
  }

  // 4. generic (long work) -> `eln mission run --prompt <cell@head>` hand (mission run has no host option)
  const genericInv = buildCapsuleDoorInvocation(
    baseLease(makeItem({ id: 'G-1', kind: 'generic', cell: 'CELL-G1', pr: undefined })),
  );
  expect(genericInv.ok).toBe(true);
  if (genericInv.ok) {
    expect(genericInv.invocation.door).toBe('mission-hand');
    expect(genericInv.invocation.command).toBe('eln');
    expect(genericInv.invocation.args).toEqual(['mission', 'run', '--prompt', 'CELL-G1@abcdef012345', '--output-format', 'json']);
  }
});

test('guardian LLM supply plan refuses GLM/unhealthy lanes and invalid hosts fail-closed', () => {
  const lease: LeasedCapsule = {
    capsuleId: 'review-loop-cap-1',
    workerId: 'scale:review-loop:PR#42200@abcdef012345',
    paneId: 'els-tab:review-loop-cap-1',
    shardKey: 'PR#42200@abcdef012345',
    generation: 1,
    host: 'sim-host-a',
    item: makeItem({ id: 'S-GLM', kind: 'security-review', cell: 'CELL-GLM', pr: 42200 }),
    startedAtMs: epochMs,
    leaseExpiresAtMs: epochMs + 120_000,
    lane: 'lane-glm',
  };

  const glmByName = resolveCapsuleSupplyRoute(lease, { lanes: [{ name: 'lane-glm', cap: 2, healthy: true }] });
  expect(glmByName.ok).toBe(false);

  const forbiddenModel = ['g', 'lm', '-5.3'].join('');
  const glmByModel = resolveCapsuleSupplyRoute(
    { ...lease, lane: 'reviewer-half-a' },
    {
      lanes: [{ name: 'reviewer-half-a', cap: 2, healthy: true }],
      specs: { 'reviewer-half-a': { lane: 'reviewer-half-a', engine: 'api', model: forbiddenModel } },
    },
  );
  expect(glmByModel.ok).toBe(false);

  const unhealthy = resolveCapsuleSupplyRoute(
    { ...lease, lane: 'reviewer-half-a' },
    { lanes: [{ name: 'reviewer-half-a', cap: 2, healthy: false }] },
  );
  expect(unhealthy.ok).toBe(false);

  const badHost = buildCapsuleDoorInvocation({ ...lease, host: '--evil-flag', lane: undefined });
  expect(badHost.ok).toBe(false);
});

test('D1 lease renewal keeps a long-running capsule alive past initial lease_ttl_min and commits once at generation 1', async () => {
  const nowRef = { ms: epochMs };
  const agent = loadCompiledAgent('judge-butler');
  const registry = makeRegistry(nowRef, ['sim-host-a']);
  try {
    const executor = new ScaleOutExecutor({ agentId: agent.id, policy: agent.scale!, registry, now: () => nowRef.ms });
    executor.enqueue([makeItem({ id: 'LONG-1', kind: 'judge-candidate', cell: 'CELL-LONG', pr: 42301 })], nowRef.ms);
    const [lease] = executor.dispatchTick({
      hosts: [{ name: 'sim-host-a', freeSlots: 2, healthy: true }],
      budgetGate: openGate,
      nowMs: nowRef.ms,
    });
    expect(lease).toBeDefined();
    const initialExpiry = lease!.leaseExpiresAtMs;

    let signs = 0;
    const signSink: CapsuleSignSink = { signerId: 'JUDGE-BUTLER', sign: () => { signs += 1; } };
    const runner: CapsuleDoorRunner = {
      async run() {
        // Advance virtual clock across 3 renewal cycles (> initial 2m TTL) while timer fires real renewLease heartbeats.
        for (let step = 0; step < 3; step++) {
          nowRef.ms += 50_000;
          await new Promise((r) => setTimeout(r, 25));
          // Reap check mid-run must NOT evict this live renewing capsule.
          expect(executor.reapExpired(nowRef.ms)).toEqual([]);
        }
        return { ok: true, exitCode: 0, summary: 'PREGATE-GREEN', receiptPath: '/tmp/r.json', receiptSha256: 'deadbeef1234' };
      },
    };

    const receipt = await executeLeasedCapsule({
      executor,
      lease: lease!,
      runner,
      signSink,
      renewIntervalMs: 12,
      now: () => nowRef.ms,
    });

    expect(nowRef.ms).toBeGreaterThan(initialExpiry);
    expect(receipt.renewals).toBeGreaterThanOrEqual(2);
    expect(receipt.committed).toBe(true);
    expect(receipt.signed).toBe(true);
    expect(receipt.generation).toBe(1);
    expect(signs).toBe(1);
    expect(executor.metrics.reassignedCount).toBe(0);
    expect(executor.metrics.doubleSignAttemptsBlocked).toBe(0);
  } finally {
    registry.close();
  }
});

test('generation fencing blocks stale zombie capsule after death + reassignment -> 0 double-signs', async () => {
  const nowRef = { ms: epochMs };
  const agent = loadCompiledAgent('judge-butler');
  const registry = makeRegistry(nowRef, ['sim-host-a', 'sim-host-b']);
  try {
    const executor = new ScaleOutExecutor({ agentId: agent.id, policy: agent.scale!, registry, now: () => nowRef.ms });
    const item = makeItem({ id: 'FENCE-1', kind: 'judge-candidate', cell: 'CELL-FENCE', pr: 42401 });
    executor.enqueue([item], nowRef.ms);
    const hosts: ScaleHostCapacity[] = [
      { name: 'sim-host-a', freeSlots: 2, healthy: true },
      { name: 'sim-host-b', freeSlots: 2, healthy: true },
    ];
    const [gen1] = executor.dispatchTick({ hosts, budgetGate: openGate, nowMs: nowRef.ms });
    expect(gen1?.generation).toBe(1);

    const signedByGeneration: number[] = [];
    const signSink: CapsuleSignSink = {
      signerId: 'JUDGE-BUTLER',
      sign: (leased) => { signedByGeneration.push(leased.generation); },
    };

    let releaseZombie!: () => void;
    const zombieGate = new Promise<void>((resolve) => { releaseZombie = resolve; });

    const zombiePromise = executeLeasedCapsule({
      executor,
      lease: gen1!,
      runner: {
        async run() {
          await zombieGate;
          return { ok: true, exitCode: 0, summary: 'late zombie finish' };
        },
      },
      signSink,
      renewIntervalMs: 0, // crashed capsule stopped renewing
      now: () => nowRef.ms,
    });

    // Capsule 1 dies and lease TTL expires -> reaped and reassigned as generation 2.
    nowRef.ms += 10_000;
    executor.killCapsule(gen1!.capsuleId, nowRef.ms, 'host-stall');
    nowRef.ms = gen1!.leaseExpiresAtMs + 1_000;
    const [gen2] = executor.dispatchTick({ hosts, budgetGate: openGate, nowMs: nowRef.ms });
    expect(gen2?.generation).toBe(2);

    // Generation 2 completes and commits cleanly.
    nowRef.ms += 15_000;
    const gen2Receipt = await executeLeasedCapsule({
      executor,
      lease: gen2!,
      runner: { async run() { return { ok: true, exitCode: 0, summary: 'gen2 green' }; } },
      signSink,
      renewIntervalMs: 0,
      now: () => nowRef.ms,
    });
    expect(gen2Receipt.committed).toBe(true);
    expect(gen2Receipt.signed).toBe(true);

    // Now the stale generation-1 zombie finally finishes and attempts to commit -> MUST BE FENCED!
    nowRef.ms += 1_000;
    releaseZombie();
    const gen1Receipt = await zombiePromise;
    expect(gen1Receipt.committed).toBe(false);
    expect(gen1Receipt.signed).toBe(false);
    expect(gen1Receipt.commitReason).toBe('already-committed');
    expect(signedByGeneration).toEqual([2]);
    expect(executor.metrics.doubleSignAttemptsBlocked).toBeGreaterThanOrEqual(1);
  } finally {
    registry.close();
  }
});

test('E4 burst proof (doneCriterion): >= 2 concurrent remote capsules execute & sign receipts with 0 double-signs across wakes', async () => {
  const dir = makeTmpDir();
  const nowRef = { ms: epochMs };
  const agent = loadCompiledAgent('judge-butler');
  const registry = makeRegistry(nowRef, ['sim-host-a', 'sim-host-b']);
  const ledgerPath = join(dir, 'loop-agents', 'judge-butler', 'capsule-receipts.jsonl');

  try {
    const burst: ScaleWorkItem[] = [
      makeItem({ id: 'B-1', kind: 'judge-candidate', cell: 'CELL-B1', pr: 42501 }),
      makeItem({ id: 'B-2', kind: 'judge-candidate', cell: 'CELL-B2', pr: 42502 }),
      makeItem({ id: 'B-3', kind: 'e4-run', cell: 'CELL-B3', pr: 42503 }),
      makeItem({ id: 'B-4', kind: 'security-review', cell: 'CELL-B4', pr: 42504, lane: 'reviewer-half-a' }),
      makeItem({ id: 'B-5', kind: 'security-review', cell: 'CELL-B5', pr: 42505, lane: 'reviewer-half-b' }),
      makeItem({ id: 'B-6', kind: 'generic', cell: 'CELL-B6', pr: undefined }),
    ];

    const invocations: CapsuleDoorInvocation[] = [];
    let arrived = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((resolve) => { releaseBarrier = resolve; });

    const runner: CapsuleDoorRunner = {
      async run({ invocation }) {
        invocations.push(invocation);
        arrived += 1;
        // Hold until at least 2 capsules are simultaneously inside the remote runner (proves true concurrent execution).
        if (arrived >= 2) releaseBarrier();
        await barrier;
        await new Promise((r) => setTimeout(r, 15));
        return {
          ok: true,
          exitCode: 0,
          summary: `${invocation.door} ok on ${invocation.host}`,
          receiptPath: `/evidence/${invocation.host}/${invocation.workKind}.json`,
          receiptSha256: '0123456789ab',
          ...(invocation.door === 'self-review-remote' ? { verdict: 'pass' } : {}),
        };
      },
    };

    const fileSink = createFileCapsuleSignSink({ signerId: 'JUDGE-BUTLER', stateRoot: dir, agentId: 'judge-butler' });
    const signedShards = new Map<string, number>();
    const signSink: CapsuleSignSink = {
      signerId: fileSink.signerId,
      sign(leased, receipt) {
        signedShards.set(leased.shardKey, (signedShards.get(leased.shardKey) ?? 0) + 1);
        fileSink.sign(leased, receipt);
      },
    };

    const supplyLanes = [
      { name: 'reviewer-half-a', cap: 3, healthy: true },
      { name: 'reviewer-half-b', cap: 3, healthy: true },
    ];
    const baseDeps = (): ScaleDispatchExecuteDeps => ({
      agent,
      registry,
      nowMs: nowRef.ms,
      now: () => nowRef.ms,
      incoming: () => burst,
      hosts: () => [
        { name: 'sim-host-a', freeSlots: 4, healthy: true },
        { name: 'sim-host-b', freeSlots: 4, healthy: true },
      ],
      budgetGate: openGate,
      supplyLanes: () => supplyLanes,
      kindCaps: () => ({ 'security-review': 2 }),
      postCard: () => {},
      runner,
      signSink,
      doorOpts: {
        pregateToolPath: '/srv/res/tools/pregate',
        supplyPlan: {
          lanes: supplyLanes,
          specs: {
            'reviewer-half-a': { lane: 'reviewer-half-a', engine: 'api', model: 'sim-model-alpha' },
            'reviewer-half-b': { lane: 'reviewer-half-b', engine: 'acp', acpBackend: 'sim-acp', acpModel: 'sim-model-beta' },
          },
        },
      },
      renewIntervalMs: 0,
      ledgerPath,
    });

    // Wake 1: all 6 burst items leased across 2 remote hosts, executed concurrently, and signed once each.
    const wake1 = await scaleDispatchAndExecute(baseDeps());
    expect(wake1.leased).toBe(6);
    expect(wake1.peakConcurrent).toBeGreaterThanOrEqual(2);
    expect(wake1.signed).toBe(6);
    expect(wake1.fenced).toBe(0);
    expect(wake1.failed).toBe(0);
    expect(wake1.status.capsules).toBe(0);
    expect(wake1.status.queued).toBe(0);

    // Every shard signed exactly once (0 double-signs) and spread across both remote hosts.
    expect([...signedShards.values()]).toEqual([1, 1, 1, 1, 1, 1]);
    expect(new Set(invocations.map((i) => i.host))).toEqual(new Set(['sim-host-a', 'sim-host-b']));
    expect(new Set(invocations.map((i) => i.door))).toEqual(new Set(['land-graph-pregate', 'self-review-remote', 'mission-hand']));

    // Durable receipts and signed-capsules ledger written on disk.
    const receipts = readCapsuleReceipts(ledgerPath);
    expect(receipts.length).toBe(6);
    expect(receipts.every((r) => r.committed && r.signed && r.signedBy === 'JUDGE-BUTLER')).toBe(true);
    const signedFile = join(dir, 'loop-agents', 'judge-butler', 'signed-capsules.jsonl');
    expect(existsSync(signedFile)).toBe(true);
    expect(readFileSync(signedFile, 'utf8').trim().split('\n').length).toBe(6);

    // Wake 2 with the exact same burst input: committed shards coalesce -> 0 re-leases, 0 double-signs!
    nowRef.ms += 5_000;
    const wake2 = await scaleDispatchAndExecute(baseDeps());
    expect(wake2.leased).toBe(0);
    expect(wake2.signed).toBe(0);
    expect([...signedShards.values()]).toEqual([1, 1, 1, 1, 1, 1]);
  } finally {
    registry.close();
  }
});

test('failed remote door gives the slot back at once, requeues at the BACK behind a back-off, and parks after retry_max (SCALE-POISON-PARK)', async () => {
  const nowRef = { ms: epochMs };
  const agent = loadCompiledAgent('judge-butler');
  const registry = makeRegistry(nowRef, ['sim-host-a']);
  try {
    const executor = new ScaleOutExecutor({ agentId: agent.id, policy: agent.scale!, registry, now: () => nowRef.ms });
    const poison = makeItem({ id: 'FAIL-1', kind: 'e4-run', cell: 'CELL-FAIL', pr: 42601 });
    executor.enqueue([poison], nowRef.ms);
    const hosts: ScaleHostCapacity[] = [{ name: 'sim-host-a', freeSlots: 2, healthy: true }];
    const [lease] = executor.dispatchTick({ hosts, budgetGate: openGate, nowMs: nowRef.ms });
    let signs = 0;
    const red = { async run() { return { ok: false, exitCode: 1, summary: 'PREGATE_PR_NOT_OPEN pr=42601 state=MERGED', reason: 'exit-1' }; } };

    const batch = await executeLeasedCapsules({ executor, leases: [lease!], runner: red,
      signSink: { signerId: 'JUDGE-BUTLER', sign: () => { signs += 1; } }, renewIntervalMs: 0, now: () => nowRef.ms });
    expect(batch.signed).toBe(0);
    expect(batch.failed).toBe(1);
    expect(signs).toBe(0);
    // the slot is free now (no stalled row held for a TTL) and the item waits behind its back-off at the back of the queue
    expect(executor.activeLeases().length).toBe(0);
    expect(executor.activeRegistryWorkers().length).toBe(0);
    const healthy = makeItem({ id: 'OK-1', kind: 'e4-run', cell: 'CELL-OK', pr: 42602 });
    executor.enqueue([healthy], nowRef.ms);
    expect(executor.queuedItems().map((i) => i.id)).toEqual(['FAIL-1', 'OK-1']);
    const next = executor.dispatchTick({ hosts, budgetGate: openGate, nowMs: nowRef.ms + 1_000 });
    expect(next.map((l) => l.item.id)).toEqual(['OK-1']); // the poison item does not block the one behind it
    expect(executor.status(nowRef.ms + 1_000).backingOff).toBe(1);

    // back-off over → leased again → fails again → retry_max (2) reached → parked (not requeued)
    nowRef.ms += (agent.scale!.retryBackoffMin! * 60_000) + 1_000;
    const again = executor.dispatchTick({ hosts, budgetGate: openGate, nowMs: nowRef.ms }).find((l) => l.item.id === 'FAIL-1');
    expect(again).toBeDefined();
    await executeLeasedCapsules({ executor, leases: [again!], runner: red, signSink: { signerId: 'JUDGE-BUTLER', sign: () => { signs += 1; } }, renewIntervalMs: 0, now: () => nowRef.ms });
    expect(executor.queuedItems().some((i) => i.id === 'FAIL-1')).toBe(false);
    expect(executor.parkedItems().map((p) => p.id)).toEqual(['FAIL-1']);
    expect(executor.droppedShardCount()).toBe(0); // parked = accounted
    // the body re-sends the same item → coalesced while parked · a new head is a new item and runs
    expect(executor.enqueue([poison], nowRef.ms)).toBe(0);
    expect(executor.enqueue([{ ...poison, id: 'FAIL-1b', head: 'f'.repeat(40) }], nowRef.ms)).toBe(1);
    // the state survives a wake (export → import)
    const twin = new ScaleOutExecutor({ agentId: agent.id, policy: agent.scale!, registry, now: () => nowRef.ms });
    twin.importState(executor.exportState());
    expect(twin.parkedItems().map((p) => p.id)).toEqual(['FAIL-1']);
    // park_min over → the next enqueue lets it back in
    expect(twin.enqueue([poison], nowRef.ms + agent.scale!.parkMin! * 60_000 + 1)).toBe(1);
  } finally {
    registry.close();
  }
});

test('reconcile drops queued items the source no longer lists · null source drops nothing (SCALE-POISON-PARK)', () => {
  const nowRef = { ms: epochMs };
  const agent = loadCompiledAgent('judge-butler');
  const registry = makeRegistry(nowRef, ['sim-host-a']);
  try {
    const executor = new ScaleOutExecutor({ agentId: agent.id, policy: agent.scale!, registry, now: () => nowRef.ms });
    const a = makeItem({ id: 'A', kind: 'e4-run', cell: 'CELL-A', pr: 1 });
    const b = makeItem({ id: 'B', kind: 'e4-run', cell: 'CELL-B', pr: 2 });
    executor.enqueue([a, b], nowRef.ms);
    expect(executor.reconcileQueue(null, nowRef.ms)).toBe(0);
    expect(executor.reconcileQueue([b], nowRef.ms)).toBe(1); // A merged / closed / head moved → gone from the source
    expect(executor.queuedItems().map((i) => i.id)).toEqual(['B']);
    expect(executor.droppedShardCount()).toBe(0);
  } finally {
    registry.close();
  }
});

test('breaker: open = at most the probe count of new capsules per tick · closed = full fan-out (SCALE-POISON-PARK)', () => {
  const nowRef = { ms: epochMs };
  const agent = loadCompiledAgent('judge-butler');
  const registry = makeRegistry(nowRef, ['sim-host-a', 'sim-host-b']);
  try {
    const executor = new ScaleOutExecutor({ agentId: agent.id, policy: agent.scale!, registry, now: () => nowRef.ms });
    executor.enqueue(Array.from({ length: 6 }, (_, i) => makeItem({ id: `I${i}`, kind: 'e4-run', cell: `CELL-${i}`, pr: 100 + i, enqueuedAtMs: nowRef.ms - 60 * 60_000 })), nowRef.ms);
    const hosts: ScaleHostCapacity[] = [{ name: 'sim-host-a', freeSlots: 4, healthy: true }, { name: 'sim-host-b', freeSlots: 4, healthy: true }];
    executor.setBreaker(1);
    expect(executor.dispatchTick({ hosts, budgetGate: openGate, nowMs: nowRef.ms }).length).toBe(1);
    expect(executor.status(nowRef.ms).breakerOpen).toBe(true);
    executor.setBreaker(null);
    expect(executor.dispatchTick({ hosts, budgetGate: openGate, nowMs: nowRef.ms }).length).toBeGreaterThan(1);
  } finally {
    registry.close();
  }
});

test('withdrawn item in an expired lease is not re-run · the head gate prunes the persisted queue (SCALE-POISON-PARK · terra r1)', () => {
  const nowRef = { ms: epochMs };
  const agent = loadCompiledAgent('judge-butler');
  const registry = makeRegistry(nowRef, ['sim-host-a']);
  try {
    const executor = new ScaleOutExecutor({ agentId: agent.id, policy: agent.scale!, registry, now: () => nowRef.ms });
    const gone = makeItem({ id: 'GONE', kind: 'e4-run', cell: 'CELL-GONE', pr: 7 });
    const moved = makeItem({ id: 'MOVED', kind: 'e4-run', cell: 'CELL-MOVED', pr: 8 });
    const hosts: ScaleHostCapacity[] = [{ name: 'sim-host-a', freeSlots: 1, healthy: true }];
    const [lease] = runScaleOutDispatchTick(executor, { incoming: [gone, moved], hosts, budgetGate: openGate, nowMs: nowRef.ms });
    expect(lease?.item.id).toBe('GONE');
    executor.killCapsule(lease!.capsuleId, nowRef.ms, 'host-stall');
    nowRef.ms = lease!.leaseExpiresAtMs + 1_000;
    // next wake: GONE left the source (merged) and MOVED's head moved — neither may run
    const next = runScaleOutDispatchTick(executor, { incoming: [moved], hosts, budgetGate: openGate, nowMs: nowRef.ms, reconcile: true,
      keep: (it) => it.id !== 'MOVED' });
    expect(next.length).toBe(0);
    expect(executor.queuedItems().length).toBe(0);
    expect(executor.droppedShardCount()).toBe(0);
  } finally {
    registry.close();
  }
});
