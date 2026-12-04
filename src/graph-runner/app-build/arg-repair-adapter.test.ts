/**
 * APP-BUILD-ARG-WIRING — Adaptive Runtime Graph (ARG) wiring for app-build runs.
 * Proves: skeleton YAML (no static repair nodes) -> failure/verification event -> supervisor
 * propose -> validate -> durable ledger receipt -> apply & same-run resume -> visit budget cap
 * -> atomic rollback on invalid/failed apply -> non-regression on static repair branches.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideGraphApproval, readGraphRun, runGraph } from '../runner.js';
import {
  emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityRegistry,
} from '../capabilities.js';
import { registerAppBuildRichTraversal } from '../capability-providers/app-build-rich-traversal.js';
import { createGraphEventBus } from '../graph-events.js';
import {
  APP_BUILD_ARG_NODE_PREFIX, APP_BUILD_REPAIR_NEEDED_EVENT, isAppBuildArgNodeId,
  planAppBuildArgRepair, registerAppBuildArgAdapter,
} from './arg-repair-adapter.js';
import { APP_BUILD_MAX_REPAIRS } from './contracts.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function makeSkeletonGraph(root: string, options: { withReviewHitl?: boolean; withStaticRepair?: boolean } = {}): string {
  const graph = join(root, 'app-build.yaml');
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  const nodes = [
    '  - { id: source-reserve, type: capability, requires: source-build.reserve@1 }',
    '  - { id: file-plan, type: capability, requires: source-planning.file-plan@1, max_visits: 2 }',
    '  - { id: files, type: capability, requires: source-build.files@1, max_visits: 2 }',
    ...(options.withStaticRepair ? [
      '  - { id: classify-files, type: capability, requires: app-build.failure-cause@1, with: { phase: files }, max_visits: 2 }',
      '  - { id: repair-plan, type: capability, requires: app-build.repair-note@1, with: { cause: plan } }',
    ] : []),
    '  - { id: verify-repair, type: capability, requires: source-build.verify@1, max_visits: 2 }',
    '  - { id: materialize, type: capability, requires: source-build.materialize@1 }',
    ...(options.withReviewHitl ? [
      '  - id: review-publish',
      '    type: hitl',
      '    with: { approval: "publish?" }',
      '    hitl:',
      '      options:',
      '        - { key: y, exit: approved, default: false }',
      '        - { key: N, exit: declined, default: true }',
    ] : []),
  ];
  const edges = [
    '  - { from: source-reserve, on: outcome, map: { done: file-plan, failed: failed } }',
    '  - { from: file-plan, on: outcome, map: { done: files, failed: failed } }',
    ...(options.withStaticRepair ? [
      '  - { from: files, on: outcome, map: { done: verify-repair, failed: classify-files } }',
      '  - { from: classify-files, on: outcome, map: { plan: repair-plan, generation: failed, verification: failed, fatal: failed, failed: failed } }',
      '  - { from: repair-plan, on: outcome, map: { done: file-plan, failed: failed } }',
    ] : [
      '  - { from: files, on: outcome, map: { done: verify-repair, failed: failed } }',
    ]),
    '  - { from: verify-repair, on: outcome, map: { done: materialize, failed: failed } }',
    ...(options.withReviewHitl ? [
      '  - { from: materialize, on: outcome, map: { done: review-publish, failed: failed } }',
      '  - { from: review-publish, on: outcome, map: { approved: done, declined: failed } }',
    ] : [
      '  - { from: materialize, on: outcome, map: { done: done, failed: failed } }',
    ]),
  ];
  writeFileSync(graph, [
    'apiVersion: elanous.dev/graph/v2',
    'graph: { id: app-build, version: 1.0.0, layer: flow, purpose: arg-wiring-skeleton }',
    'entry: source-reserve',
    'nodes:',
    ...nodes,
    'edges:',
    ...edges,
    'terminal: [done, failed]',
    '',
  ].join('\n'));
  return graph;
}

function makeRegistry(hooks: {
  onFilePlan?: (outputs: Record<string, unknown>) => void;
  failFilesPlan?: readonly boolean[];
  failVerifyPlan?: readonly boolean[];
} = {}): GraphCapabilityRegistry {
  let registry = registerAppBuildRichTraversal(emptyGraphCapabilityRegistry());
  const filesOutcomes = [...(hooks.failFilesPlan ?? [])];
  const verifyOutcomes = [...(hooks.failVerifyPlan ?? [])];
  const contracts = [
    'source-build.reserve@1',
    'source-planning.file-plan@1',
    'source-build.files@1',
    'source-build.verify@1',
    'source-build.materialize@1',
  ] as const;
  for (const id of contracts) {
    registry = registerGraphCapabilityContract(registry, { id, input: { type: 'object' }, output: { type: 'object' } });
  }
  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'fake-reserve', provides: ['source-build.reserve@1'], tier: 'free',
    invoke: async () => ({ ok: true, outcome: 'done', result: { reserved: true } }),
  });
  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'fake-file-plan', provides: ['source-planning.file-plan@1'], tier: 'free',
    invoke: async (ctx) => {
      hooks.onFilePlan?.(ctx.outputs);
      return { ok: true, outcome: 'done', result: { planned: true } };
    },
  });
  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'fake-files', provides: ['source-build.files@1'], tier: 'free',
    invoke: async () => {
      if (filesOutcomes.shift() === true) {
        return { ok: true, outcome: 'failed', result: { failed: true, errorCode: 'BUILD_PLAN_MISMATCH' } };
      }
      return { ok: true, outcome: 'done', result: { written: true } };
    },
  });
  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'fake-verify', provides: ['source-build.verify@1'], tier: 'free',
    invoke: async () => {
      if (verifyOutcomes.shift() === true) {
        return {
          ok: true, outcome: 'failed',
          result: { failed: true, errorCode: 'BUILD_TESTS_FAILED', diagnosticExcerpt: 'expected /health 200' },
          evidence: { diagnosticSha256: 'a'.repeat(64) },
        };
      }
      return { ok: true, outcome: 'done', result: { verified: true } };
    },
  });
  return registerGraphCapabilityProviderDeclaration(registry, {
    id: 'fake-materialize', provides: ['source-build.materialize@1'], tier: 'free',
    invoke: async () => ({ ok: true, outcome: 'done', result: { materialized: true } }),
  });
}

test('skeleton app-build YAML dynamically appends a validated ARG repair node, records receipt, routes back to file-plan, and completes', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'app-build-arg-skeleton-'))); roots.push(root);
  const graph = makeSkeletonGraph(root);
  const observedRepairKeys: string[][] = [];
  const state = await runGraph(graph, {
    runId: 'arg-skeleton-1',
    input: { ask: 'build a ticket app', appSlug: 'demo-app', context: { memberId: 'owner-a' } },
    verifiedOwnerId: 'owner-a',
    quiet: true,
    deps: {
      root: join(root, 'state'),
      capabilityProviders: makeRegistry({
        failVerifyPlan: [true],
        onFilePlan: (outputs) => {
          observedRepairKeys.push(Object.keys(outputs).filter(key => key.startsWith(APP_BUILD_ARG_NODE_PREFIX)));
        },
      }),
    },
  });

  expect(state.status).toBe('done');
  expect(state.graphRevision).toBe(2);
  expect(state.adaptiveAppBuildNodeAppends).toHaveLength(1);
  const receipt = state.adaptiveAppBuildNodeAppends![0]!;
  expect(receipt.graphRevision).toBe(2);
  expect(isAppBuildArgNodeId(receipt.request.node.nodeId)).toBe(true);
  expect(receipt.request.node.requires).toBe('app-build.repair-note@1');
  expect(receipt.request.returnTo).toBe('file-plan');
  expect(state.subscriptionGraphAppends).toHaveLength(1);
  expect(state.path).toContain(receipt.request.node.nodeId);
  expect(state.path.filter(node => node === 'file-plan')).toHaveLength(2);
  // Second file-plan visit saw the dynamically appended repair-note output.
  expect(observedRepairKeys).toEqual([[], [receipt.request.node.nodeId]]);
});

test('same-run resume after HITL pause preserves dynamically appended ARG subgraph and receipts', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'app-build-arg-resume-'))); roots.push(root);
  const graph = makeSkeletonGraph(root, { withReviewHitl: true });
  const stateRoot = join(root, 'state');
  const runId = 'arg-resume-1';
  const input = { ask: 'build a ticket app', appSlug: 'demo-app', context: { memberId: 'owner-a' } };
  const awaiting = await runGraph(graph, {
    runId, input, verifiedOwnerId: 'owner-a', quiet: true,
    deps: { root: stateRoot, capabilityProviders: makeRegistry({ failVerifyPlan: [true] }) },
  });
  expect(awaiting.status).toBe('awaiting-approval');
  expect(awaiting.graphRevision).toBe(2);
  expect(awaiting.adaptiveAppBuildNodeAppends).toHaveLength(1);

  decideGraphApproval('app-build', runId, 'approved', 'owner-a', stateRoot, { nodeId: 'review-publish', visit: 1 });
  const completed = await runGraph(graph, {
    resumeRunId: runId, verifiedOwnerId: 'owner-a', quiet: true,
    deps: { root: stateRoot, capabilityProviders: makeRegistry() },
  });
  expect(completed.status).toBe('done');
  expect(completed.runId).toBe(runId);
  expect(completed.graphRevision).toBe(2);
  expect(completed.adaptiveAppBuildNodeAppends).toHaveLength(1);
  const persisted = readGraphRun('app-build', runId, stateRoot);
  expect(persisted.adaptiveAppBuildNodeAppends).toEqual(awaiting.adaptiveAppBuildNodeAppends);
});

test('visit budget cap stops repeated ARG repair appends and ends cleanly at failed', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'app-build-arg-budget-'))); roots.push(root);
  const graph = makeSkeletonGraph(root);
  const state = await runGraph(graph, {
    runId: 'arg-budget-1',
    input: { ask: 'build a ticket app', appSlug: 'demo-app', context: { memberId: 'owner-a' } },
    verifiedOwnerId: 'owner-a',
    quiet: true,
    deps: {
      root: join(root, 'state'),
      // Fail verify on every visit so file-plan hits its max_visits ceiling.
      capabilityProviders: makeRegistry({ failVerifyPlan: [true, true, true, true] }),
    },
  });

  expect(state.status).toBe('failed');
  expect(state.path.filter(node => node === 'file-plan')).toHaveLength(2);
  expect(state.adaptiveAppBuildNodeAppends).toHaveLength(1);
  expect(state.graphRevision).toBe(2);
});

test('tampered supervisor proposal and persistence failure are rejected/rolled back with zero partial state', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'app-build-arg-rollback-'))); roots.push(root);
  const graph = makeSkeletonGraph(root);

  // 1. Disallowed capability contract in supervisor proposal is refused; no append applied.
  const tampered = await runGraph(graph, {
    runId: 'arg-tampered-1',
    input: { ask: 'build a ticket app', appSlug: 'demo-app', context: { memberId: 'owner-a' } },
    verifiedOwnerId: 'owner-a',
    quiet: true,
    deps: {
      root: join(root, 'state-tampered'),
      capabilityProviders: makeRegistry({ failVerifyPlan: [true] }),
      appBuildArgPropose: (_event, planned) => planned.action !== 'append-repair-and-resume' ? planned : {
        action: 'append-repair-and-resume',
        request: {
          ...planned.request,
          node: { ...planned.request.node, requires: 'source-build.publish@1' as never },
        },
      },
    },
  });
  expect(tampered.status).toBe('failed');
  expect(tampered.graphRevision).toBe(1);
  expect(tampered.adaptiveAppBuildNodeAppends).toBeUndefined();
  expect(tampered.subscriptionGraphAppends).toBeUndefined();

  // 2. Persistence error during append triggers atomic rollback (graphRevision & append arrays stay clean).
  let tripped = false;
  const rolledBack = await runGraph(graph, {
    runId: 'arg-rollback-1',
    input: { ask: 'build a ticket app', appSlug: 'demo-app', context: { memberId: 'owner-a' } },
    verifiedOwnerId: 'owner-a',
    quiet: true,
    deps: {
      root: join(root, 'state-rollback'),
      capabilityProviders: makeRegistry({ failVerifyPlan: [true] }),
      beforePersist: (candidate) => {
        if (!tripped && (candidate.adaptiveAppBuildNodeAppends?.length ?? 0) > 0) {
          tripped = true;
          throw new Error('injected persist failure during ARG append');
        }
      },
    },
  });
  expect(tripped).toBe(true);
  expect(rolledBack.status).toBe('failed');
  expect(rolledBack.graphRevision).toBe(1);
  expect(rolledBack.adaptiveAppBuildNodeAppends).toBeUndefined();
  expect(rolledBack.subscriptionGraphAppends).toBeUndefined();
});

test('static repair branches are left untouched without duplicate ARG appends', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'app-build-arg-static-'))); roots.push(root);
  const graph = makeSkeletonGraph(root, { withStaticRepair: true });
  const state = await runGraph(graph, {
    runId: 'arg-static-1',
    input: { ask: 'build a ticket app', appSlug: 'demo-app', context: { memberId: 'owner-a' } },
    verifiedOwnerId: 'owner-a',
    quiet: true,
    deps: {
      root: join(root, 'state'),
      capabilityProviders: makeRegistry({ failFilesPlan: [true] }),
    },
  });
  expect(state.status).toBe('done');
  expect(state.path).toContain('repair-plan');
  expect(state.adaptiveAppBuildNodeAppends).toBeUndefined();
});

test('planner and adapter enforce APP_BUILD_MAX_REPAIRS ceiling and idempotent receipts', async () => {
  const exhausted = planAppBuildArgRepair({
    graphId: 'app-build', runId: 'r1', eventId: 'app-build:r1:1', afterNodeId: 'verify-repair',
    data: {
      phase: 'verify-repair', cause: 'verification', diagnosticSha256: 'b'.repeat(64), returnTo: 'file-plan',
      visitState: { returnToVisits: 1, appendedRepairs: APP_BUILD_MAX_REPAIRS },
      visitLimits: { returnToMaxVisits: 3, maxAppendedRepairs: APP_BUILD_MAX_REPAIRS },
    },
  });
  expect(exhausted).toEqual({ action: 'skip', reason: 'app-build-arg-repair-budget-exhausted' });

  const bus = createGraphEventBus();
  let calls = 0;
  const dispose = registerAppBuildArgAdapter(bus, { graphId: 'app-build', runId: 'r1', dryRun: false }, {
    appendNode: async () => {
      calls++;
      return { disposition: calls === 1 ? 'appended' : 'already-appended', graphRevision: 2 };
    },
  });
  try {
    const event = {
      eventId: 'app-build:r1:1', sequence: 1, emittedAt: new Date().toISOString(),
      graphId: 'app-build', runId: 'r1', type: APP_BUILD_REPAIR_NEEDED_EVENT,
      source: { kind: 'node' as const, nodeId: 'verify-repair' },
      data: {
        phase: 'verify-repair', cause: 'verification', diagnosticSha256: 'c'.repeat(64), returnTo: 'file-plan',
        visitState: { returnToVisits: 1, appendedRepairs: 0 },
        visitLimits: { returnToMaxVisits: 2, maxAppendedRepairs: APP_BUILD_MAX_REPAIRS },
      },
    };
    await bus.publish(event);
    await bus.flush({ graphId: 'app-build', runId: 'r1' });
    expect(calls).toBe(1);
  } finally { dispose(); }
});
