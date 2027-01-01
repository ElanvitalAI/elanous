import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { createChildPluginRuntimeContract } from '../../../cli/child-plugin-runtime.js';
import { createRichSourceBuildWithApprovalRegistry } from '../../../graph-runner/capability-providers/app-build-rich-traversal.js';
import { ProjectStore } from '../../../project/project-store.js';
import { getElanousConfigDir } from '../../../elanous-config-dir.js';

const graph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
const bodies: Record<string, string> = {
  context: '### SCR-booking\nThe booking screen submits a booking.\n```mermaid\ngraph TD\n Browser-->API\n API-->DB\n```',
  dataModel: '### TBL-booking\nA booking has an id.\n```mermaid\nerDiagram\n BOOKING {\n string id PK\n }\n```',
  api: '### API-book\nPOST /bookings creates a booking.\n[Implementation](backend/source.ts)',
  sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: Book\n API-->>Browser: Created\n```',
  deployment: 'Runs locally; cloud is an optional unbuilt proposal.', security: 'Validate input.',
  tradeOffs: '### NFR-1\nOne local instance supports the initial workload.', operations: 'Health check and restart.',
};
const plan = { plan: ['architecture', 'database', 'backend', 'frontend', 'test'].map((role, index) => ({ path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : `${role}/source.ts`, purpose: role, role, dependsOn: index ? ['ARCHITECTURE.md'] : [] })) };
const architecture = (withoutDb: boolean) => ({
  testStrategyTitle: 'Test strategy',
  testStrategy: [{ id: 'roundtrip', kind: 'api', target: 'Check booking', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }],
  sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `Concrete ${key}`])),
  markdown: ARCHITECTURE_SECTIONS.map(key => `## ${key}\n${withoutDb && key === 'dataModel' ? 'This plan uses no database.\n```mermaid\nerDiagram\n ITEM {\n string id\n }\n```' : bodies[key]}`).join('\n'),
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-GOALS-FROM-DOCS', title: 'Document edits reach file planning',
  async run(ctx) {
    const folder = join(ctx.universeRoot, 'project'); mkdirSync(folder);
    let filePrompt = '';
    const registry = createSourcePlanningRegistry({ projectFolder: folder, callLLM: async prompt => {
      if (prompt.includes('Stage: file-plan.')) filePrompt = prompt;
      return { text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Book an appointment', source: 'assumed' }], cloudExpansion: false, cloudParts: [] }
        : prompt.includes('Stage: architecture.') ? architecture(false) : plan), provider: 'fixture', model: 'fixture' };
    } });
    async function run(name: string) {
      return runGraph(graph, { input: { ask: 'Plan a booking app', skipInterview: true }, verifiedOwnerId: 'synthetic-owner', quiet: true,
        deps: { root: join(ctx.universeRoot, name), capabilityProviders: registry } });
    }
    const first = await run('first');
    if (first.status !== 'done') return simWorldFailure(`Expected initial plan done; observed ${first.status}`);
    const requirement = join(folder, 'docs', '01-requirements.md');
    writeFileSync(requirement, '# Requirements\n\n### REQ-3\nAn obsolete reminder.\n');
    const before = await run('before-edit');
    if (before.status !== 'done' || !filePrompt.includes('REQ-3')) return simWorldFailure(`Expected REQ-3 before edit; observed ${JSON.stringify({ status: before.status, filePrompt })}`);
    writeFileSync(requirement, '# Requirements\n\n### REQ-7\nA reminder one day before.\n');
    const second = await run('second');
    if (second.status !== 'done' || !filePrompt.includes('REQ-7') || filePrompt.includes('REQ-3'))
      return simWorldFailure(`Expected edited REQ-7 and no REQ-3 in file plan prompt; observed ${JSON.stringify({ status: second.status, filePrompt })}`);
    if (!filePrompt.includes('documentSnapshot') || !filePrompt.includes('version'))
      return simWorldFailure(`Expected versioned document snapshot; observed ${filePrompt}`);
    const project = new ProjectStore(getElanousConfigDir()).create({ name: 'Synthetic planning project', primaryFolder: folder });
    const base = createRichSourceBuildWithApprovalRegistry();
    let shippedPrompt = '';
    const planner = createSourcePlanningRegistry({ callLLM: async prompt => {
      if (prompt.includes('Stage: file-plan.')) shippedPrompt = prompt;
      return { text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Book an appointment', source: 'assumed' }], cloudExpansion: false, cloudParts: [] }
        : prompt.includes('Stage: architecture.') ? architecture(false) : plan), provider: 'fixture', model: 'fixture' };
    } }).providers.find(provider => provider.id === 'source-planning')!;
    const providerRegistry = { ...base, providers: base.providers.map(provider => {
      if (provider.id === 'source-planning') return planner;
      if (provider.id === 'app-build-owner-publish-approval') return provider;
      return { ...provider, invoke: async (context: import('../../../graph-runner/in-process-registry.js').InProcessHandlerContext) => {
        const node = context.nodeId;
        if (node === 'source-items') return { ok: true, outcome: 'done' as const, result: { items: [
          { kind: 'web', requested: false }, { kind: 'document', requested: false }, { kind: 'aside', requested: false }] } };
        if (node === 'assumptions') return { ok: true, outcome: 'done' as const, result: { assumptions: [], repairUsed: 0 } };
        if (node === 'architecture') return { ok: true, outcome: 'done' as const, result: { architecture: architecture(false), repairUsed: 0 } };
        return { ok: true, outcome: 'done' as const, result: {} };
      } };
    }) };
    const beforeDocs = readFileSync(requirement, 'utf8');
    const entry = createChildPluginRuntimeContract({ verifiedOwner: { id: 'synthetic-owner', appSlug: 'booking' },
      graphDeps: { root: join(ctx.universeRoot, 'shipped'), capabilityProviders: providerRegistry },
      appBuildProjectCwd: () => folder, requestConfirmation: async () => true });
    const shippedResult = await entry.dispatchPluginTool('app_build', { ask: 'Plan a booking app', seedRequested: false,
      artifactMetadata: { runtime: { startCommand: ['bun', 'backend/source.ts'], healthPath: '/health' } } });
    if (!shippedPrompt.includes('REQ-7') || !shippedPrompt.includes('documentSnapshot'))
      return simWorldFailure(`Expected shipped entry to read the active project document REQ-7; observed ${JSON.stringify({ project: project.id, shippedPrompt, shippedResult })}`);
    const afterDocs = readFileSync(requirement, 'utf8');
    if (afterDocs !== beforeDocs) return simWorldFailure(`Expected unchanged requirements; observed ${JSON.stringify(afterDocs)}`);
    const unrelated = join(ctx.universeRoot, 'unrelated'); mkdirSync(unrelated);
    shippedPrompt = '';
    const outsider = createChildPluginRuntimeContract({ verifiedOwner: { id: 'synthetic-owner', appSlug: 'booking' },
      graphDeps: { root: join(ctx.universeRoot, 'outsider'), capabilityProviders: providerRegistry },
      appBuildProjectCwd: () => unrelated, requestConfirmation: async () => true });
    await outsider.dispatchPluginTool('app_build', { ask: 'Plan a booking app', seedRequested: false, projectFolder: folder,
      artifactMetadata: { runtime: { startCommand: ['bun', 'backend/source.ts'], healthPath: '/health' } } });
    if (!shippedPrompt || shippedPrompt.includes('REQ-7') || shippedPrompt.includes('documentSnapshot'))
      return simWorldFailure(`Expected an unrelated working directory and forged folder to read no project documents; observed ${JSON.stringify({ shippedPrompt })}`);
    ctx.recorder.event('planning.documents', { editedRequirement: true, shippedEntry: true });
    return { ok: true };
  },
}];
