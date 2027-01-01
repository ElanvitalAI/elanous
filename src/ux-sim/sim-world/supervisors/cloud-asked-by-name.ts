import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const graph = join(repo, 'plugins/elanous-app-build/graph/app-build-plan.yaml');
const outsideRequests = ['put it on a server', '서버에 배포해줘', 'so others can access it from outside', '외부에서 접속하게 해줘'];
const diagrams: Record<string, string> = {
  context: '```mermaid\ngraph TD\n Browser-->API\n API-->SQLite\n```',
  dataModel: '```mermaid\nerDiagram\n RECORD {\n string id PK\n }\n```',
  sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: POST record\n API-->>Browser: Created record\n```',
};
const architecture = { testStrategyTitle: 'Test strategy', testStrategy: [{ id: 'roundtrip', kind: 'api', target: 'Validate a record round trip', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }],
  markdown: ARCHITECTURE_SECTIONS.map(key => '## ' + key + '\nConcrete synthetic ' + key + (diagrams[key] ? '\n' + diagrams[key] : '') + (key === 'api' ? '\n[API implementation](backend/source.ts)' : '')).join('\n'),
  sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, 'Concrete synthetic ' + key])) };
const plan = { plan: ['architecture', 'database', 'backend', 'frontend', 'test', 'seed'].map((role, i) => ({ path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : role + '/source.ts', purpose: role, role, dependsOn: i ? ['ARCHITECTURE.md'] : [] })) };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLOUD-ASKED-BY-NAME', title: 'Named cloud requests and local outside access',
  async run(ctx) {
    const isolated = join(ctx.universeRoot, 'policy-root');
    mkdirSync(isolated, { recursive: true });
    cpSync(join(repo, 'graphs'), join(isolated, 'graphs'), { recursive: true });
    cpSync(join(repo, 'packs'), join(isolated, 'packs'), { recursive: true });
    const policyPath = join(isolated, 'graphs/policies/app-rules.json');
    const policy = JSON.parse(readFileSync(policyPath, 'utf8'));
    const names = [...policy.cloudRequest.names, 'Northstar Compute'];
    const negations = [...policy.cloudRequest.negations];
    policy.cloudRequest.names.push('Northstar Compute');
    writeFileSync(policyPath, JSON.stringify(policy));
    const previous = process.env.ELANOUS_RUNTIME_ROOT;
    process.env.ELANOUS_RUNTIME_ROOT = isolated;
    let index = 0;
    try {
      async function design(ask: string): Promise<string> {
        const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
          const response = prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Use local storage.', source: 'assumed' }], cloudExpansion: false, cloudParts: ['files', 'database-file', 'sign-in', 'queue', 'cache', 'worker'] }
            : prompt.includes('Stage: architecture.') ? architecture : plan;
          return { text: JSON.stringify(response), provider: 'fake', model: 'fake' };
        } });
        const state = await runGraph(graph, { input: { ask, seedRequested: true }, verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: join(ctx.universeRoot, `plan-${index++}`), capabilityProviders: registry } });
        if (state.status !== 'done') throw new Error(`Graph failed for ${ask}: ${state.status}`);
        for (const node of state.nodes) {
          const raw = node.output;
          const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { result?: { architecture?: { markdown?: string } } } | undefined;
          const markdown = parsed?.result?.architecture?.markdown;
          if (typeof markdown === 'string') return markdown;
        }
        throw new Error(`No architecture for ${ask}`);
      }
      for (const name of [...names, 'Northstar Compute']) {
        for (const ask of [`Build an app using ${name}`, `${name} 사용해서 앱 만들어줘`]) {
          const markdown = await design(ask);
          const cards = markdown.split('\n').filter(line => line.startsWith('- [cloud-expansion/'));
          if (!markdown.includes('## Cloud reference cards (unbuilt)') || cards.length !== 5 || cards.some(line => !line.endsWith('(unbuilt)'))) return simWorldFailure(`Named cloud failed: ${ask}`);
        }
      }
      for (const ask of ['Build an app on AWS so others can access it from outside', 'AWS에 앱을 올려 외부에서 접속하게 해줘']) {
        const markdown = await design(ask);
        const offers = markdown.match(/Outside access would require a reachable network address and appropriate security settings, which can be arranged if you choose\./g) ?? [];
        if (markdown.includes('## Cloud reference cards (unbuilt)') || offers.length !== 1) return simWorldFailure(`Named cloud with outside access failed: ${ask}`);
      }
      for (const negation of negations) {
        for (const ask of [`Build an app ${negation}`, `앱 만들어줘, ${negation}`, `Build an app ${negation}, including AWS`, `AWS 앱 만들어줘, ${negation}`]) {
          if ((await design(ask)).includes('[cloud-expansion/')) return simWorldFailure(`Negated cloud received cards: ${ask}`);
        }
      }
      for (const ask of ['server', '서버']) {
        const markdown = await design(ask);
        if (markdown.includes('[cloud-expansion/') || markdown.includes('Outside access would require')) return simWorldFailure(`Server alone offered cloud or outside access: ${ask}`);
      }
      for (const ask of outsideRequests) {
        const markdown = await design(ask);
        const offers = markdown.match(/Outside access would require a reachable network address and appropriate security settings, which can be arranged if you choose\./g) ?? [];
        if (markdown.includes('[cloud-expansion/') || offers.length !== 1) return simWorldFailure(`Outside access offer failed: ${ask}`);
      }
      ctx.recorder.event('cloud-request-contract', { names: names.length, negations: negations.length, policyOnlyName: true });
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
      else process.env.ELANOUS_RUNTIME_ROOT = previous;
    }
  },
}];
