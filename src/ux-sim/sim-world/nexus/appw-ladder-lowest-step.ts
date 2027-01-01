import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { ARCHITECTURE_SECTIONS } from '../../../graph-runner/app-build/contracts.js';
import { checkArchitectureDocument } from '../../../graph-runner/app-build/architecture-check.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const graph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
const diagrams: Record<string, string> = { context: '```mermaid\ngraph TD\n Browser-->API\n API-->SQLite\n```', dataModel: '```mermaid\nerDiagram\n BOOKING {\n string id PK\n }\n```', sequences: '```mermaid\nsequenceDiagram\n participant Browser\n participant API\n Browser->>API: POST reserve\n API-->>Browser: Reserved\n```' };
const architecture = { testStrategyTitle: 'Test strategy', testStrategy: [{ id: 'roundtrip', kind: 'api', target: 'Validate reservation', testFile: 'test/source.test.ts', device: 'bun-test-sandbox', command: ['bun', 'test', './test/source.test.ts'] }], markdown: ARCHITECTURE_SECTIONS.map(key => `## ${key}\n${key === 'deployment' ? 'Local Bun process and SQLite file on this computer.' : `Concrete booking ${key}`}${diagrams[key] ? '\n' + diagrams[key] : ''}${key === 'api' ? '\n[API implementation](backend/source.ts)' : ''}`).join('\n'), sections: Object.fromEntries(ARCHITECTURE_SECTIONS.map(key => [key, key === 'deployment' ? 'Local Bun process and SQLite file on this computer.' : `Concrete booking ${key}`])) };
const plan = { plan: ['architecture', 'database', 'backend', 'frontend', 'test'].map((role, index) => ({ path: role === 'architecture' ? 'ARCHITECTURE.md' : role === 'test' ? 'test/source.test.ts' : `${role}/source.ts`, purpose: role, role, dependsOn: index ? ['ARCHITECTURE.md'] : [] })) };
const check = (expected: string, condition: unknown, observed: unknown) => { if (!condition) throw new Error(`expected ${expected}; observed ${JSON.stringify(observed)}`); };
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-LADDER-LOWEST-STEP', title: 'Choose the lowest runnable place',
  async run(ctx) {
    try {
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
      const opts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(), metaApi: { noAuth: true } };
      const booking = { audience: 'link', storage: 'records', money: 'no', availability: 'while-on' };
      const send = async (body: object) => {
        const response = await routeRequest(new Request('http://localhost/v1/app-build/decision', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), opts, {} as never, null, createDevProxyRuntimeRef());
        check('HTTP 200', response?.status === 200, response?.status);
        return await response!.json() as { ladder: { step: string; why: string; needs: string[] } };
      };
      const base = await send(booking);
      check('booking step a and one reason sentence', base.ladder.step === 'a' && /^[^.!?\n]+[.!?]$/u.test(base.ladder.why), base);
      check('no container needed for booking', !/container/i.test(JSON.stringify(base.ladder)), base.ladder);
      const requirement = '주문 알림은 서버가 다시 켜져도 빠지면 안 됨';
      const durable = await send({ ...booking, requirements: [requirement] });
      check('step b quoting durable notification requirement', durable.ladder.step === 'b' && durable.ladder.why.includes(`“${requirement}”`), durable);
      const lower = await send({ ...booking, requirements: ['A queue is optional.'] });
      check('step a when native also fits', lower.ladder.step === 'a', lower);
      let architecturePrompt = '';
      const registry = createSourcePlanningRegistry({ callLLM: async prompt => {
        if (prompt.includes('Stage: architecture.')) architecturePrompt = prompt;
        return { text: JSON.stringify(prompt.includes('Stage: assumptions.') ? { assumptions: [{ statement: 'assumed: A simple interface', source: 'assumed' }], cloudExpansion: false, cloudParts: [] } : prompt.includes('Stage: architecture.') ? architecture : plan), provider: 'fixture', model: 'fixture' };
      } });
      const run = await runGraph(graph, { input: { ask: '예약 앱 하나 만들어 줘', skipInterview: true }, verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root: join(ctx.universeRoot, 'ladder'), capabilityProviders: registry } });
      const entry = (parse(readFileSync(graph, 'utf8')) as { entry: string }).entry;
      const raw = run.nodes.find(node => node.nodeId === entry)?.output;
      const result = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { result?: { assumptions?: Array<{ statement: string }> } };
      check('completed planning graph', run.status === 'done', run.status);
      check('assumed list contains step a and its reason', result.result?.assumptions?.some(a => a.statement.includes(`Step a: ${base.ladder.why}`)), result);
      check('deployment prompt asks where it runs without cloud requirement', architecturePrompt.includes('Describe where the app runs') && !architecturePrompt.includes('GCP expansion proposal'), architecturePrompt);
      check('local document passes structural check', checkArchitectureDocument({ ...architecture, files: ['backend/source.ts'] }).ok, checkArchitectureDocument({ ...architecture, files: ['backend/source.ts'] }));
      check('booking documents have no cloud or missing mark', !/cloud|gcp|unbuilt|missing/i.test(JSON.stringify([result.result?.assumptions, architecture, plan])), [result, architecture, plan]);
      ctx.recorder.event('app-ladder.decided', { step: base.ladder.step, durableStep: durable.ladder.step });
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.message : String(e)); }
  },
}];
