import assert from 'node:assert/strict';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { runLocalMember, type MemberPorts } from '../../../worker/local-member.js';
import { classEndedNotice } from '../../../kit/compute-grant/class-ended.js';
import type { SimWorldScenario } from '../types.js';

const document = (topology: unknown) => JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'road-ended' }, spec: {
  goal: 'Compare explanations', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology,
  budgets: { wall: '2s', members: 3, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 2, ladderUp: 0 },
} });
const debate = { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 6, decide: 'evidence' };
const board = { pattern: 'blackboard', tasks: ['one', 'two', 'three'], workers: [{ name: 'w', body: 'maker' }], claimFor: '1s' };
const notice = classEndedNotice('en', 'spent', 'class', false);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-CREDITS-END-IN-THE-MIDDLE', title: 'Credit ends during a way',
  async run(ctx) {
    let calls = 0;
    const run = async (topology: unknown, refuse: number, web = false) => {
      calls = 0;
      const member: MemberPorts = {
        tools: () => ({ specs: [{ name: 'Read' }], dispatch: async () => { throw new Error('web page HTTP 403'); } }),
        async dispatch(_args, opts) {
          const n = ++calls;
          if (web && n === 1) await (opts.dispatchTool as (name: string) => Promise<unknown>)('Read');
          if (!web && n === refuse) throw new Error('openrouter HTTP 402 key limit exceeded');
          return { output: JSON.stringify({ answer: `argument ${n}`, newFacts: [`fact ${n}`] }) };
        },
      };
      return runUnionDocument(document(topology), { now: Date.now, record() {}, creditNotice: async () => notice,
        launch: ({ task }, signal) => runLocalMember(task, 'look', signal, member) });
    };
    const d = await run(debate, 3);
    assert.equal(calls, 3, `debate expected 3 brain calls, observed ${calls}`);
    assert.equal(d.record.stoppedBy, 'road-ended', `debate expected road-ended, observed ${d.record.stoppedBy}`);
    for (const expected of ['argument 1', 'argument 2', notice, 'kept']) assert.ok(d.final?.answer.includes(expected), `debate expected ${expected}, observed ${d.final?.answer}`);
    const b = await run(board, 2);
    assert.equal(calls, 2, `board expected 2 brain calls with no retry, observed ${calls}`);
    assert.equal(b.record.stoppedBy, 'road-ended', `board expected road-ended, observed ${b.record.stoppedBy}`);
    assert.ok(b.final?.answer.includes('argument 1'), `board expected first result, observed ${b.final?.answer}`);
    const w = await run(debate, 0, true);
    assert.notEqual(w.record.stoppedBy, 'road-ended', `web 403 expected ongoing work, observed ${w.record.stoppedBy}`);
    assert.ok(calls > 1, `web 403 expected another brain call, observed ${calls}`);
    ctx.recorder.event('credit-road-ended', { seed: ctx.seed });
    return { ok: true };
  },
}];
