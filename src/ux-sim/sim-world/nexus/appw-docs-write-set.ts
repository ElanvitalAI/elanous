import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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
  id: 'APPW-DOCS-WRITE-SET', title: 'App planning writes the project documents without overwriting edits',
  async run(ctx) {
    const folder = join(ctx.universeRoot, 'project'); mkdirSync(folder);
    async function planApp(root: string, run: string, withoutDb = false) {
      const registry = createSourcePlanningRegistry({ projectFolder: root, callLLM: async prompt => ({
        text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Book an appointment', source: 'assumed' }], cloudExpansion: false, cloudParts: [] }
          : prompt.includes('Stage: architecture.') ? architecture(withoutDb) : plan), provider: 'fixture', model: 'fixture' }) });
      return runGraph(graph, { input: { ask: 'Plan a booking app', skipInterview: true }, verifiedOwnerId: 'synthetic-owner', quiet: true,
        deps: { root: join(ctx.universeRoot, run), capabilityProviders: registry } });
    }
    const first = await planApp(folder, 'first');
    if (first.status !== 'done') return simWorldFailure(`U1 expected completed plan; observed ${JSON.stringify({ status: first.status, nodes: first.nodes })}`);
    const expected = ['00-overview.md', '01-requirements.md', '02-ux.md', '03-frontend.md', '04-backend.md', '05-data.md', '06-cloud.md', '07-deploy.md', 'sequence.mmd', 'data.mmd'];
    const names = readdirSync(join(folder, 'docs'));
    const missing = expected.filter(name => !names.includes(name));
    if (missing.length) return simWorldFailure(`C1 expected all project documents; observed missing ${JSON.stringify(missing)}`);
    for (const [file, id] of [['01-requirements.md', 'REQ-1'], ['01-requirements.md', 'NFR-1'], ['02-ux.md', 'SCR-booking'], ['04-backend.md', 'API-book'], ['05-data.md', 'TBL-booking']]) {
      if (!readFileSync(join(folder, 'docs', file!), 'utf8').includes(id!)) return simWorldFailure(`C1 expected ${id} in ${file}; observed it missing`);
    }
    const requirements = join(folder, 'docs', '01-requirements.md');
    writeFileSync(requirements, 'Person edited this requirement.\n');
    const second = await planApp(folder, 'second');
    const actual = readFileSync(requirements, 'utf8');
    if (second.status !== 'done' || actual !== 'Person edited this requirement.\n') return simWorldFailure(`C2 expected completed replan and retained edit; observed ${JSON.stringify({ status: second.status, actual })}`);
    const proposals = readdirSync(join(folder, 'docs')).filter(name => /^01-requirements\.proposal.*\.md$/u.test(name));
    if (!proposals.length || !readFileSync(join(folder, 'docs', proposals[0]!), 'utf8').includes('REQ-1')) return simWorldFailure(`C2 expected a requirements proposal with REQ-1; observed ${JSON.stringify(proposals)}`);
    const outputs = second.nodes.map(item => typeof item.output === 'string' ? JSON.parse(item.output) : item.output);
    if (!outputs.some(output => JSON.stringify(output).includes('changed'))) return simWorldFailure(`C2 expected changed proposal on planning result; observed ${JSON.stringify(outputs)}`);
    const noDb = join(ctx.universeRoot, 'no-db'); mkdirSync(noDb);
    const third = await planApp(noDb, 'third', true);
    const data = third.status === 'done' ? readFileSync(join(noDb, 'docs', '05-data.md'), 'utf8') : '';
    if (data !== 'This plan does not use a database.\n') return simWorldFailure(`E1 expected one sentence stating no database; observed ${JSON.stringify({ status: third.status, data })}`);
    ctx.recorder.event('app-planning.documents', { files: names.length, proposals: proposals.length, noDatabase: true });
    return { ok: true };
  },
}];
