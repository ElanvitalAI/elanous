import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../graph-runner/runner.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../graph-runner/capabilities.js';
import { createAppLifecycleStore } from '../nexus/apps/app-db.js';
import { createAppLifecycleEvent } from '../nexus/apps/app-lifecycle-ledger.js';
import { appBuildHistory } from './build-history.js';
import { simWorldScenarios } from '../ux-sim/sim-world/nexus/apps-build-log-kept-rest-open.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

test('version history reads actual graph steps without inventing missing runs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-build-history-'));
  const store = createAppLifecycleStore(join(root, 'lifecycle.sqlite'));
  try {
    const graph = join(root, 'graph.yaml');
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    writeFileSync(graph, `graph_id: fixture-build\nversion: 1\nentry_node: build\nterminal_nodes: [done]\nnodes:\n  - { node_id: build, kind: capability, recipe: none, requires: demo.build@1, max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: build, to: done }\n`);
    const registry = registerGraphCapabilityProviderDeclaration(registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), { id: 'demo.build@1', input: { type: 'object' }, output: { type: 'object' } }), { id: 'demo-build', provides: ['demo.build@1'], tier: 'free', invoke: () => ({ ok: true, outcome: 'done', result: {} }) });
    const state = await runGraph(graph, { runId: 'run-one', input: { appSlug: 'notes' }, quiet: true, deps: { root, capabilityProviders: registry } });
    expect(state.status).toBe('done');
    store.appendEvent(createAppLifecycleEvent({ appId: 'notes', action: 'created', actor: 'system', environment: 'live', appVersion: 'v1', runId: 'run-one' }));
    store.appendEvent(createAppLifecycleEvent({ appId: 'notes', action: 'simulated', actor: 'system', environment: 'simulation', appVersion: 'v2', runId: 'missing' }));
    const history = appBuildHistory(root, 'notes', store);
    expect(history[0]).toMatchObject({ version: 'v1', outcome: 'done', steps: [{ name: 'build', outcome: 'passed' }] });
    expect(history[0]!.steps[0]!.startedAt).toMatch(/^20/);
    expect(history[0]!.steps[0]!.endedAt).toMatch(/^20/);
    expect(history[1]).toEqual({ version: 'v2', runId: 'missing', outcome: 'unknown', steps: [], failureLine: null });
    expect(appBuildHistory(root, 'other', store)).toEqual([]);
    const failedGraph = join(root, 'failed.yaml');
    writeFileSync(failedGraph, `graph_id: fixture-failed\nversion: 1\nentry_node: build\nterminal_nodes: [failed]\nnodes:\n  - { node_id: build, kind: capability, recipe: none, requires: demo.build@1, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: build, to: failed }\n`);
    const failedRegistry = registerGraphCapabilityProviderDeclaration(registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), { id: 'demo.build@1', input: { type: 'object' }, output: { type: 'object' } }), { id: 'demo-build', provides: ['demo.build@1'], tier: 'free', invoke: () => ({ ok: true, outcome: 'failed', result: { failed: true, diagnosticExcerpt: 'FAIL tests/main.test.ts: expected 200' } }) });
    const failed = await runGraph(failedGraph, { runId: 'run-two', input: { appSlug: 'notes' }, quiet: true, deps: { root, capabilityProviders: failedRegistry } });
    expect(failed.status).toBe('failed');
    store.appendEvent(createAppLifecycleEvent({ appId: 'notes', action: 'simulated', actor: 'system', environment: 'simulation', appVersion: 'v3', runId: 'run-two', outcome: 'failed' }));
    expect(appBuildHistory(root, 'notes', store)[2]).toMatchObject({ version: 'v3', outcome: 'failed', failureLine: 'FAIL tests/main.test.ts: expected 200', steps: [{ name: 'build', outcome: 'failed' }] });
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('build history scene retains a bounded failure diagnostic through the real route', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-build-history-scene-'));
  try {
    const result = await simWorldScenarios[0]!.run({
      scenarioId: 'APPS-BUILD-LOG-KEPT-REST-OPEN', universeRoot: root, recorder: { event() {} },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
