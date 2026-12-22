// Five synthetic task outcomes at the production BrowserContract.task entry.
// Only recipe/agent devices and the browser transport are fake; fetch uses a local HTTP fixture.
import { BrowserContract, parseContractPolicy } from '../../../browser-contract/contract.js';
import type { BrowserAttempt, BrowserTaskEffects } from '../../../browser-shared/browser-escalation.js';
import type { SimWorldScenario } from '../types.js';

export const cases = [
  { id: 'BROWSER-LADDER-FETCH', stage: 'fetch', calls: [], stages: ['fetch'] },
  { id: 'BROWSER-LADDER-RECIPE', stage: 'recipe', calls: ['recipe'], stages: ['recipe'] },
  { id: 'BROWSER-LADDER-SELFHEAL', stage: 'selfHeal', calls: ['recipe', 'selfHeal'], stages: ['recipe', 'selfHeal'] },
  { id: 'BROWSER-LADDER-AGENT', stage: 'agent', calls: ['agent'], stages: ['agent'] },
  { id: 'GOAL-BROWSER-ESCALATION-LADDER-PROOF', stage: 'handoff', calls: ['recipe', 'selfHeal', 'agent', 'handoff'], stages: ['fetch', 'recipe', 'selfHeal', 'agent', 'handoff'] },
] as const;
const reasons = {
  fetch: 'Read-only task: try fetching without a browser.',
  recipe: 'A validated recipe is available: replay without a model.',
  selfHeal: 'Recipe mismatch: spend the single repair attempt on the remaining steps.',
  agent: 'No recipe is available: let the agent explore.',
  handoff: 'Agent exploration could not complete the task. Human action is required.',
};

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(scene => ({
  id: scene.id, title: `Browser escalation selects ${scene.stage} and records why`,
  async run(ctx) {
    const calls: string[] = [];
    const marker = { nextStep: 'remaining-step' };
    let continuationKept = true;
    let reads = 0;
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => {
      reads++;
      return new Response('Fixture document', { status: scene.stage === 'handoff' ? 503 : 200, headers: { 'content-type': 'text/plain' } });
    } });
    const contract = new BrowserContract(parseContractPolicy(), {
      present: () => true, visitDriver: async () => null, configDir: () => ctx.universeRoot,
      shotPath: () => '', now: () => Date.now(),
      runTool: async (tool, args) => {
        if (!tool.endsWith('_handoff')) throw new Error('Unexpected browser action');
        calls.push('handoff');
        continuationKept &&= String(args.prompt).includes(reasons.selfHeal);
        return { ok: true, handoff: { mode: 'handed-off' } };
      },
    });
    const result = (stage: string): BrowserAttempt => ({
      status: stage === scene.stage ? 'done' : 'retryable', continuation: marker, value: stage,
    });
    const effects: BrowserTaskEffects = {
      recipe: scene.stage === 'agent' ? null : {
        replay: async () => { calls.push('recipe'); return result('recipe'); },
        selfHeal: async (_task, failed) => {
          continuationKept &&= failed.continuation === marker;
          calls.push('selfHeal'); return result('selfHeal');
        },
      },
      explore: async (_task, failed) => {
        continuationKept &&= scene.stage === 'agent' ? failed === undefined : failed?.continuation === marker;
        calls.push('agent'); return result('agent');
      },
    };
    try {
      const outcome = await contract.task({ url: server.url.href, goal: 'Read the fixture', readOnly: scene.stage === 'fetch' || scene.stage === 'handoff' }, effects);
      const observed = { calls, stages: outcome.rows.map(r => r.stage), reason: outcome.rows.at(-1)?.reason,
        status: outcome.status, continuationKept, reads, handoff: outcome.rows.at(-1)?.outcome };
      ctx.recorder.event('browser.escalation', observed);
      const expected = { calls: [...scene.calls], stages: [...scene.stages], reason: reasons[scene.stage],
        status: scene.stage === 'handoff' ? 'needs-human' : 'done', continuationKept: true,
        reads: scene.stage === 'fetch' || scene.stage === 'handoff' ? 1 : 0, handoff: scene.stage === 'handoff' ? 'handed-off' : 'done' };
      return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } :
        { ok: false, reason: 'Escalation order or reason differs', diff: JSON.stringify({ expected, observed }) };
    } finally { await server.stop(true); }
  },
}));
