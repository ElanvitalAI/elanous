// The event traverses the shipped Union document and chat feedback adapters.
// Only member replies and the host clock are simulated; no provider is consulted.
import assert from 'node:assert/strict';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { workTogetherFeedback } from '../../../skills/tools/work-together.js';
import type { FeedbackEnvelope } from '../../../feedback/envelope.js';
import type { SimWorldScenario } from '../types.js';

const ways: any[] = [
  { pattern: 'sequential', stages: [{ name: 'draft', body: 'maker' }, { name: 'review', body: 'checker' }] },
  { pattern: 'orchestrator-workers', map: { body: 'maker', over: { items: ['a', 'b'] }, shardSize: 1, maxShards: 2 }, reduce: { strategy: 'concat' } },
  { pattern: 'handoff', agents: [{ name: 'Ada', body: 'maker', scope: 'triage' }, { name: 'Bea', body: 'checker', scope: 'repair' }], first: 'Ada', maxHandoffs: 2 },
  { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 2 },
  { pattern: 'group-chat', members: [{ name: 'Ada', body: 'maker' }, { name: 'Bea', body: 'checker' }], chair: 'Ada', maxTurns: 3, decide: 'evidence' },
  { pattern: 'blackboard', tasks: ['a', 'b', 'c'], workers: [{ name: 'Ada', body: 'maker' }, { name: 'Bea', body: 'checker' }, { name: 'Cy', body: 'third' }], claimFor: '5s' },
];
const doc = (topology: unknown) => JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'scene' }, spec: {
  goal: 'Deliver a report', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } }, third: { needs: { verbs: ['research'] } } },
  topology, failure: { retry: 0 }, budgets: { wall: '20s', members: 3, gbHours: 1, pace: { maxShare: 1 } },
} });
const tick = () => new Promise(resolve => setTimeout(resolve, 10));

async function exercise(topology: any, throws = false) {
  const feedback: FeedbackEnvelope[] = [];
  const feedbackDoor = workTogetherFeedback({ sessionId: 'test-chat', emitFeedback: event => { feedback.push(event); if (throws) throw new Error('listener failed'); } });
  let calls = 0;
  const result = await runUnionDocument(doc(topology), { now: Date.now, record() {}, said: feedbackDoor,
    check: async () => ({ status: 'passed', evidence: 'measured' }),
    async launch({ task }) {
      const n = ++calls;
      if (topology.pattern === 'handoff') return { ok: true, output: JSON.stringify(n === 1 ? { done: 'triaged', open: 'repair', to: 'Bea', refusal: 'outside scope', answer: 'triage' } : { done: 'fixed', open: '', result: 'repair' }) };
      if (topology.pattern === 'group-chat') return { ok: true, output: JSON.stringify({ answer: `turn ${n}`, newFacts: [`fact ${n}`], ...(n === 3 ? { decision: { choice: 'done', evidence: 'facts', openDoubt: 'none' } } : {}) }) };
      if (topology.pattern === 'blackboard') return { ok: true, output: JSON.stringify({ answer: `board ${task.taskId}` }) };
      if (topology.pattern === 'generator-verifier') return { ok: true, output: n === 1 ? 'draft' : JSON.stringify({ answer: 'verified', passed: true, checks: [] }) };
      return { ok: true, output: JSON.stringify({ answer: `work ${task.taskId}` }) };
    },
  });
  await tick();
  return { result: result.record, feedback, calls };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SIX-WAYS-SEE-WHO-SAYS-WHAT', title: 'The chat sees who says what', async run(ctx) {
  for (const topology of ways) {
    const run = await exercise(topology);
    const phases = run.feedback.map(e => `${(e.payload as any).lastEvent}`);
    assert.equal(run.feedback.length, run.calls * 3, `${topology.pattern}: expected start, words, end for each of ${run.calls} launches; observed ${JSON.stringify(phases)}`);
    assert.ok(run.feedback.every(e => e.kind === 'agent.status'), `${topology.pattern}: expected agent.status; observed ${JSON.stringify(run.feedback.map(e => e.kind))}`);
    for (const block of new Set(run.feedback.map(e => e.blockId))) {
      const group: FeedbackEnvelope[] = run.feedback.filter((e: FeedbackEnvelope) => e.blockId === block);
      assert.deepEqual(group.map(e => e.phase), ['start', 'update', 'end'], `${topology.pattern}: expected start, words, end; observed ${JSON.stringify(group.map(e => e.phase))}`);
      assert.ok(!String((group[1]!.payload as any).lastEvent).includes('{'), `${topology.pattern}: expected extracted words; observed ${JSON.stringify(group[1]!.payload)}`);
    }
    if (topology.pattern === 'group-chat' || topology.pattern === 'blackboard') {
      const names = topology.pattern === 'group-chat' ? ['Ada', 'Bea'] : ['Ada', 'Bea', 'Cy'];
      for (const name of names) assert.ok(phases.some(line => line.startsWith(`${name} · `)), `${topology.pattern}: expected member ${name}; observed ${JSON.stringify(phases)}`);
    }
    const thrown = await exercise(topology, true);
    assert.deepEqual(thrown.result, run.result, `${topology.pattern}: expected unchanged result when listener throws; observed ${JSON.stringify(thrown.result)} instead of ${JSON.stringify(run.result)}`);
    ctx.recorder.event('pattern', { pattern: topology.pattern, calls: run.calls });
  }
  // The body has spoken but has not returned: the chat must not wait for completion.
  const live: FeedbackEnvelope[] = [];
  let release!: (value: { ok: boolean; output: string }) => void;
  let invoked!: () => void;
  const invokedPromise = new Promise<void>(resolve => { invoked = resolve; });
  const held = runUnionDocument(doc({ pattern: 'sequential', stages: [{ name: 'draft', body: 'maker' }] }), {
    now: Date.now, record() {}, said: workTogetherFeedback({ sessionId: 'test-chat', emitFeedback: e => live.push(e) }),
    async launch(_request, _signal, progress) {
      // The simulated body speaks while it is still working.
      (progress as any)?.text?.('{"answer":"first ');
      (progress as any)?.text?.('words"}');
      invoked();
      return await new Promise(resolve => { release = resolve; });
    },
  });
  await invokedPromise; await tick();
  try {
    assert.ok(live.some(e => String((e.payload as any).lastEvent).includes('first words')), `live words: expected first words before completion; observed ${JSON.stringify(live.map(e => e.payload))}`);
  } finally { release({ ok: true, output: '{"answer":"first words"}' }); await held; await tick(); }
  // Simulated host admission: a queued launch reports its elapsed wait before admission.
  const waiting: FeedbackEnvelope[] = [];
  const door = workTogetherFeedback({ sessionId: 'test-chat', emitFeedback: e => waiting.push(e) });
  await runUnionDocument(doc(ways[0]), { now: Date.now, record() {}, admissionManaged: true, said: door,
    async launch(_request, _signal, progress) {
      progress!.waiting(0); progress!.waiting(2); progress!.started();
      return { ok: true, output: '{"answer":"ready"}' };
    },
  });
  await tick();
  const first = waiting.slice(0, 4).map(e => ({ phase: e.phase, payload: e.payload as any }));
  assert.deepEqual(first.map(e => e.payload.status), ['queued', 'queued', 'running', 'running'], `waiting: expected queued until admitted; observed ${JSON.stringify(first)}`);
  assert.match(first[1]!.payload.lastEvent, /waiting 2s/, `waiting: expected 2 seconds; observed ${JSON.stringify(first[1])}`);
  return { ok: true as const };
} }];
