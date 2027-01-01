// A-DECISION-STANDS-ALONE — the first real run of the six patterns (12-29): a debate ended with «Replace line 304 as shown.» What was shown stood in an earlier turn that nobody who
// asked ever sees, and a longer decision was cut at 1200 characters without a word. Real pattern, made-up members.
import assert from 'node:assert/strict';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const doc = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'debate' }, spec: { goal: 'Give the exact new text', bodies: { maker: { needs: { verbs: ['research'] } }, checker: { needs: { verbs: ['verify'] } } }, failure: { retry: 0 },
  topology: { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 6, decide: 'evidence' } } });
async function decides(): Promise<unknown> {
  const long = `new text: ${'x'.repeat(4000)} the end`, said: string[] = [];
  const play = (choice: unknown) => runUnionDocument(doc, { now: () => 0, record() {}, launch: async ({ task }) => { said.push(task.prompt); const n = Number(task.taskId.split('-')[1]);
    return { ok: true, output: JSON.stringify(n < 3 ? { answer: `turn ${n}`, newFacts: [`fact ${n}`] } : { answer: 'decided', newFacts: [`fact ${n}`], decision: { choice, evidence: 'it stands there', openDoubt: 'another caller' } }) }; } });
  // C1: every member is told that only the decision is handed over, and a decision with a long text arrives whole.
  const a = await play(long); assert.equal(a.record.debate?.reason, 'decision'); assert.equal(a.record.debate!.decision!.choice, long);
  assert.ok(said.length === 3 && said.every(p => /sees only the decision/u.test(p) && /points to nothing said earlier/u.test(p)));
  // E1: a key in the decision is taken out. E2: a decision that is no text is none.
  const b = await play('api_key=abcdefghijk is the new text'); assert.ok(!JSON.stringify(b.record).includes('abcdefghijk'));
  const c = await play({ text: 'x' }); assert.equal(c.record.debate?.decision, undefined); assert.equal(c.record.endReason, 'failed');
  return { turns: a.record.debate!.turns, chars: long.length };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'A-DECISION-STANDS-ALONE', title: 'The decision of a debate holds the whole answer', async run(ctx) {
  try { ctx.recorder.event('debate', { seen: await decides() }); return { ok: true as const }; }
  catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 900), 'a decision is not whole'); }
} }];
