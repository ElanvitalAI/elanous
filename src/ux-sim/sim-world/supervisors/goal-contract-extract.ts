import { contractDocumentBlock, contractFromCard, contractFromDocument, contractFromGoal, type GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const proof = { kind: 'sim', ref: 'supervisors/PRINCIPLES-DOOR', status: 'exists' } as const;
const base: GoalContract = {
  contract: 'goal-contract@1',
  core: [{ id: 'C1', claim: 'The same contract survives extraction', security4: 'none', proof }],
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'Repeated request', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Submit a synthetic request', proof }],
};
const red = (diff: string) => ({ ok: false as const, reason: 'goal-contract', diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CONTRACT-EXTRACT',
  title: 'One contract across card, document, prompt and fleet with legacy promotion',
  async run(ctx) {
    const goal = contractDocumentBlock(base);
    for (const result of [contractFromCard({ contract: base }), contractFromDocument(goal), contractFromGoal({ goal }), contractFromGoal({ goal, contract: base })]) {
      if ('error' in result || JSON.stringify(result.value) !== JSON.stringify(base)) return red(JSON.stringify(result));
    }
    const doneCriterion = 'Legacy completion';
    if (!('error' in contractFromCard({ doneCriterion }))) return red('Legacy card passed with no proof');
    const old = contractFromCard({ doneCriterion, doneProof: { universe: 'test', command: 'bun test' } });
    if (!('value' in old) || !old.legacy || old.value.core.length !== 1 || old.value.core[0]?.claim !== doneCriterion) return red(JSON.stringify(old));
    ctx.recorder.event('goal-contract-extract', { shapes: 4, promoted: 1 });
    return { ok: true };
  },
}];
