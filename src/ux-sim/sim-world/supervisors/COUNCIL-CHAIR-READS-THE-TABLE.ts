// COUNCIL-CHAIR-READS-THE-TABLE: what the model that chooses the cause is handed. The prompt spoke of gather.table and gather.verdicts, but a
// decision node passes on words and numbers only, so the model chose between two signals it had never been shown (12-23, meetings 1-10).
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { executeDecisionNodeStep, type GraphDecisionNodeSpec } from '../../../graph-runner/decision-node.js';
import { loadCouncil, runCouncilNode } from '../../../kit/pipeline-council/node.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COUNCIL-CHAIR-READS-THE-TABLE', title: 'The chair is handed the numbers it judges',
  async run({ universeRoot: root }) {
    const now = Date.parse('2026-12-22T22:00:00Z');
    mkdirSync(join(root, 'gate-desk'), { recursive: true });
    writeFileSync(join(root, 'gate-desk/last-scale.json'), JSON.stringify({ at: new Date(now).toISOString(),
      lanes: [{ lane: 'pregate', queued: 143, running: 2, room: 5, needSlots: -1, action: 'steady' }] }));
    // Every source answers with something no signal can read, so each signal is «unknown», which must not read as 0.
    const { policy } = loadCouncil();
    const gather = await runCouncilNode({ nodeInput: { operation: 'gather' }, input: { vars: { stateRoot: root } }, outputs: {} },
      { now: () => now, landTarget: () => 50, doctorBase: () => ({ idleWithWork: null, landsPerHour: 50, pregateWaiting: 0, pregateRoom: null }),
        readSources: async () => ({}), capacity: () => [], post: () => {} } as never) as Record<string, unknown>;
    const graph = readGraphFile(join(REPO, 'graphs/triggers/pipeline-council.yaml')) as { nodes: { node_id: string; decision?: GraphDecisionNodeSpec }[] };
    const raw = graph.nodes.find(n => n.decision?.mode === 'llm')!.decision as GraphDecisionNodeSpec;
    let prompt = '';
    await executeDecisionNodeStep({ spec: { mode: 'llm', choices: raw.choices, prompt: raw.prompt }, graphInput: {}, visits: {}, previousNodeId: 'route',
      outputs: { gather: JSON.parse(JSON.stringify(gather)), route: { outcome: 'cause' } },
      callLLM: async p => { prompt = p; return '{"choice":"front","rationale":"x","confidence":0.9}'; } });
    const seen = { stages: ['supply', 'pregate', 'land'].every(id => prompt.includes(`${id}: `)), queue: prompt.includes('143 waiting'), unknown: prompt.includes('unknown'),
      signals: policy.signals.filter(s => prompt.includes(`${s.id} [`)).length === policy.signals.length, named: /gather_board/.test(raw.prompt ?? '') };
    const ok = Object.values(seen).every(Boolean);
    return { ok, diff: ok ? '' : JSON.stringify({ seen, board: String(gather.board).slice(0, 900) }), reason: 'the chair judged numbers it was not shown' };
  },
}];
