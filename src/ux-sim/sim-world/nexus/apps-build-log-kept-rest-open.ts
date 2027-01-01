// Partial: the shipped source-build verification provider preserves bounded failure diagnostics.
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../../graph-runner/capabilities.js';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { createAppLifecycleEvent } from '../../../nexus/apps/app-lifecycle-ledger.js';
import { handleMyApps } from '../../../app-card/routes.js';
import type { AppCardSources } from '../../../app-card/list.js';
import { createSourceBuildRegistry } from '../../../graph-runner/capability-providers/source-build.js';
import { generatePlannedFiles } from '../../../graph-runner/app-build/file-generation.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import type { createBuildExecution } from '../../../graph-runner/app-build/build-execution.js';
import type { InProcessHandlerContext } from '../../../graph-runner/in-process-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-BUILD-LOG-KEPT-REST-OPEN',
  title: 'Build diagnostics retain their beginning and end',
  async run(ctx) {
    try {
      const assumptions = [{ statement: 'assumed: Use local built-in storage.', source: 'assumed' as const }];
      const diagrams: Record<string, string> = { context: '```mermaid\ngraph TD\n Browser-->API\n API-->Store\n```', dataModel: '```mermaid\nerDiagram\n RECORD {\n string id PK\n }\n```', sequences: '```mermaid\nsequenceDiagram\n Browser->>API: create record\n API-->>Browser: record\n```' };
      const architecture = { sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, 'Concrete ' + key])), markdown: ARCHITECTURE_SECTIONS.map(key => '## ' + key + '\nConcrete ' + key + '\n' + (diagrams[key] ?? '') + (key === 'api' ? '\n[API](backend/main.ts)' : '')).join('\n') };
      const plan = [{ path: 'ARCHITECTURE.md', role: 'architecture' }, { path: 'database/schema.ts', role: 'database' }, { path: 'backend/main.ts', role: 'backend' }, { path: 'frontend/index.html', role: 'frontend' }, { path: 'tests/main.test.ts', role: 'test' }].map(file => ({ ...file, purpose: 'Complete ' + file.role, dependsOn: file.role === 'architecture' ? [] : ['ARCHITECTURE.md'] }));
      const planning = { assumptions, architecture, plan, seedRequested: false };
      const generated = await generatePlannedFiles(planning, { callLLM: async prompt => {
        const request = JSON.parse(prompt);
        return JSON.stringify({ path: request.file.path, content: 'export const source = "SYNTHETIC_FILE_BYTES_NOT_INLINE";' });
      } });
      if (!generated.ok) throw new Error('fixture checkpoint: ' + generated.code + ' ' + generated.file + ' ' + generated.lastError);
      let checkpoint = generated.resume;
      const diagnostic = 'BEGIN BUILD\n' + 'middle '.repeat(1000) + '\nFAIL tests/main.test.ts: expected 200';
      const host = {
        load: async () => checkpoint,
        save: async (_grant: unknown, planDigest: string, files: typeof checkpoint.files) => { checkpoint = { planDigest, files }; return {}; },
        verify: async () => ({ passed: false, diagnostic, fileDigest: 'fixture', sandbox: 'fake', testReceipts: [] }),
      } as unknown as ReturnType<typeof createBuildExecution>;
      const environment = { runtime: { command: 'bun', version: '1.4.2', platform: 'darwin' }, builtinModules: ['bun:sqlite', 'node:fs'], testModules: ['bun:test'], storageModules: ['bun:sqlite'], apiSurfaces: [{ module: 'bun:sqlite', exports: ['Database'], classes: [{ name: 'Database', methods: ['exec', 'query', 'run'] }] }], nodeModulesPresent: false, installedPackages: [], packageInstallAvailable: false, network: 'off', writableArtifactRoot: true, writableTempRoot: true, portBindingAvailable: false, sandbox: 'darwin-private-netoff-envempty' };
      const registry = createSourceBuildRegistry({ host, readEnvironment: () => environment as never,
        callLLM: async prompt => { const request = JSON.parse(prompt.split('\nDeployment contract:')[0]!); return { text: JSON.stringify({ path: request.file.path, content: 'export const value = 1;' }), provider: 'fake', model: 'fake' }; },
        recordModelRaw: () => ({ path: '/fake', sha256: 'fake' }) });
      const provider = registry.providers.find(item => item.id === 'source-build')!;
      const grant = { ownerId: 'owner', runId: 'run', appSlug: 'notes' };
      const response = await provider.invoke({ graphId: ctx.scenarioId, runId: 'run', nodeId: ctx.scenarioId, verifiedOwnerId: 'owner', requires: 'source-build.verify@1', input: { stage: 'verify' }, graphInput: { appSlug: 'notes', seedRequested: false, artifactMetadata: {} }, outputs: { 'source-reserve': { result: { grant, environmentReceipt: { path: '/fake', sha256: 'fake' } } }, 'file-plan': { result: { assumptions, architecture, plan } } } } as InProcessHandlerContext);
      assert.equal(response.outcome, 'failed');
      assert.equal(response.error, 'BUILD_TESTS_EXHAUSTED', 'verification must exhaust retries: ' + JSON.stringify(response));
      const excerpt = String(response.evidence?.diagnosticExcerpt);
      assert.ok(excerpt.startsWith('BEGIN BUILD\n'), 'diagnostic beginning retained');
      assert.ok(excerpt.includes('[... diagnostic omitted ...]'), 'diagnostic omission indicated');
      assert.ok(excerpt.endsWith('FAIL tests/main.test.ts: expected 200'), 'diagnostic end retained');
      assert.ok(Buffer.byteLength(excerpt) <= 2048, 'diagnostic cap retained');
      const root = join(ctx.universeRoot, 'history-' + crypto.randomUUID());
      mkdirSync(root, { recursive: true });
      const graph = join(root, 'graph.yaml');
      writeFileSync(join(root, 'recipes.yaml'), '{}\n');
      writeFileSync(graph, `graph_id: fixture-build\nversion: 1\nentry_node: build\nterminal_nodes: [failed]\nnodes:\n  - { node_id: build, kind: capability, recipe: none, requires: demo.build@1, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: build, to: failed }\n`);
      const fixture = registerGraphCapabilityProviderDeclaration(registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), { id: 'demo.build@1', input: { type: 'object' }, output: { type: 'object' } }), { id: 'demo-build', provides: ['demo.build@1'], tier: 'free', invoke: () => ({ ok: true, outcome: 'failed', result: { failed: true, diagnosticExcerpt: 'FAIL tests/main.test.ts: expected 200' } }) });
      const built = await runGraph(graph, { runId: 'run-one', input: { appSlug: 'notes' }, quiet: true, deps: { root, capabilityProviders: fixture } });
      assert.equal(built.status, 'failed');
      const db = join(root, 'lifecycle.sqlite');
      const writer = createAppLifecycleStore(db);
      writer.appendEvent(createAppLifecycleEvent({ appId: 'notes', action: 'created', actor: 'system', environment: 'simulation', appVersion: 'v7', runId: 'run-one' }));
      writer.close();
      const source = { root, host: { slugs: ['notes'], getManifest: () => ({ title: 'Notes', version: 'v7' }) },
        lifecycles: () => { const dbh = createAppLifecycleStore(db); try { return dbh.snapshots(); } finally { dbh.close(); } },
        lifecycleStore: () => createAppLifecycleStore(db), versions: () => ({ list: () => [], close: () => {} }) } as unknown as AppCardSources;
      const responseHistory = await handleMyApps(new Request('http://localhost/v1/my-apps/hosted%3Anotes/build-history'), source);
      assert.equal(responseHistory.status, 200);
      const history = await responseHistory.json() as { builds: Array<{ version: string; outcome: string; failureLine: string | null; steps: Array<{ name: string; outcome: string; startedAt: string; endedAt: string }> }> };
      assert.equal(history.builds[0]?.version, 'v7');
      assert.equal(history.builds[0]?.outcome, 'failed');
      assert.equal(history.builds[0]?.failureLine, 'FAIL tests/main.test.ts: expected 200');
      assert.equal(history.builds[0]?.steps[0]?.name, 'build');
      assert.equal(history.builds[0]?.steps[0]?.outcome, 'failed');
      assert.match(history.builds[0]!.steps[0]!.startedAt, /^20/u);
      assert.match(history.builds[0]!.steps[0]!.endedAt, /^20/u);
      ctx.recorder.event('build-diagnostic', { outcome: response.outcome, bounded: true });
      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.message : String(error) }; }
  },
}];
