import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeDesignCards } from '../../../app-build-docs/cards-file.js';
import type { BoundedInterviewCard, ResolvedPlanningAssumption } from '../../../graph-runner/app-build/bounded-interview.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { createSourcePlanningRegistry } from '../../../graph-runner/capability-providers/source-planning.js';
import { parsePlanningStage } from '../../../graph-runner/app-build/contracts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-A77C70AE95',
  title: 'Interview assumptions satisfy the planning contract',
  async run(ctx) {
    const registry = createSourcePlanningRegistry({
      callLLM: async () => ({ text: JSON.stringify({ assumptions: [{ statement: 'assumed: Use local storage', source: 'assumed' }] }), provider: 'fake', model: 'fake' }),
      interview: {
        questions: [{ id: 'scope', prompt: 'Which audience should use the app?', options: [{ id: 'team', label: 'A small team' }, { id: 'public', label: 'Everyone' }], recommendedOptionId: 'team' }],
        askUser: async () => ({ kind: 'answered', selectedOptions: { scope: 'public' } }),
      },
    });
    const graph = fileURLToPath(new URL('../../../../plugins/elanous-app-build/graph/app-build-plan.yaml', import.meta.url));
    const state = await runGraph(graph, { input: { ask: 'Build a simple app' }, verifiedOwnerId: 'sim-owner', quiet: true, deps: { root: ctx.universeRoot, capabilityProviders: registry } });
    const raw = state.nodes[0]?.output;
    const output = typeof raw === 'string' ? JSON.parse(raw) : raw as { result?: Record<string, unknown> } | undefined;
    const result = output?.result;
    if (!result || result.interviewOutcome !== 'answered') return simWorldFailure('interview-not-run', JSON.stringify(output));
    const assumptions = result.assumptions as Array<{ statement: string; source: string }>;
    if (!assumptions.some(a => a.source === 'user' && a.statement.includes('Everyone'))) return simWorldFailure('selection-lost', JSON.stringify(assumptions));
    if (!assumptions.some(a => a.source === 'assumed' && a.statement === 'assumed: Use local storage')) return simWorldFailure('original-assumption-lost', JSON.stringify(assumptions));
    try { parsePlanningStage('assumptions', { assumptions }); }
    catch (error) { return simWorldFailure('downstream-assumptions-rejected', `${String(error)}: ${JSON.stringify(assumptions)}`); }
    const invalidRegistry = createSourcePlanningRegistry({
      callLLM: async () => ({ text: JSON.stringify({ assumptions: [{ statement: 'assumed: Use local storage', source: 'assumed' }] }), provider: 'fake', model: 'fake' }),
      interview: { askUser: async () => ({ kind: 'answered', editedAssumptions: { a1: 'Which database?' } }) },
    });
    const invalidState = await runGraph(graph, { input: { ask: 'Build a simple app' }, verifiedOwnerId: 'sim-owner', quiet: true, deps: { root: ctx.universeRoot, capabilityProviders: invalidRegistry } });
    const invalidRaw = invalidState.nodes[0]?.output;
    const invalidOutput = typeof invalidRaw === 'string' ? JSON.parse(invalidRaw) : invalidRaw as { ok?: boolean; error?: string } | undefined;
    if (invalidState.status !== 'failed' || invalidOutput?.error !== 'contract-exhausted' || invalidState.path.join(',') !== 'assumptions,failed') return simWorldFailure('invalid-edit-not-refused', JSON.stringify(invalidOutput));
    const skipRegistry = createSourcePlanningRegistry({
      callLLM: async () => ({ text: JSON.stringify({ assumptions: [{ statement: 'assumed: Use local storage', source: 'assumed' }] }), provider: 'fake', model: 'fake' }),
      interview: { questions: [{ id: 'scope', prompt: 'Which audience?', options: [{ id: 'team', label: 'A small team', rationale: 'Simple to operate' }, { id: 'public', label: 'Everyone' }], recommendedOptionId: 'team' }] },
    });
    const skipped = await runGraph(graph, { input: { ask: 'Build a simple app' }, verifiedOwnerId: 'sim-owner', quiet: true, deps: { root: ctx.universeRoot, capabilityProviders: skipRegistry } });
    const skippedRaw = skipped.nodes[0]?.output;
    const skippedOutput = typeof skippedRaw === 'string' ? JSON.parse(skippedRaw) : skippedRaw as { result?: Record<string, unknown> } | undefined;
    const skippedResult = skippedOutput?.result;
    if (!skippedResult || skippedResult.interviewOutcome !== 'skip') return simWorldFailure('skip-not-preserved', JSON.stringify(skippedOutput));
    try { parsePlanningStage('assumptions', { assumptions: skippedResult.assumptions }); }
    catch (error) { return simWorldFailure('skip-contract-rejected', String(error)); }
    if (!writeDesignCards(ctx.universeRoot, { card: skippedResult.interviewCard as BoundedInterviewCard, selections: skippedResult.interviewSelections as Record<string, string>, assumptions: skippedResult.assumptions as ResolvedPlanningAssumption[] })) return simWorldFailure('cards-write-failed', 'Design cards could not be written');
    const cards = JSON.parse(readFileSync(join(ctx.universeRoot, '.elanous', 'design', 'cards.json'), 'utf8'));
    if (!cards.questions.assumed.some((item: { statement: string; reason: string }) => item.statement === 'assumed: Interview choice: Which audience? -> A small team' && item.reason === 'Simple to operate')) return simWorldFailure('choice-rationale-lost', JSON.stringify(cards));
    ctx.recorder.event('interview-assumptions-valid', { outcome: result.interviewOutcome });
    return { ok: true };
  },
}];
