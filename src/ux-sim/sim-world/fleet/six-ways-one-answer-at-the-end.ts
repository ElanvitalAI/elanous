// The real document door and schedulers, with only member responses and checks faked.
import assert from 'node:assert/strict';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// 출처: 내부 문서 `UNION-SPEC` — bounded examples of the six supported ways.
const topologies = [
  { pattern: 'sequential', stages: [{ name: 'first', body: 'maker' }, { name: 'second', body: 'checker' }] },
  { pattern: 'orchestrator-workers', map: { body: 'maker', over: { items: ['a', 'b'] }, shardSize: 1, maxShards: 2 }, reduce: { strategy: 'concat' } },
  { pattern: 'handoff', agents: [{ name: 'alice', body: 'maker', scope: 'first' }, { name: 'bob', body: 'checker', scope: 'second' }], first: 'alice', maxHandoffs: 2 },
  { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 2 },
  { pattern: 'group-chat', members: [{ name: 'alice', body: 'maker' }, { name: 'bob', body: 'checker' }], chair: 'alice', maxTurns: 3, decide: 'evidence' },
  { pattern: 'blackboard', tasks: ['broken', 'independent'], workers: [{ name: 'alice', body: 'maker' }, { name: 'bob', body: 'checker' }], claimFor: '1s' },
];
const doc = (topology: unknown) => JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'answer' }, spec: {
  goal: 'Compare findings', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology, failure: { retry: 0 },
} });
async function play(topology: any, failSynthesis = false) {
  return runUnionDocument(doc(topology), { now: Date.now, record() {}, async check() { return { status: 'not checked', evidence: 'measurement unavailable' }; }, async launch({ task, needs }) {
    if (task.taskId === 'one-answer-synthesis') return failSynthesis ? { ok: false, output: '' } : { ok: true, output: 'maker found yes; checker found no.' };
    if (topology.pattern === 'handoff') return { ok: true, output: needs.verbs[0] === 'make' ? JSON.stringify({ done: 'yes', open: 'second', to: 'bob', refusal: 'outside my scope' }) : JSON.stringify({ done: 'all', open: '', result: 'The original answer.' }) };
    if (topology.pattern === 'group-chat') { const n = Number(task.taskId.split('-').at(-1)); return { ok: true, output: JSON.stringify(n < 3 ? { answer: n === 1 ? 'yes' : 'no', newFacts: [`fact ${n}`] } : { answer: 'yes', newFacts: ['fact 3'], decision: { choice: 'The original answer.', evidence: 'evidence', openDoubt: 'Bob may be right' } }) }; }
    if (topology.pattern === 'blackboard') return task.taskId.startsWith('board-1-') ? { ok: false, output: '' } : { ok: true, output: JSON.stringify({ answer: 'no', shared: [] }) };
    return { ok: true, output: needs.verbs[0] === 'make' ? 'yes' : topology.pattern === 'sequential' ? '{"pass":true,"finding":"no"}' : 'no' };
  } });
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SIX-WAYS-ONE-ANSWER-AT-THE-END', title: 'One answer and open points for every way', async run(ctx) {
  try {
    const results = []; for (const topology of topologies) results.push(await play(topology));
    // C1 / U1: each of the six actual schedulers is entered and yields the two visible fields.
    assert.equal(results.length, 6); for (const [i, r] of results.entries()) assert.ok(typeof r.final?.answer === 'string' && r.final.answer.length > 0 && Array.isArray(r.final.open), `expected answer and open for ${topologies[i]!.pattern}; observed ${JSON.stringify(r.final)}`);
    // C2: three independently produced open conditions survive, in plain words.
    assert.ok(results[5]!.final!.open.some(s => /broken.*stuck/i.test(s)), `expected stuck broken task, observed ${JSON.stringify(results[5]!.final)}`);
    assert.ok(results[3]!.final!.open.some(s => /tests.*measurement unavailable/i.test(s)), `expected unmade tests, observed ${JSON.stringify(results[3]!.final)}`);
    assert.ok(results[4]!.final!.open.some(s => /Bob may be right/.test(s)), `expected losing doubt, observed ${JSON.stringify(results[4]!.final)}`);
    // C3: the contradictory debate members are both visible beside the unchanged decision.
    assert.equal(results[4]!.final!.answer, 'The original answer.');
    assert.ok(results[4]!.final!.open.some(s => /alice said: yes/.test(s)) && results[4]!.final!.open.some(s => /bob said: no/.test(s)), `expected alice yes and bob no, observed ${JSON.stringify(results[4]!.final)}`);
    // E1: a failed synthesis returns both members' original words with explicit non-synthesis.
    const failed = await play(topologies[0], true);
    assert.equal(failed.final!.answer, 'No synthesis occurred.\nmaker: yes\nchecker: {"pass":true,"finding":"no"}');
    // 출처: this fixture's wall budget; the simulated late answer arrives after its deadline.
    const bounded = JSON.parse(doc(topologies[0])); bounded.spec.budgets = { wall: '1s' };
    const timed = await runUnionDocument(JSON.stringify(bounded), { now: Date.now, record() {}, async launch({ task, needs }) {
      if (task.taskId === 'one-answer-synthesis') return await new Promise<{ ok: boolean; output: string }>(resolve => { setTimeout(() => resolve({ ok: true, output: 'late' }), 1300); });
      return { ok: true, output: needs.verbs[0] === 'make' ? 'yes' : '{"pass":true,"finding":"no"}' };
    } });
    assert.equal(timed.final!.answer, 'No synthesis occurred.\nmaker: yes\nchecker: {"pass":true,"finding":"no"}', `expected timeout fallback; observed ${JSON.stringify(timed.final)}`);
    const stop = new AbortController();
    const cancelled = await runUnionDocument(doc(topologies[0]), { now: Date.now, record() {}, signal: stop.signal, async launch({ task, needs }) {
      if (task.taskId === 'one-answer-synthesis') { stop.abort(); return { ok: true, output: 'late' }; }
      return { ok: true, output: needs.verbs[0] === 'make' ? 'yes' : '{"pass":true,"finding":"no"}' };
    } });
    assert.equal(cancelled.final, undefined, `expected no result after stop; observed ${JSON.stringify(cancelled.final)}`);
    ctx.recorder.event('six-ways', { count: results.length }); return { ok: true as const };
  } catch (error) { return simWorldFailure(`Expected six ways and their open points; observed ${String(error)}`, 'six ways result incomplete'); }
} }];
