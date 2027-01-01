import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { APP_BUILD_RICH_CONTRACTS, bindRichPlanningContext, registerAppBuildRichTraversal } from '../../../graph-runner/capability-providers/app-build-rich-traversal.js';
import { registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../../graph-runner/capabilities.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const graph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build.yaml', import.meta.url));
const parts: Record<string, string> = {
  context: 'Browser frontend calls backend service and SQLite database via relay.\n```mermaid\ngraph TD\n Browser-->Service\n Service-->SQLite\n```',
  dataModel: 'Schema constraint and index.\n```mermaid\nerDiagram\n ITEM {\n string id PK\n }\n```',
  api: 'POST /items request body returns response status 201. [API](backend/main.ts)',
  sequences: 'Conflict 409.\n```mermaid\nsequenceDiagram\n Browser->>Service: create\n Service-->>Browser: response\n```',
  deployment: 'Run local on this computer.', security: 'Authentication session, validation and audit.',
  tradeOffs: 'Capacity and scalability: alternative chosen with trade-off rationale.',
  operations: 'Logging, health check and backup recovery.',
};
const plan = ['architecture', 'database', 'backend', 'frontend', 'test'].map((role, i) => ({
  path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/main.test.ts' : `${role}/main.ts`,
  purpose: role, role, dependsOn: i ? ['ARCHITECTURE.md'] : [],
}));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-RUBRIC-HAS-A-CALLER', title: 'Architecture quality has a caller',
  async run(ctx) {
    async function exercise(alwaysBad: boolean) {
      const prompts: string[] = [];
      let calls = 0;
      let planned = '';
      let registry = createSourcePlanningRegistry({ callLLM: async prompt => {
        if (prompt.includes('Stage: assumptions.')) return { text: JSON.stringify({ assumptions: [{ statement: 'assumed: local app', source: 'assumed' }] }), provider: 'fixture', model: 'fixture' };
        if (prompt.includes('Stage: architecture.')) {
          calls++; prompts.push(prompt);
          const sections = { ...parts, context: parts.context + '\nSee system-design-storage-engine-01.' + (calls === 1 || alwaysBad ? '\nA queue handles requests.' : '') };
          return { text: JSON.stringify({ sections, markdown: Object.entries(sections).map(([key, value]) => `## ${key}\n${value}`).join('\n'),
            testStrategyTitle: 'Test strategy', testStrategy: [{ id: 'api', kind: 'api', target: 'Round trip', testFile: 'test/main.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/main.test.ts'] }] }), provider: 'fixture', model: 'fixture' };
        }
        planned = prompt;
        return { text: JSON.stringify({ plan }), provider: 'fixture', model: 'fixture' };
      } });
      const ids = ['source-build.reserve@1', 'source-build.grounding@1', 'source-build.files@1', 'source-build.verify@1', 'source-build.materialize@1', 'source-build.publish@1', 'app-build.publish-approval@1', 'bookforge.app-docs-pdf@1'] as const;
      for (const id of ids) registry = registerGraphCapabilityContract(registry, { id, input: { type: 'object' }, output: { type: 'object' } });
      registry = registerGraphCapabilityProviderDeclaration(registry, { id: 'outside-world', provides: [...ids], tier: 'free', invoke: async () => ({ ok: true, outcome: 'done', result: { passed: true } }) });
      registry = bindRichPlanningContext(registerAppBuildRichTraversal(registry, { research: async item => ({ kind: item.kind, status: 'unavailable', reason: 'fixture' }) }));
      const state = await runGraph(graph, { input: { ask: '예약 앱 하나 만들어 줘', skipInterview: true }, verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: join(ctx.universeRoot, alwaysBad ? 'bad' : 'fixed'), capabilityProviders: registry } });
      const definition = parse(readFileSync(graph, 'utf8')) as { nodes: Array<{ id: string; requires?: string }> };
      const reflectionId = definition.nodes.find(node => node.requires === APP_BUILD_RICH_CONTRACTS.reflection)?.id;
      const reflections = state.nodes.filter(node => reflectionId !== undefined && node.nodeId === reflectionId).map(node => typeof node.output === 'string' ? JSON.parse(node.output) : node.output);
      return { calls, prompts, planned, state, reflections };
    }
    const fixed = await exercise(false);
    const bad = await exercise(true);
    const expectedInterview = [
      'Interview choice: 누가 사용하나요? -> 링크 받은 사람',
      'Interview choice: 무엇을 저장하나요? -> 예약·목록 같은 기록',
      'Interview choice: 결제를 받나요? -> 아니요',
      'Interview choice: 컴퓨터가 꺼져 있어도 열려 있어야 하나요? -> 켜져 있을 때만',
    ];
    const checks: Array<[string, boolean, unknown]> = [
      ['E1 expected current interview assumptions in both graph planning paths',
        [fixed, bad].every(run => expectedInterview.every(value => run.prompts[0]?.includes(value) && run.planned.includes(value))),
        [fixed, bad].map(run => ({ architecture: run.prompts[0]?.match(/.{0,50}Interview.{0,150}/gu),
          filePlan: run.planned.match(/.{0,50}Interview.{0,150}/gu) }))],
      ['C1 expected two architecture visits', fixed.calls === 2, fixed.calls],
      ['C1 expected decided-form feedback on retry', fixed.prompts[1]?.includes('decided-form') === true, fixed.prompts[1]],
      ['C1 expected accepted second reflection', JSON.stringify(fixed.reflections).includes('accepted'), fixed.reflections],
      ['E1 expected two visits and continued build', bad.calls === 2 && bad.state.path.includes('files'), { calls: bad.calls, path: bad.state.path }],
      ['E1 expected review note and criterion in document passed to file planning', bad.planned.includes('검토 필요') && bad.planned.includes('decided-form'), bad.planned],
    ];
    for (const [expected, ok, observed] of checks) if (!ok) return simWorldFailure(`${expected}; observed ${JSON.stringify(observed)}`);
    ctx.recorder.event('app-build.rubric', { fixedVisits: fixed.calls, badVisits: bad.calls });
    return { ok: true };
  },
}];
