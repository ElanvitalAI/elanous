import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const graph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
const diagrams: Record<string, string> = {
  context: '```mermaid\ngraph TD\n Browser-->API\n API-->SQLite\n```',
  dataModel: '```mermaid\nerDiagram\n RECORD {\n string id PK\n }\n```',
  sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: POST record\n API-->>Browser: Created record\n```',
};
const architecture = { testStrategyTitle: 'Test strategy', testStrategy: [{ id: 'roundtrip', kind: 'api', target: 'Validate a record round trip', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }],
  markdown: ARCHITECTURE_SECTIONS.map(key => '## ' + key + '\nConcrete synthetic ' + key + (diagrams[key] ? '\n' + diagrams[key] : '') + (key === 'api' ? '\n[API implementation](backend/source.ts)' : '')).join('\n'),
  sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, 'Concrete synthetic ' + key])) };
const plan = { plan: ['architecture', 'database', 'backend', 'frontend', 'test'].map((role, i) => ({ path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : role + '/source.ts', purpose: role, role, dependsOn: i ? ['ARCHITECTURE.md'] : [] })) };
const refs = [
  '[cloud-expansion/when-cloud](https://docs.cloud.google.com/architecture/framework/cost-optimization)',
  '[cloud-expansion/files](https://docs.cloud.google.com/storage/docs/introduction)',
  '[cloud-expansion/database](https://docs.cloud.google.com/sql/docs/postgres/introduction)',
  '[cloud-expansion/sign-in](https://docs.cloud.google.com/identity-platform/docs/product-comparison)',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLOUD-CARDS-FIVE-AT-MOST', title: 'A design gets only its cloud cards',
  async run(ctx) {
    async function design(parts: string[], expand: boolean, name: string) {
      const prompts: string[] = [];
      const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
        prompts.push(prompt);
        const response = prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Use local storage.', source: 'assumed' }], cloudExpansion: expand, cloudParts: parts }
          : prompt.includes('Stage: architecture.') ? architecture : plan;
        return { text: JSON.stringify(response), provider: 'fake', model: 'fake' };
      } });
      const state = await runGraph(graph, { input: { ask: expand ? 'Design an app with files, a database and sign-in, with cloud expansion' : 'Design an app with files, a database and sign-in on my own computer', seedRequested: false }, verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: join(ctx.universeRoot, name), capabilityProviders: registry } });
      const outputs = Object.fromEntries(state.nodes.map(node => [node.nodeId, node.output]));
      const raw = outputs['file-plan'];
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw as any;
      return { status: state.status, prompt: prompts.find(p => p.includes('Stage: architecture.')) ?? '', markdown: parsed?.result?.architecture?.markdown ?? '' };
    }
    const three = await design(['files', 'database-file', 'sign-in'], true, 'three');
    ctx.recorder.event('three-parts', { status: three.status, references: refs.filter(ref => three.markdown.includes(ref)).length });
    const bodyFragments = ['필요: 사람이 올린 파일을 보관', '필요: 예약·주문·회원처럼', '필요: 누가 쓰는지 알고', '필요: 설계를 내 컴퓨터에서'];
    if (three.status !== 'done' || refs.some(ref => !three.markdown.includes(ref)) || bodyFragments.some(body => !three.prompt.includes(body)) || !three.prompt.includes('[cloud-expansion/files]') || !three.prompt.includes('[cloud-expansion/database]') || !three.prompt.includes('[cloud-expansion/sign-in]') || !three.prompt.includes('[cloud-expansion/when-cloud]')) return simWorldFailure('Three parts did not reach the design and linked plan');
    const nine = await design(['files', 'database-file', 'sign-in', 'queue', 'service', 'logs', 'backup', 'secrets', 'cache'], true, 'nine');
    const ids = [...nine.prompt.matchAll(/^\[cloud-expansion\/[^\]]+\]/gm)].map(m => m[0]);
    if (nine.status !== 'done' || ids.join(',') !== '[cloud-expansion/when-cloud],[cloud-expansion/files],[cloud-expansion/database],[cloud-expansion/sign-in],[cloud-expansion/queue]') return simWorldFailure('Nine parts did not stop at five');
    const local = await design(['files', 'database-file', 'sign-in'], false, 'local');
    if (local.status !== 'done' || local.prompt.includes('[cloud-expansion/') || local.markdown.includes('[cloud-expansion/')) return simWorldFailure('Local-only design received vendor cards');
    return { ok: true };
  },
}];
