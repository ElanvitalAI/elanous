import assert from 'node:assert/strict';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { runPattern } from '../../../kit/union-spec/run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-MEMBERS-HAVE-NAMES', title: 'Handoff names distinguish agents sharing a body',
  async run(ctx) {
    const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'scene' }, spec: {
      goal: 'deliver', bodies: { shared: { needs: { verbs: ['make'] } } },
      topology: { pattern: 'handoff', agents: [{ name: '분석', body: 'shared', scope: 'analysis' }, { name: '검토', body: 'shared', scope: 'review' }], first: '분석', maxHandoffs: 2 },
    } }));
    if (Array.isArray(spec)) throw new Error(`Expected valid spec; observed ${JSON.stringify(spec)}`);
    let calls = 0;
    const result = await runPattern(spec, { now: () => 0, record() {}, async launch() {
      return { ok: true, output: JSON.stringify(calls++ === 0 ? { done: 'analysis', open: 'review', to: '검토', refusal: 'outside scope' } : { done: 'all', open: '', result: 'complete' }) };
    } });
    const observed = result.attempts.map(a => [a.name, a.who, a.task]);
    assert.deepEqual(observed, [['분석', 'pool-1', 'pattern-1'], ['검토', 'pool-1', 'pattern-2']], `Expected [[분석,pool-1,pattern-1],[검토,pool-1,pattern-2]]; observed ${JSON.stringify(observed)}`);
    assert.equal(result.endReason, 'done', 'Expected handoff to finish');
    const check = (label: string, actual: unknown, expected: unknown) => assert.deepEqual(actual, expected, `${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    const makeSpec = (topology: unknown, twoBodies = false) => {
      const parsed = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'scene' }, spec: {
        goal: 'deliver', bodies: { shared: { needs: { verbs: ['make'] } }, ...(twoBodies ? { checker: { needs: { verbs: ['verify'] } } } : {}) }, topology,
        budgets: { wall: '5s', members: 2, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 },
      } }));
      if (Array.isArray(parsed)) throw new Error(`Expected valid spec; observed ${JSON.stringify(parsed)}`);
      return parsed;
    };
    const base = { now: Date.now, record() {} };
    const sequential = await runPattern(makeSpec({ pattern: 'sequential', stages: [{ name: '준비', body: 'shared' }, { name: '완성', body: 'shared' }] }), { ...base, async launch() { return { ok: true, output: 'answer' }; } });
    check('sequential', sequential.attempts.map(a => [a.name, a.who, a.task]), [['준비', 'pool-1', 'task-1'], ['완성', 'pool-1', 'task-2']]);
    const workers = await runPattern(makeSpec({ pattern: 'orchestrator-workers', map: { body: 'shared', over: { items: ['가나다라마바사아자차카타파하가나다라마바사아자차카타파하가나다라마바사아자차카타파하 첫째', '가나다라마바사아자차카타파하가나다라마바사아자차카타파하가나다라마바사아자차카타파하 둘째'] }, shardSize: 1, maxShards: 2 }, reduce: { strategy: 'concat' } }), { ...base, async launch() { return { ok: true, output: 'answer' }; } });
    check('parts', workers.attempts.map(a => [a.name, a.who, a.task]).sort(), [['가나다라마바사아자차카타파하가나다라마바사아자차카타파하가나다라마바사아자차카타', 'pool-1', 'task-1'], ['가나다라마바사아자차카타파하가나다라마바사아자차카타파하가나다라마바사아자차 2', 'pool-1', 'task-2']].sort());
    const verify = await runPattern(makeSpec({ pattern: 'generator-verifier', make: { body: 'shared' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 1 }, true), { ...base, async check() { return { status: 'passed', evidence: 'ok' }; }, async launch({ task }) { return { ok: true, output: task.taskId === 'pattern-1' ? 'answer' : '{"pass":true}' }; } });
    check('generator-verifier', verify.attempts.map(a => [a.name, a.who, a.task]), [['make', 'pool-1', 'pattern-1'], ['verify', 'pool-2', 'pattern-2']]);
    const chat = await runPattern(makeSpec({ pattern: 'group-chat', members: [{ name: '찬성', body: 'shared' }, { name: '반대', body: 'shared' }], chair: '찬성', maxTurns: 2, decide: 'evidence' }), { ...base, async launch() { return { ok: true, output: '{"answer":"answer","newFacts":[]}' }; } });
    check('group-chat', chat.attempts.map(a => [a.name, a.who, a.task]), [['찬성', 'pool-1', 'task-1'], ['반대', 'pool-1', 'task-2']]);
    const board = await runPattern(makeSpec({ pattern: 'blackboard', tasks: ['첫째', '둘째'], workers: [{ name: '일꾼 하나', body: 'shared' }, { name: '일꾼 둘', body: 'shared' }], claimFor: '1s' }), { ...base, async launch() { return { ok: true, output: '{"answer":"answer"}' }; } });
    check('blackboard', board.attempts.map(a => [a.name, a.who, a.task]), [['일꾼 하나', 'pool-1', 'task-1'], ['일꾼 둘', 'pool-1', 'task-2']]);
    ctx.recorder.event('member-names', { ways: 6 });
    return { ok: true };
  },
}];
