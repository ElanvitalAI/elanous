import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import type { BoundedInterviewCard } from '../../../graph-runner/app-build/bounded-interview.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const graph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
const diagrams: Record<string, string> = {
  context: '```mermaid\ngraph TD\n Browser-->API\n API-->SQLite\n```',
  dataModel: '```mermaid\nerDiagram\n RECORD {\n string id PK\n }\n```',
  sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: POST record\n API-->>Browser: Created record\n```',
};
const architecture = {
  testStrategyTitle: 'Test strategy',
  testStrategy: [{ id: 'roundtrip', kind: 'api', target: 'Validate a record round trip', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }],
  markdown: ARCHITECTURE_SECTIONS.map(key => `## ${key}\nConcrete synthetic ${key}${diagrams[key] ? `\n${diagrams[key]}` : ''}${key === 'api' ? '\n[API implementation](backend/source.ts)' : ''}`).join('\n'),
  sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, `Concrete synthetic ${key}`])),
};
const plan = { plan: ['architecture', 'database', 'backend', 'frontend', 'test'].map((role, i) => ({
  path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : `${role}/source.ts`,
  purpose: role, role, dependsOn: i ? ['ARCHITECTURE.md'] : [],
})) };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66426-PROOF',
  title: 'Named cloud planning retains the interview rule reasons',
  async run(ctx) {
    const cases = [
      { ask: 'Build an app using AWS', cards: true, offer: false },
      { ask: 'Build an app without cloud, including AWS', cards: false, offer: false },
      { ask: 'Build an app on AWS so others can access it from outside', cards: false, offer: true },
    ];
    for (const [index, item] of cases.entries()) {
      let shown: BoundedInterviewCard | undefined;
      const registry = createSourcePlanningRegistry({
        interview: { askUser: async card => { shown = card; return { kind: 'accept-recommended' }; } },
        callLLM: async prompt => ({
          text: JSON.stringify(prompt.includes('Stage: assumptions.')
            ? { assumptions: [{ statement: 'assumed: Offer reminders', source: 'assumed' }], cloudExpansion: false, cloudParts: ['files', 'database-file'] }
            : prompt.includes('Stage: architecture.') ? architecture : plan),
          provider: 'fake', model: 'fake',
        }),
      });
      const state = await runGraph(graph, { input: { ask: item.ask, seedRequested: false }, verifiedOwnerId: 'synthetic-owner', quiet: true,
        deps: { root: join(ctx.universeRoot, `case-${index}`), capabilityProviders: registry } });
      if (state.status !== 'done') return simWorldFailure(`Planning failed for ${item.ask}: ${state.status}`);
      const first = shown?.assumptions[0];
      if (first?.statement !== 'assumed: Form: service-file' || first.why !== 'A native service with one file stores the records.' || first.leaveWhen !== 'More than one computer must write, or the app must be open while the computer is off.') {
        return simWorldFailure(`Interview lost the rule reason or change condition for ${item.ask}: ${JSON.stringify(first)}`);
      }
      let markdown: string | undefined;
      for (const node of state.nodes) {
        const output = typeof node.output === 'string' ? JSON.parse(node.output) : node.output;
        const candidate = (output as { result?: { architecture?: { markdown?: unknown } } } | undefined)?.result?.architecture?.markdown;
        if (typeof candidate === 'string') markdown = candidate;
      }
      if (!markdown) return simWorldFailure(`Missing architecture for ${item.ask}`);
      const cards = markdown.split('\n').filter(line => line.startsWith('- [cloud-expansion/'));
      const offer = 'Outside access would require a reachable network address and appropriate security settings, which can be arranged if you choose.';
      if (item.cards ? cards.length !== 3 || !cards[0]?.startsWith('- [cloud-expansion/when-cloud]') || !cards[1]?.startsWith('- [cloud-expansion/files]') || !cards[2]?.startsWith('- [cloud-expansion/database]') || cards.some(line => !line.endsWith('(unbuilt)')) : cards.length !== 0) {
        return simWorldFailure(`Unexpected cloud cards for ${item.ask}: ${JSON.stringify(cards)}`);
      }
      if (markdown.split(offer).length - 1 !== (item.offer ? 1 : 0)) return simWorldFailure(`Unexpected outside access offer for ${item.ask}`);
    }
    return { ok: true };
  },
}];
