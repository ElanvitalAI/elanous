import assert from 'node:assert/strict';
import { parse } from 'yaml';
import { authorGraph } from '../../../graph-v2/author/author.js';
import { canvasGraph } from '../graph/canvas-chat-author.js';
import type { SimWorldScenario } from '../types.js';

const formationDoc = (id: string, purpose: string, nodesYaml: string, edgesYaml: string): string => `apiVersion: elanous.dev/graph/v2
graph:
  id: ${id}
  version: 1.0.0
  layer: flow
  purpose: '${purpose}'
entry: start
nodes:
${nodesYaml}
  - { id: done, type: gate }
  - { id: failed, type: gate }
edges:
${edgesYaml}
terminal: [done, failed]
`;

const SIX_PURPOSES = [
  {
    name: 'solo-summarize',
    request: 'Summarize a document',
    expectedFormation: 'solo',
    expectedElans: 1,
    yaml: formationDoc(
      'weave-solo-summarize',
      'solo because one Elan can summarize a document',
      `  - { id: start, type: agent, account: llm-main, costUsd: 0.01, why: 'summary failed' }`,
      `  - { from: start, on: outcome, map: { ok: done, fail: failed } }`,
    ),
  },
  {
    name: 'solo-translate',
    request: 'Translate a customer note into English',
    expectedFormation: 'solo',
    expectedElans: 1,
    yaml: formationDoc(
      'weave-solo-translate',
      'solo since a single Elan handles translation directly',
      `  - { id: start, type: agent, account: llm-main, costUsd: 0.01, why: 'translation failed' }`,
      `  - { from: start, on: outcome, map: { ok: done, fail: failed } }`,
    ),
  },
  {
    name: 'relay-handoff',
    request: 'Draft, review, and polish a release note in sequential handoffs',
    expectedFormation: 'relay',
    expectedElans: 2,
    yaml: formationDoc(
      'weave-relay-handoff',
      'relay for sequential handoffs from drafter to polisher',
      `  - { id: start, type: agent, account: llm-main, costUsd: 0.01, why: 'draft failed' }\n  - { id: polish, type: agent, account: codex-credits, costUsd: 0.01, why: 'polish failed' }`,
      `  - { from: start, on: outcome, map: { ok: polish, fail: failed } }\n  - { from: polish, on: outcome, map: { ok: done, fail: failed } }`,
    ),
  },
  {
    name: 'coalition-collab',
    request: 'Researcher and writer collaborate as complementary specialists on a brief',
    expectedFormation: 'coalition',
    expectedElans: 2,
    yaml: formationDoc(
      'weave-coalition-brief',
      'coalition for complementary collaborators researching and writing',
      `  - { id: start, type: agent, account: llm-main, costUsd: 0.02, why: 'research failed' }\n  - { id: writer, type: agent, account: codex-credits, costUsd: 0.02, why: 'writing failed' }`,
      `  - { from: start, on: outcome, map: { ok: writer, fail: failed } }\n  - { from: writer, on: outcome, map: { ok: done, fail: failed } }`,
    ),
  },
  {
    name: 'voting-review',
    request: 'Three independent reviewers vote on a release decision',
    expectedFormation: 'voting',
    expectedElans: 3,
    yaml: formationDoc(
      'weave-voting-release',
      'voting for independent decisions across three reviewers',
      `  - { id: start, type: agent, account: llm-main, costUsd: 0.01, why: 'review 1 failed' }\n  - { id: reviewer-b, type: agent, account: codex-credits, costUsd: 0.01, why: 'review 2 failed' }\n  - { id: reviewer-c, type: agent, account: llm-main, costUsd: 0.01, why: 'review 3 failed' }\n  - { id: tally, type: judge, why: 'quorum not reached' }`,
      `  - { from: start, on: outcome, map: { ok: reviewer-b, fail: failed } }\n  - { from: reviewer-b, on: outcome, map: { ok: reviewer-c, fail: failed } }\n  - { from: reviewer-c, on: outcome, map: { ok: tally, fail: failed } }\n  - { from: tally, on: outcome, map: { ok: done, fail: failed } }`,
    ),
  },
  {
    name: 'captain-led-fleet',
    request: 'Captain-led fleet with coordinated delegation across workers',
    expectedFormation: 'captain-led',
    expectedElans: 3,
    yaml: formationDoc(
      'weave-captain-fleet',
      'captain-led fleet for coordinated delegation across workers',
      `  - { id: start, type: agent, title: captain, account: llm-main, costUsd: 0.02, why: 'captain failed' }\n  - { id: worker-a, type: agent, account: codex-credits, costUsd: 0.01, why: 'worker-a failed' }\n  - { id: worker-b, type: agent, account: codex-credits, costUsd: 0.01, why: 'worker-b failed' }`,
      `  - { from: start, on: outcome, map: { ok: worker-a, fail: failed } }\n  - { from: worker-a, on: outcome, map: { ok: worker-b, fail: failed } }\n  - { from: worker-b, on: outcome, map: { ok: done, fail: failed } }`,
    ),
  },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-FORMATION-FROM-PURPOSE',
  title: 'The author asks its brain for a light formation',
  async run(ctx) {
    const prompts: string[] = [];
    const deps = { callLLM: async (prompt: string) => { prompts.push(prompt); return `\`\`\`yaml\n${canvasGraph}\n\`\`\``; } };
    await authorGraph({ request: 'Summarize a document' }, deps);
    ctx.recorder.event('author.prompt', { hasFormationGuidance: prompts[0]?.includes('Choose the lightest formation') });
    if (!prompts[0]?.includes('Choose the lightest formation') || !prompts[0]?.includes('Never use a fleet when one Elan can do the work.'))
      return { ok: false, reason: 'formation guidance missing', diff: 'formation guidance missing' };
    prompts.length = 0;
    await authorGraph({ request: 'Keep my edited formation', currentYaml: canvasGraph }, deps);
    if (prompts[0]?.includes('Choose the lightest formation'))
      return { ok: false, reason: 'formation guidance overrides edits', diff: 'formation guidance overrides edits' };

    for (const item of SIX_PURPOSES) {
      const res = await authorGraph(
        { request: item.request },
        { callLLM: async () => `\`\`\`yaml\n${item.yaml}\n\`\`\``, existingIds: () => new Set(), maxAttempts: 1 },
      );
      assert.equal(res.applicable, true, `${item.name} should be applicable: ${res.reasons.join('; ')}`);
      const doc = parse(res.draftYaml) as { graph?: { purpose?: string }; nodes?: Array<{ type?: string }> };
      const elanCount = (doc.nodes ?? []).filter(n => n.type === 'agent').length;
      assert.equal(elanCount, item.expectedElans, `${item.name} elan count`);
      assert.ok(
        String(doc.graph?.purpose ?? '').toLowerCase().includes(item.expectedFormation),
        `${item.name} purpose explains ${item.expectedFormation}`,
      );
      ctx.recorder.event('author.formation', { name: item.name, elanCount, purpose: doc.graph?.purpose });
    }
    return { ok: true };
  },
}];
