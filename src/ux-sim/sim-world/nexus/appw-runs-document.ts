import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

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
  id: 'APPW-RUNS-DOCUMENT', title: 'Planned apps describe where they run',
  async run(ctx) {
    const folder = join(ctx.universeRoot, 'project'); mkdirSync(folder);
    async function planApp(root: string, run: string, always = false) {
      const registry = createSourcePlanningRegistry({ projectFolder: root, interview: { askQuestion: async () => ({ answers: always ? { availability: '항상' } : {} as Record<string, string> }) }, callLLM: async prompt => ({
        text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Book an appointment', source: 'assumed' }], cloudExpansion: false, cloudParts: [] }
          : prompt.includes('Stage: architecture.') ? architecture(false) : plan), provider: 'fixture', model: 'fixture' }) });
      return runGraph(graph, { input: { ask: '예약 앱 하나 만들어 줘' }, verifiedOwnerId: 'synthetic-owner', quiet: true,
        deps: { root: join(ctx.universeRoot, run), capabilityProviders: registry } });
    }
    const first = await planApp(folder, 'first');
    if (first.status !== 'done') return simWorldFailure(`U1 expected completed plan; observed ${JSON.stringify({ status: first.status, nodes: first.nodes })}`);
    const path = join(folder, 'docs', '06-runs.md');
    let text = '';
    try { text = readFileSync(path, 'utf8'); } catch { return simWorldFailure('C1 expected 06-runs.md; observed missing'); }
    for (const expected of ['# Runs on this computer (step a)', 'This computer can run the app natively.', 'nothing has to be installed', 'Next: step b']) {
      if (!text.includes(expected)) return simWorldFailure(`C1 expected ${JSON.stringify(expected)}; observed ${JSON.stringify(text)}`);
    }
    const second = await planApp(folder, 'second', true);
    if (second.status !== 'done') return simWorldFailure(`E1 expected completed replan; observed ${JSON.stringify({ status: second.status, nodes: second.nodes })}`);
    const after = readFileSync(path, 'utf8');
    for (const expected of ['# Runs on a joined computer (step c)', 'The app must run while this computer is off.', 'Needs: A joined computer.', 'Before: step a.']) {
      if (!after.includes(expected)) return simWorldFailure(`E1 expected ${JSON.stringify(expected)}; observed ${JSON.stringify(after)}`);
    }
    const third = await planApp(folder, 'third', true);
    const repeated = readFileSync(path, 'utf8');
    if (third.status !== 'done' || repeated !== after) return simWorldFailure(`E1 expected unchanged document on retry; observed ${JSON.stringify({ status: third.status, repeated })}`);
    ctx.recorder.event('app-planning.runs-document', { present: true, replanned: true });
    return { ok: true };
  },
}];
