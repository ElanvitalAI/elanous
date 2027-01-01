import assert from 'node:assert/strict';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { streamLLMWithTools } from '../../../llm.js';
import { withFakeModelScene, type FakeModelScene } from '../../fake-llm.js';
import { clearPendingUserInput, drainPendingInterjections, enqueuePendingUserInput } from '../../../session/pending-input.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const doc = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'partial-answer' }, spec: {
  goal: 'Compare the proposals', bodies: { a: { needs: { verbs: ['make'] } }, b: { needs: { verbs: ['verify'] } } },
  topology: { pattern: 'sequential', stages: [{ name: 'first', body: 'a' }, { name: 'second', body: 'b' }] }, failure: { retry: 0 },
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SIX-WAYS-STOP-KEEPS-WHAT-WAS-SAID-REST-C2', title: 'Synthesis names evidence gaps without further investigation', async run(ctx) {
  try {
    let prompt = '';
    const result = await runUnionDocument(doc, { now: Date.now, record() {}, async launch({ task, needs }) {
      if (task.taskId === 'one-answer-synthesis') { prompt = task.prompt; return { ok: false, output: '' }; }
      return { ok: true, output: needs.verbs[0] === 'make' ? 'Proposal A is cheaper.' : 'Proposal B was not examined.' };
    } });
    assert.ok(prompt.includes('Do not investigate further.'), 'synthesis must prohibit further investigation');
    assert.ok(prompt.includes('explicitly name what was not examined'), 'synthesis must name what was not examined');
    assert.ok(prompt.includes('do not present it as verified'), 'synthesis must not call unexamined material verified');
    assert.ok(prompt.includes('Proposal A is cheaper.') && prompt.includes('Proposal B was not examined.'), 'both members’ words reach synthesis');
    assert.equal(result.final?.answer, 'No synthesis occurred.\na: Proposal A is cheaper.\nb: Proposal B was not examined.');
    const session = `stop-summary-${ctx.scenarioId}`;
    let calls = 0;
    const brain: FakeModelScene = { ordinaryTool: 'Read', toolFree: true, requests: [], steps: [
      { type: 'tool_call', id: 'read-1', name: 'Read', args: {} },
      { type: 'text', delta: 'Proposal A is cheaper. Proposal B was not examined.' },
    ] };
    try {
      const answer = await withFakeModelScene(brain, () => streamLLMWithTools([{ role: 'user', content: 'Compare proposals' }, { role: 'assistant', content: 'Proposal A is cheaper. Proposal B was not examined.' }], {
        onText() {}, async dispatchTool() { calls++; enqueuePendingUserInput(session, '여기까지로 정리해 줘'); return 'No further finding.'; },
      }, { maxTurns: 3, tools: [{ name: 'Read', description: 'Read', parameters: { type: 'object' } }], drainPendingUserInput: () => drainPendingInterjections(session) }));
      assert.equal(calls, 1, 'no investigation after the stop');
      assert.equal(brain.requests.length, 2);
      assert.equal(brain.requests[1]!.tools.length, 0, 'synthesis has no tools');
      assert.ok(JSON.stringify(brain.requests[1]!.messages).includes('Proposal A is cheaper. Proposal B was not examined.'), 'earlier words reach synthesis');
      assert.ok(JSON.stringify(brain.requests[1]!.messages).includes('Explicitly name what was not examined'), 'synthesis names gaps');
      assert.equal(answer, 'Proposal A is cheaper. Proposal B was not examined.');
    } finally { clearPendingUserInput(session); }
    ctx.recorder.event('synthesis-boundary', { observed: 'instructions and fallback' });
    return { ok: true as const };
  } catch (error) { return simWorldFailure(`Synthesis boundary: ${String(error)}`, 'synthesis boundary not preserved'); }
} }];
