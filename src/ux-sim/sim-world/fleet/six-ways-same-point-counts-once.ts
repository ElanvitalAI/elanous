// Partial evidence: a known Korean paraphrase and a different numeric fact through the Union entry.
import assert from 'node:assert/strict';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const doc = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'debate' }, spec: { goal: 'Discuss rent', bodies: { maker: { needs: { verbs: ['research'] } }, checker: { needs: { verbs: ['verify'] } } }, topology: { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 9, decide: 'evidence' } } });
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SIX-WAYS-SAME-POINT-COUNTS-ONCE', title: 'A debate recognizes repeated points', async run(ctx) {
  try {
    const prompts: string[] = [];
    const facts = ['월세가 부담', 'rent 10 is high', '임대료가 너무 높음', 'rent 20 is high', '월세가 부담', 'rent 20 is high'];
    const { record } = await runUnionDocument(doc, { now: () => 0, record() {}, async launch({ task }) { prompts.push(task.prompt); return { ok: true, output: JSON.stringify({ answer: prompts.length === 7 ? 'Chair closing' : 'discussion', newFacts: prompts.length <= 6 ? [facts[prompts.length - 1]] : [] }) }; } });
    assert.equal(record.debate?.reason, 'nothing-new', `expected nothing-new, observed ${record.debate?.reason}`);
    const data = JSON.parse(prompts[4]!.split('DATA: ')[1]!.split('\n')[0]!);
    assert.deepEqual(data.summary, ['월세가 부담', 'rent 10 is high', 'rent 20 is high'], `expected one Korean point and both numbers, observed ${JSON.stringify(data.summary)}`);
    assert.equal(record.debate?.turns, 7, `expected chair closing at turn 7, observed ${record.debate?.turns}`);
    assert.equal(record.debate?.closing, 'Chair closing', `expected chair closing answer, observed ${record.debate?.closing}`);
    assert.match(prompts[6]!, /member "a"/u, 'expected chair to give the closing turn');
    // Third round rephrases four existing points, including claims still labeled new.
    const four = [['월세가 부담'], ['rent is high'], ['인구가 감소한다'], ['public transit improves'], ['임대료가 너무 높음', '인구가 줄어든다'], ['rental costs is too expensive', 'public transport improves']];
    const said: string[] = [];
    const result = await runUnionDocument(doc, { now: () => 0, record() {}, async launch({ task }) {
      said.push(task.prompt); const n = said.length;
      return { ok: true, output: JSON.stringify({ answer: n === 7 ? 'The chair closes the debate.' : 'still new', newFacts: four[n - 1] ?? [] }) };
    } });
    assert.equal(result.record.debate?.turns, 7, `expected four repeated points and chair at turn 7, observed ${result.record.debate?.turns}`);
    assert.equal(result.record.debate?.closing, 'The chair closes the debate.');
    assert.match(said[6]!, /member "a"/u, 'expected closing chair a, observed another member');
    const numbered = JSON.parse(said[4]!.split('NUMBERED POINTS: ')[1]!.split('\n')[0]!);
    assert.deepEqual(numbered.map((p: { number: number }) => p.number), [1, 2, 3, 4], `expected numbered points 1..4, observed ${JSON.stringify(numbered)}`);
    const differing = [['Alice rent 10 is high'], ['Bob rent 10 is high'], ['Alice rent 20 is high'], ['Alice rent 2025 is high']];
    const distinctPrompts: string[] = [];
    await runUnionDocument(doc, { now: () => 0, record() {}, async launch({ task }) {
      distinctPrompts.push(task.prompt);
      return { ok: true, output: JSON.stringify({ answer: 'discussion', newFacts: differing[distinctPrompts.length - 1] ?? [], factReferences: [1] }) };
    } });
    const distinctData = JSON.parse(distinctPrompts[4]!.split('DATA: ')[1]!.split('\n')[0]!);
    assert.deepEqual(distinctData.summary, differing.flat(), `expected distinct names and numbers to stay, observed ${JSON.stringify(distinctData.summary)}`);
    ctx.recorder.event('debate', { turns: record.debate?.turns, fourPointTurns: result.record.debate?.turns });
    return { ok: true as const };
  } catch (error) { return simWorldFailure(String(error), 'partial debate evidence failed'); }
} }];
