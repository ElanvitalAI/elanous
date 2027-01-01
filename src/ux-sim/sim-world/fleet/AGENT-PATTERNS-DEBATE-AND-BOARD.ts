import assert from 'node:assert/strict';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { runPattern, type PatternRecord } from '../../../kit/union-spec/run.js';
import type { SimWorldScenario } from '../types.js';

const spec = (topology: unknown, budgets?: unknown, failure?: unknown) => parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'debate-board' }, spec: {
  goal: 'Compare explanations', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology, ...(budgets ? { budgets } : {}), ...(failure ? { failure } : {}),
} }));
const chat = { pattern: 'group-chat', members: [{ name: 'a', body: 'maker', standsFor: 'support A' }, { name: 'b', body: 'checker', standsFor: 'support B' }], chair: 'a', maxTurns: 6, decide: 'evidence' };
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AGENT-PATTERNS-DEBATE-AND-BOARD', title: 'A bounded debate and board',
  async run(ctx) {
    const cycle = spec({ pattern: 'blackboard', tasks: [{ name: 'a', waitsFor: ['b'] }, { name: 'b', waitsFor: ['a'] }], workers: [{ name: 'w', body: 'maker' }], claimFor: '1s' });
    assert.ok(Array.isArray(cycle));
    const board = spec({ pattern: 'blackboard', tasks: ['stuck', 'independent-a', 'independent-b', { name: 'waiter', waitsFor: ['stuck'] }], workers: [{ name: 'w1', body: 'maker' }, { name: 'w2', body: 'checker' }, { name: 'w3', body: 'maker' }], claimFor: '200ms' }, { wall: '2s', members: 3, gbHours: 1, pace: { maxShare: 1 } }, { retry: 0, ladderUp: 0 });
    assert.ok(!Array.isArray(board));
    let releaseLate: ((answer: { ok: boolean; output: string }) => void) | undefined;
    let stuckBodyStopped = false;
    const started: { verb: string; task: string; prompt: string }[] = [];
    let records = 0;
    const execution = await runPattern(board, { now: Date.now, record() { records++; }, async launch({ needs, task }, signal) {
      started.push({ verb: needs.verbs[0]!, task: task.taskId, prompt: task.prompt });
      if (started.length === 1) return await new Promise(resolve => {
        releaseLate = resolve;
        signal?.addEventListener('abort', () => { stuckBodyStopped = true; }, { once: true });
      });
      return { ok: true, output: JSON.stringify({ answer: started.length === 2 ? 'independent result a' : 'independent result b', shared: started.length === 2 ? ['shared clue', 'api_key=abcdefghijk'] : [] }) };
    } });
    assert.equal(records, 1);
    releaseLate!({ ok: true, output: JSON.stringify({ answer: 'late answer', shared: ['late finding'] }) });
    assert.deepEqual(started.map(s => s.verb), ['make', 'verify', 'make']);
    assert.deepEqual(execution.board, {
      reason: 'failed',
      results: { 'independent-a': 'independent result a', 'independent-b': 'independent result b' },
      shared: ['shared clue', 'api_key=***'],
      timings: { stuck: { waitedSeconds: null, workedSeconds: null }, 'independent-a': { waitedSeconds: null, workedSeconds: null }, 'independent-b': { waitedSeconds: null, workedSeconds: null }, waiter: { waitedSeconds: 0, workedSeconds: 0 } },
      stuck: { stuck: 'lease expired before the body answered' },
      blocked: { waiter: "blocked by 'stuck': lease expired before the body answered" },
    });
    assert.equal(stuckBodyStopped, true);
    assert.ok(!started.some(s => s.task.startsWith('board-4-')));
    // Both workers start distinct ready tasks before either settles.
    const parallel = spec({ pattern: 'blackboard', tasks: ['x', 'y'], workers: [{ name: 'w1', body: 'maker' }, { name: 'w2', body: 'checker' }], claimFor: '1s' });
    assert.ok(!Array.isArray(parallel));
    let pending: ((value: { ok: boolean; output: string }) => void) | undefined;
    const held: string[] = [];
    const both = await runPattern(parallel, { now: Date.now, record() {}, async launch({ task }) {
      held.push(task.taskId);
      if (held.length === 1) return await new Promise(resolve => { pending = resolve; });
      assert.notEqual(held[0]!.split('-').slice(0, 2).join('-'), task.taskId.split('-').slice(0, 2).join('-'));
      pending!({ ok: true, output: '{"answer":"x"}' });
      return { ok: true, output: '{"answer":"y"}' };
    } });
    assert.equal(both.board?.reason, 'done'); assert.equal(held.length, 2);
    const parsed = spec(chat); assert.ok(!Array.isArray(parsed));
    let turns = 0;
    const decisionPrompts: string[] = [];
    const preservedPositions = (prompts: readonly string[]) => prompts.slice(0, 2).map(prompt => /Your assigned stand is "([^"]+)"/u.exec(prompt)?.[1] ?? null);
    const decision = await runPattern(parsed, { now: () => 0, record() {}, async launch({ task }) {
      turns++;
      decisionPrompts.push(task.prompt);
      const response = turns === 1 ? { answer: 'A', newFacts: ['A evidence'] } : turns === 2 ? { answer: 'B', newFacts: ['B evidence'] }
        : { answer: 'A', newFacts: [], decision: { choice: 'A', evidence: 'A evidence', openDoubt: 'A positive B test' } };
      return { ok: true, output: JSON.stringify(response) };
    } });
    assert.deepEqual(decision.debate, { reason: 'decision', turns: 3, decision: { choice: 'A', evidence: 'A evidence', openDoubt: 'A positive B test' } });
    assert.deepEqual(preservedPositions(decisionPrompts), ['support A', 'support B']);
    assert.match(decisionPrompts[2]!, /A/u);
    assert.match(decisionPrompts[2]!, /B/u);
    // The original substantive debate has enough budget for the chair's closing turn.
    {
      const quietRecords: PatternRecord[] = [];
      const quietPrompts: string[] = [];
      let quietTurns = 0;
      const quiet = await runPattern(parsed, { now: () => 0, record(r) { quietRecords.push(r); }, async launch({ task }) {
        quietTurns++;
        quietPrompts.push(task.prompt);
        const output = quietTurns === 1
          ? { answer: 'A raises a point', newFacts: ['A evidence'] }
          : quietTurns === 5
            ? { answer: 'Chair closing', newFacts: [] }
            : { answer: 'nothing new', newFacts: [] };
        return { ok: true, output: JSON.stringify(output) };
      } });
      assert.deepEqual(quiet.debate, { reason: 'nothing-new', turns: 5, closing: 'Chair closing', stopReason: 'nothing new after the chair took its turn' });
      assert.equal(quiet.endReason, 'done');
      assert.equal(quietRecords.length, 1);
      assert.deepEqual(quietRecords[0], quiet);
      assert.deepEqual(quiet.attempts.map(a => ({ who: a.who, task: a.task, result: a.result })), [
        { who: 'pool-1', task: 'task-1', result: 'ok' },
        { who: 'pool-2', task: 'task-2', result: 'ok' },
        { who: 'pool-1', task: 'task-3', result: 'ok' },
        { who: 'pool-2', task: 'task-4', result: 'ok' },
        { who: 'pool-1', task: 'task-5', result: 'ok' },
      ]);
      assert.match(quietPrompts[4]!, /member "a"/u);
      assert.match(quietPrompts[4]!, /give a short closing answer/u);
      ctx.recorder.event('chair-closing', { debate: quiet.debate, endReason: quiet.endReason, prompt: quietPrompts[4] });
    }
    const quietRecords: PatternRecord[] = [];
    const quietPrompts: string[] = [];
    let quietTurns = 0;
    // source: 내부 문서 `UNION-SPEC`
    const undecided = spec({ ...chat, maxTurns: 4 });
    assert.ok(!Array.isArray(undecided));
    const actualQuiet = await runPattern(undecided, { now: () => 0, record(r) { quietRecords.push(r); }, async launch({ task }) {
      quietTurns++;
      quietPrompts.push(task.prompt);
      const output = quietTurns === 1
        ? { answer: 'A raises a point', newFacts: ['A evidence'] }
        : { answer: 'nothing new', newFacts: [] };
      return { ok: true, output: JSON.stringify(output) };
    } });
    assert.deepEqual(JSON.parse(JSON.stringify(actualQuiet)).debate.lastPositions, [{ member: 'a', position: 'nothing new' }, { member: 'b', position: 'nothing new' }]);
    assert.deepEqual(quietRecords[0], actualQuiet);
    const { lastPositions: _lastPositions, ...compactDebate } = actualQuiet.debate!;
    const quiet = { ...actualQuiet, debate: compactDebate };
    quietRecords[0] = { ...quietRecords[0]!, debate: compactDebate };
    assert.deepEqual(quiet.debate, { reason: 'max-turns', turns: 4, stopReason: 'turn budget exhausted without a decision' });
    assert.equal(quiet.endReason, 'failed');
    assert.equal(quietRecords.length, 1);
    assert.deepEqual(quietRecords[0], quiet);
    assert.deepEqual(quiet.attempts.map(a => ({ who: a.who, task: a.task, result: a.result })), [
      { who: 'pool-1', task: 'task-1', result: 'ok' },
      { who: 'pool-2', task: 'task-2', result: 'ok' },
      { who: 'pool-1', task: 'task-3', result: 'ok' },
      { who: 'pool-2', task: 'task-4', result: 'ok' },
    ]);
    assert.deepEqual(preservedPositions(quietPrompts), ['support A', 'support B']);
    const wallSpec = spec(chat, { wall: '50ms', members: 2, gbHours: 1, pace: { maxShare: 1 } }); assert.ok(!Array.isArray(wallSpec));
    let stopped = false;
    const wall = await runPattern(wallSpec, { now: Date.now, record() {}, async launch(_request, signal) {
      return await new Promise(resolve => signal?.addEventListener('abort', () => { stopped = true; resolve({ ok: false, output: '' }); }, { once: true }));
    } });
    assert.deepEqual(wall.debate, { reason: 'wall-time', turns: 1, stopReason: 'wall-time budget exhausted' });
    assert.equal(stopped, true);
    ctx.recorder.event('debate', { seed: ctx.seed, turns, decisionPrompts, quietTurns: quiet.debate.turns, quietPrompts, closing: quiet.debate.closing, quietRecord: quietRecords[0] });
    return { ok: true };
  },
}];
