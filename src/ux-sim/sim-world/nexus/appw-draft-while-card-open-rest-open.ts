// Partial evidence: conditional interview answers reach the Design card. Screen draft lifecycle remains open.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { writeDesignCards, type CardsSnapshot } from '../../../app-build-docs/cards-file.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const graph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPW-DRAFT-WHILE-CARD-OPEN-REST-OPEN', title: 'Conditional answer reaches the Design card',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'conditional-answer');
      mkdirSync(root, { recursive: true });
      const registry = createSourcePlanningRegistry({
        callLLM: async prompt => {
          if (!prompt.includes('Stage: assumptions.')) throw new Error('fixture stops after assumptions');
          return { text: JSON.stringify({ assumptions: [{ statement: 'assumed: Simple interface', source: 'assumed' }] }), provider: 'fixture', model: 'fixture' };
        },
        interview: { askUser: async () => ({ kind: 'answered', selectedOptions: { audience: 'everyone', concurrency: 'surge' } }) },
      });
      const state = await runGraph(graph, { input: { ask: 'Build a booking app' }, verifiedOwnerId: 'synthetic-owner', quiet: true, deps: { root, capabilityProviders: registry } });
      const entry: unknown = (parse(readFileSync(graph, 'utf8')) as { entry?: unknown }).entry;
      if (typeof entry !== 'string' || !entry) throw new Error('Graph entry is missing');
      const raw = state.nodes.find(node => node.nodeId === entry)?.output;
      const output = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { result?: { interviewCard?: CardsSnapshot['card']; interviewSelections?: CardsSnapshot['selections']; assumptions?: CardsSnapshot['assumptions'] } } | undefined;
      const result = output?.result;
      if (result?.interviewSelections?.concurrency !== 'surge') throw new Error('conditional selection was not retained');
      if (!writeDesignCards(root, { card: result.interviewCard, selections: result.interviewSelections, assumptions: result.assumptions })) throw new Error('Design card could not be written');
      const saved = JSON.parse(readFileSync(join(root, '.elanous/design/cards.json'), 'utf8')) as { questions: { asked: Array<{ question: string; answer: string }> } };
      if (!saved.questions.asked.some(row => row.question === 'How many people will use it at once?' && row.answer === 'A sudden surge')) throw new Error('conditional answer was not displayed on the Design card');
      ctx.recorder.event('app-conditional-answer', { answer: 'surge', displayed: true, scope: 'partial' });
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.message : String(e)); }
  },
}];
