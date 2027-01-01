import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const graph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
const diagrams: Record<string, string> = {
  context: '```mermaid\ngraph TD\n Browser-->API\n API-->SQLite\n```',
  dataModel: '```mermaid\nerDiagram\n RECORD {\n string id PK\n }\n```',
  sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: POST record\n API-->>Browser: Created\n```',
};
const architecture = { testStrategyTitle: 'Test strategy', testStrategy: [{ id: 'roundtrip', kind: 'api', target: 'Validate a record round trip', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }],
  markdown: ARCHITECTURE_SECTIONS.map(key => `## ${key}\nConcrete synthetic ${key}${diagrams[key] ? '\n' + diagrams[key] : ''}${key === 'api' ? '\n[API implementation](backend/source.ts)' : ''}`).join('\n'),
  sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `Concrete synthetic ${key}`])) };
const plan = { plan: ['architecture', 'database', 'backend', 'frontend', 'test'].map((role, index) => ({ path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : `${role}/source.ts`, purpose: role, role, dependsOn: index ? ['ARCHITECTURE.md'] : [] })) };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-86E1505C9EDAB4C6CFA0-18950-PROOF',
  title: 'Planning receives the actual interview choices',
  async run(ctx) {
    try {
      const prompts: string[] = [];
      const registry = createSourcePlanningRegistry({
        callLLM: async prompt => {
          prompts.push(prompt);
          return { text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: Save records', source: 'assumed' }] } : prompt.includes('Stage: architecture.') ? architecture : plan), provider: 'fixture', model: 'fixture' };
        },
        interview: { askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'self', storage: 'records', money: 'no', availability: 'while-on' } }) },
      });
      const state = await runGraph(graph, { input: { ask: '예약 앱 만들어 줘' }, verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: join(ctx.universeRoot, 'planning'), capabilityProviders: registry } });
      const expected = '"interviewSelections":{"audience":"self","storage":"records","money":"no","availability":"while-on"}';
      if (state.status !== 'done') throw new Error(`planning failed: ${state.status}`);
      for (const stage of ['architecture', 'file-plan']) {
        const prompt = prompts.find(value => value.includes(`Stage: ${stage}.`));
        if (!prompt?.includes(expected)) throw new Error(`${stage} did not receive exact interview selections`);
      }
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
  },
}];
