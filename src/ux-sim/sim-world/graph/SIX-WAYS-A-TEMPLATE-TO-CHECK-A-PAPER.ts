// The event and the bodies' answers are fixtures; catalog lookup, validation and
// workflow execution are the shipped entry. No provider credentials are used.
import assert from 'node:assert/strict';
import { parse } from 'yaml';
import { join } from 'node:path';
import { listTemplateCatalog } from '../../../nexus/api/workflow-templates.js';
import { validateWorkflow } from '../../../workflow-runtime/schema.js';
import { runWorkflowViaGraphToCompletion } from '../../../graph-unify/wf-graph-native.js';
import type { SimWorldScenario } from '../types.js';

const notice = 'Notice: The fee is 80 won. Starts May 1; ends May 31. Location: Hall. Contact: Mina.';
const plan = 'Plan §1: fee 50 won. §2: starts May 1. §3: ends May 31. §4: location Hall. §5: contact Mina.';
const items = ['fee', 'start', 'end', 'location', 'contact'];
const corrected = 'Notice: The fee is 50 won. Starts May 1; ends May 31. Location: Hall. Contact: Mina.';
const checked = ['✓ fee — Plan §1: “fee 50 won”', '✓ start — Plan §2: “starts May 1”', '✓ end — Plan §3: “ends May 31”', '✓ location — Plan §4: “location Hall”', '✓ contact — Plan §5: “contact Mina”'];
const answer = [corrected, ...checked, 'Amount correction: 80 won → 50 won (Plan §1: “fee 50 won”)', 'Open: none'].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-A-TEMPLATE-TO-CHECK-A-PAPER',
  title: 'A notice is checked against its plan before sending',
  async run(ctx) {
    const entry = listTemplateCatalog().find(x => x.id === 'check-before-sending');
    assert.ok(entry, 'expected check-before-sending in the shipped catalog; observed no entry');
    assert.equal(entry.title, '보내기 전에 하나씩 맞춰 보기', `expected the Korean picker title; observed ${JSON.stringify(entry.title)}`);
    const validated = validateWorkflow(parse(entry.yaml));
    assert.ok(validated.ok && validated.workflow, `expected a valid workflow; observed ${JSON.stringify(validated.issues)}`);
    let runNo = 0;
    async function run(extra: boolean) {
      const list = extra ? [...items, 'refund'] : items;
      const event = `${notice}\n${plan}\nChecklist: ${list.join(', ')}`;
      const prompts: string[] = [];
      const reply = extra ? answer.replace('Open: none', 'Open: refund — no place in the plan') : answer;
      const result = await runWorkflowViaGraphToCompletion({ workflow: validated.workflow!, arguments: event, artifactsDir: join(ctx.universeRoot, `paper-${runNo++}`) }, {
        callLLM: async ({ prompt }) => {
          prompts.push(prompt);
          return prompts.length === 1 ? JSON.stringify({ notice, plan, items: list }) : reply;
        },
        runBash: async () => { throw new Error('expected no external command; observed a bash request'); },
      });
      assert.equal(result.ok, true, `expected the notice run to succeed; observed ${JSON.stringify(result)}`);
      assert.equal(prompts.length, 2, `expected extraction and review body calls; observed ${prompts.length}`);
      const review = prompts[1]!;
      for (const text of [notice, plan, ...list, 'quoted source passage', 'mark missing or ambiguous evidence as open', 'old and new values']) {
        assert.ok(review.includes(text), `expected review input to contain ${JSON.stringify(text)}; observed ${JSON.stringify(review)}`);
      }
      const output = result.outputs.review?.output;
      assert.equal(typeof output, 'string', `expected a review text; observed ${JSON.stringify(output)}`);
      return output as string;
    }
    const actual = await run(false);
    for (const expected of [corrected, ...checked, '80 won → 50 won', 'Open: none']) {
      assert.ok(actual.includes(expected), `expected result to contain ${JSON.stringify(expected)}; observed ${JSON.stringify(actual)}`);
    }
    const open = await run(true);
    assert.ok(open.includes('Open: refund — no place in the plan'), `expected unsupported refund to be open; observed ${JSON.stringify(open)}`);
    assert.ok(!/✓\s*refund/i.test(open), `expected refund not ticked; observed ${JSON.stringify(open)}`);
    ctx.recorder.event('paper-review', { bodyAnswers: 'scripted', checks: items.length, correctedAmount: '80 → 50', unsupported: 'refund open' });
    return { ok: true };
  },
}];
