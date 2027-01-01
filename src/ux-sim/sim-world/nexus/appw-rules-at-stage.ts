import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const graph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
const diagrams: Record<string, string> = {
  context: '```mermaid\ngraph TD\n Browser-->API\n API-->SQLite\n```',
  dataModel: '```mermaid\nerDiagram\n TICKET {\n string id PK\n }\n```',
  sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: POST reserve\n API-->>Browser: Reserved\n```',
};
const architecture = {
  testStrategyTitle: 'Test strategy',
  testStrategy: [{ id: 'roundtrip', kind: 'api', target: 'Validate reserve round trip', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }],
  markdown: ARCHITECTURE_SECTIONS.map(key => `## ${key}\nConcrete synthetic ${key}${diagrams[key] ? '\n' + diagrams[key] : ''}${key === 'api' ? '\n[API implementation](backend/source.ts)' : ''}`).join('\n'),
  sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `Concrete synthetic ${key}`])),
};
const plan = { plan: ['architecture', 'database', 'backend', 'frontend', 'test'].map((role, index) => ({ path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : `${role}/source.ts`, purpose: role, role, dependsOn: index ? ['ARCHITECTURE.md'] : [] })) };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-RULES-AT-STAGE', title: 'Architecture rules reach app planning',
  async run(ctx) {
    async function run(ask: string, name: string, missing = false) {
      const prompts: string[] = [];
      const registry = createSourcePlanningRegistry({ ...(missing ? { architecturePackRoot: join(ctx.universeRoot, 'missing-pack') } : {}),
        callLLM: async prompt => {
          prompts.push(prompt);
          const payload = prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Use a local database', source: 'assumed' }] } : prompt.includes('Stage: architecture.') ? architecture : plan;
          return { text: JSON.stringify(payload), provider: 'fixture', model: 'fixture' };
        } });
      const state = await runGraph(graph, { input: { ask }, verifiedOwnerId: 'synthetic-owner', quiet: true,
        deps: { root: join(ctx.universeRoot, name), capabilityProviders: registry } });
      const outputs = Object.fromEntries(state.nodes.map(node => [node.nodeId, node.output]));
      const raw = outputs.architecture;
      const output = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { result?: { architecture?: { markdown?: string } }; evidence?: { missingArchitectureCards?: string[] } } | undefined;
      return { status: state.status, prompt: prompts.find(p => p.includes('Stage: architecture.')) ?? '', markdown: output?.result?.architecture?.markdown ?? '', missing: output?.evidence?.missingArchitectureCards ?? [] };
    }
    const plain = await run('예약 앱 하나 만들어 줘', 'plain');
    const rush = await run('선착순 콘서트 예매 앱 누구나 · 순간 폭주', 'rush');
    const gone = await run('예약 앱 하나 만들어 줘', 'missing', true);
    const checks: Array<[string, boolean, unknown]> = [
      ['C1 expected completed planning', plain.status === 'done', plain.status],
      ...['system-design-baseline-01', 'system-design-scale-levels-01', 'system-design-data-model-01'].map(id => [`C1 expected ${id} in prompt and architecture document`, plain.prompt.includes(`[${id}]`) && plain.markdown.includes(id), { prompt: plain.prompt.includes(`[${id}]`), document: plain.markdown.includes(id) }] as [string, boolean, unknown]),
      ['C2 expected no queue or cache card for small app', !plain.prompt.includes('[component-queue]') && !plain.prompt.includes('[component-cache]'), plain.prompt],
      ['C2 expected queue and cache cards for opening rush', rush.status === 'done' && rush.prompt.includes('[component-queue]') && rush.prompt.includes('[component-cache]'), { status: rush.status, prompt: rush.prompt }],
      ['E1 expected missing card named and planning completed', gone.status === 'done' && gone.missing.includes('system-design-baseline-01'), gone],
    ];
    for (const [expected, ok, observed] of checks) if (!ok) return simWorldFailure(`${expected}; observed ${JSON.stringify(observed)}`);
    ctx.recorder.event('app-planning.rules', { plain: plain.status, rush: rush.status, missing: gone.missing });
    return { ok: true };
  },
}];
