import { join } from 'node:path';
import { listTemplateCatalog } from '../../../nexus/api/workflow-templates.js';
import { parseWorkflowYaml } from '../../../workflow-runtime/parser.js';
import { runWorkflowViaGraphToCompletion } from '../../../graph-unify/wf-graph-native.js';
import type { WorkflowDeps } from '../../../workflow-runtime/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'decide-from-two-sides';
const question = 'Should we offer a discount to our largest customer?';
const sideA = 'Offer a 5% discount';
const sideB = 'Keep the current price';
const facts = 'The customer accounts for 30% of sales; the margin is 12%.';
const fail = (expected: unknown, observed: unknown) => {
  const message = `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`;
  return simWorldFailure(message, message);
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-TEMPLATE-FOR-A-DECISION',
  title: 'A decision from two sides can be picked and run again',
  async run(ctx) {
    // The catalog is the same source used by the new-workflow picker.
    const template = listTemplateCatalog().find(entry => entry.id === id);
    if (!template) return fail(`picker contains ${id}`, listTemplateCatalog().map(entry => entry.id));
    if (!template.title.includes('결정을 두 쪽에서 보기') || !/decis/i.test(template.title))
      return fail('Korean and English picker title', template.title);
    const parsed = parseWorkflowYaml(template.yaml);
    if (!parsed.ok || !parsed.workflow) return fail('runnable workflow YAML', parsed.issues);
    const workflow = parsed.workflow;

    const calls: string[] = [];
    const deps: WorkflowDeps = {
      async callLLM({ prompt }) {
        calls.push(prompt);
        // Only body answers are simulated; the workflow and its entry are real.
        if (calls.length === 1) return JSON.stringify({ answer: 'The discount protects revenue.', newFacts: ['30% of sales'] });
        if (calls.length === 2) return JSON.stringify({ answer: 'The margin is already narrow.', newFacts: ['12% margin'] });
        return JSON.stringify({ answer: 'Keep the price', newFacts: [], decision: { choice: 'Keep the current price', evidence: 'A 12% margin leaves little room', openDoubt: 'Change this if the customer will leave without a discount' } });
      },
      async runBash() { throw new Error('unexpected external command'); },
    };
    const run = (input: unknown, suffix: string) => runWorkflowViaGraphToCompletion({
      workflow, arguments: JSON.stringify(input), artifactsDir: join(ctx.universeRoot, suffix),
    }, deps);
    const missing = await run({ question, sideA, sideB: '', facts }, 'missing');
    const missingText = JSON.stringify(missing.outputs);
    if (calls.length !== 0 || !/side\s*b|쪽\s*b|두 번째|second side/i.test(missingText))
      return fail('ask for side B before any body starts', { calls: calls.length, outputs: missing.outputs });
    const dryMissing = await runWorkflowViaGraphToCompletion({ workflow, arguments: JSON.stringify({ question, sideA: '', sideB, facts }), artifactsDir: join(ctx.universeRoot, 'dry-missing'), dryRun: true }, deps);
    if (calls.length !== 0 || !/choice\s*a|side\s*a|선택지\s*a/i.test(JSON.stringify(dryMissing.outputs)))
      return fail('dry run asks for side A before any body starts', { calls: calls.length, outputs: dryMissing.outputs });
    calls.length = 0;
    const result = await run({ question, sideA, sideB, facts }, 'complete');
    const text = JSON.stringify(result.outputs);
    const prompts = calls.join('\n');
    if (!result.ok || calls.length !== 3 || !calls[1]?.includes('The discount protects revenue.') || !calls[2]?.includes('The margin is already narrow.') || ![question, sideA, sideB, facts].every(s => prompts.includes(s)) ||
        !/Keep the current price/i.test(text) || !/12%/.test(text) || !/customer will leave/i.test(text))
      return fail('both sides considered and one decision with a reason and what would change it', { ok: result.ok, calls: calls.length, prompts, outputs: result.outputs });
    return { ok: true };
  },
}];
