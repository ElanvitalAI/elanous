// Partial evidence: a shipped weave forwards admission lifecycle to its board scheduler.
import assert from 'node:assert/strict';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { startShippedUnion } from '../../../kit/union-spec/weave.js';
import { loadBodyPickPolicy } from '../../../worker/body-picker.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import { runWorkTogetherMember } from '../../../skills/tools/work-together-member.js';
import type { LLMProvider } from '../../../llm.js';
import type { PatternPorts } from '../../../kit/union-spec/run.js';
import type { FeedbackEnvelope } from '../../../feedback/envelope.js';
import { applyFeedbackEnvelope } from '../../../../apps/pwa/src/lib/feedback-block-accumulator.js';
import type { ChatBlock } from '../../../../apps/pwa/src/lib/chat-message-types.js';
import { workingNow } from '../../../../apps/pwa/src/lib/chat-quiet-steps.js';
import { renderPwa } from '../desktop/overview-render.js';

// Bounded fixtures from the Union contract; only the member device is fake.
const ways = [
  { pattern: 'sequential', stages: [{ name: 'first', body: 'maker' }, { name: 'second', body: 'checker' }] },
  { pattern: 'orchestrator-workers', map: { body: 'maker', over: { items: ['a', 'b'] }, shardSize: 1, maxShards: 2 }, reduce: { strategy: 'concat' } },
  { pattern: 'handoff', agents: [{ name: 'alice', body: 'maker', scope: 'first' }, { name: 'bob', body: 'checker', scope: 'second' }], first: 'alice', maxHandoffs: 2 },
  { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 1 },
  { pattern: 'group-chat', members: [{ name: 'alice', body: 'maker' }, { name: 'bob', body: 'checker' }], chair: 'alice', maxTurns: 3, decide: 'evidence' },
  { pattern: 'blackboard', tasks: ['first', 'second'], workers: [{ name: 'alice', body: 'maker' }, { name: 'bob', body: 'checker' }], claimFor: '3s' },
];
const doc = (topology: unknown) => JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'chat-proof' }, spec: {
  goal: 'Compare findings', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology, failure: { retry: 0 },
} });

async function chat(topology: typeof ways[number], root: string, throws = false, wait = false) {
  const lines: string[] = []; // what each update changed, in order
  let shown: readonly string[] = [], most = 0;
  const blocks: ChatBlock[] = [];
  let firstWordsSnapshot: ChatBlock[] | undefined;
  const launch: PatternPorts['launch'] = async ({ task, needs }, _signal, lifecycle) => {
    if (task.taskId === 'one-answer-synthesis') return { ok: true, output: 'Both findings.' };
    if (wait && task.taskId === 'chat-proof:first#1') {
      lifecycle?.waiting();
      // past the 5 s after which the waiting time is said again
      await new Promise(resolve => setTimeout(resolve, 5250)); // source: DIRECTOR 12-31, a waiting time every 5 seconds is enough
    }
    const output = topology.pattern === 'handoff'
      ? needs.verbs[0] === 'make' ? '{"done":"first","open":"second","to":"bob","refusal":"outside scope"}' : '{"done":"both","open":"","result":"finished"}'
      : topology.pattern === 'generator-verifier' ? needs.verbs[0] === 'make' ? 'finished' : '{"pass":true}'
      : topology.pattern === 'group-chat' ? '{"answer":"finished","newFacts":["fact"],"decision":{"choice":"finished","evidence":"fact","openDoubt":"none"}}'
      : topology.pattern === 'blackboard' ? '{"answer":"finished","shared":[]}' : 'finished';
    const provider: LLMProvider = {
      name: 'synthetic', defaultModel: 'synthetic', available: () => true,
      async *streamChat() {
        yield { type: 'text', delta: 'Hello' };
        yield { type: 'text', delta: output };
      },
      async *chat() {},
    };
    // Exercise the real foreground child event stream with only its model faked.
    const actual = await runWorkTogetherMember({ description: task.description, prompt: task.prompt, run_in_background: false }, {
      provider, awaitResult: true, cwd: root, allowDefaultBridge: false,
      resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }),
      onChildText: lifecycle?.text,
      lifecycle: { waiting() {}, started() { lifecycle?.started(); } },
    });
    assert.equal(actual.ok, true);
    assert.equal(actual.output, `Hello${output}`);
    return { ok: true, output };
  };
  const result = await dispatchWorkTogether({ document: doc(topology), why: 'person-chose' }, {
    surface: 'chat', sessionId: 'sim-chat', toolCallId: 'call', agentCwd: root,
    emitFeedback(env: FeedbackEnvelope) {
      assert.equal(applyFeedbackEnvelope(blocks, env), 'applied');
      const list = blocks.flatMap(block => block.kind === 'tool_progress' ? block.lines : []);
      lines.push(...list.filter(line => !shown.some(old => line === old || (old.includes(' · working · ') && line.startsWith(old))))); // more of the same first words is no new step
      shown = list; most = Math.max(most, list.length);
      if (!firstWordsSnapshot && list.some(line => line.endsWith(' · working · Hello'))) firstWordsSnapshot = structuredClone(blocks);
      if (throws) throw new Error('listener failed');
    },
  }, { launch, check: async () => ({ status: 'passed', evidence: 'checked' }) });
  return { result, lines, blocks, firstWordsSnapshot, most };
}

/** Three members stand in line for 60 seconds of a made-up clock, then answer. What the chat shows after each second. */
async function threeWait(root: string) {
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout, now: Date.now };
  const due = new Map<object, { at: number; run: () => void }>();
  let passed = 0;
  Date.now = () => real.now() + passed;
  globalThis.setTimeout = ((run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
    if (ms !== 1000 && ms !== 5000) return real.set(run, ms, ...args); // source: the old and the new step of the waiting time
    const handle = { unref() { return handle; }, ref() { return handle; } }; due.set(handle, { at: passed + ms, run: () => run(...args) }); return handle;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((handle: never) => { if (!due.delete(handle)) real.clear(handle); }) as typeof clearTimeout;
  const blocks: ChatBlock[] = [], counts: number[] = [], doors: (() => void)[] = [];
  let updates = 0, waitedList: string[] = [];
  const lines = () => blocks.flatMap(block => block.kind === 'tool_progress' ? block.lines : []);
  try {
    const run = dispatchWorkTogether({ document: doc({ pattern: 'orchestrator-workers', map: { body: 'maker', over: { items: ['a', 'b', 'c'] }, shardSize: 1, maxShards: 3 }, reduce: { strategy: 'concat' } }), why: 'person-chose' }, {
      surface: 'chat', sessionId: 'sim-chat', toolCallId: 'three', agentCwd: root, emitFeedback(env: FeedbackEnvelope) { updates++; applyFeedbackEnvelope(blocks, env); counts.push(lines().length); },
    }, { launch: async ({ task }, _signal, lifecycle) => {
      if (task.taskId === 'one-answer-synthesis') return { ok: true, output: 'All three.' };
      lifecycle?.waiting();
      await new Promise<void>(resolve => { doors.push(resolve); });
      lifecycle?.started(); lifecycle?.text?.(`The beginning of\n a long answer. ${'word '.repeat(60)}`);
      return { ok: true, output: 'finished' };
    }, check: async () => ({ status: 'passed', evidence: 'checked' }) });
    for (let i = 0; i < 500 && doors.length < 3; i++) await new Promise(resolve => real.set(resolve, 10)); // source: at most 5 s on a slow server
    assert.equal(doors.length, 3, 'three members wait at the same time');
    for (let second = 0; second < 60; second++) { passed += 1000; for (const [handle, one] of [...due]) if (one.at <= passed) { due.delete(handle); one.run(); } }
    waitedList = lines();
    for (const open of doors) open();
    const result = await run;
    return { result, blocks, waitedList, updates, most: Math.max(...counts), left: due.size };
  } finally { Object.assign(globalThis, { setTimeout: real.set, clearTimeout: real.clear }); Date.now = real.now; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-SEE-WHO-SAYS-WHAT-REST-OPEN', title: 'A queued board member keeps its place until work starts',
  async run(ctx) {
    try {
      const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'waiting-proof' }, spec: {
        goal: 'Read both parts', bodies: { maker: { needs: { verbs: ['make'] } } },
        topology: { pattern: 'blackboard', tasks: ['first', 'second'], workers: [{ name: 'alice', body: 'maker' }, { name: 'bob', body: 'maker' }], claimFor: '600ms' }, // source: #64266
        budgets: { wall: '10s', members: 2, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 }, // source: #64266
      } }));
      assert.ok(!Array.isArray(spec));
      const calls: string[] = [];
      let callbacks = 0;
      const state = await startShippedUnion(spec, `${ctx.universeRoot}/waiting`, {
        manifest: () => [], policy: loadBodyPickPolicy(), ledger: () => [], now: Date.now, picked() {}, async release() {},
        async launch() { throw new Error('unexpected picker'); },
        async launchPool(_pool, task, _signal, _name, lifecycle) {
          if (task.taskId === 'one-answer-synthesis') return { ok: true, output: 'Both parts answered.' };
          calls.push(task.taskId);
          if (task.taskId === 'board-2-1') {
            if (lifecycle) callbacks++;
            lifecycle?.waiting();
            // wait longer than claimFor so waiting() proves the lease is held under concurrent load
            await new Promise(resolve => setTimeout(resolve, 750)); // source: #64266
          }
          lifecycle?.started();
          return { ok: true, output: JSON.stringify({ answer: task.taskId, shared: [] }) };
        },
      });
      assert.deepEqual(state.path, ['run', 'done']);
      assert.equal(callbacks, 1, 'queued member receives admission callbacks');
      assert.deepEqual(calls, ['board-1-1', 'board-2-1']);
      const output = JSON.stringify(state.nodes);
      assert.ok(output.includes('board-2-1'), 'second result survives a wait longer than the lease');
      assert.ok(!output.includes('lease expired before the body answered'), 'waiting is not charged as work');
      // One line for each member, whatever the wait: 60 seconds of three members are three lines, said again every 5 seconds.
      const three = await threeWait(ctx.universeRoot);
      assert.equal(three.most, 3, 'three members are never more than three lines');
      assert.deepEqual(three.waitedList, ['a · a · waiting 60 s', 'b · b · waiting 60 s', 'c · c · waiting 60 s']);
      assert.ok(three.updates <= 3 * 12 + 15, `few updates: ${three.updates}`);
      assert.equal(three.left, 0, 'no clock goes on after the end');
      assert.equal(three.result.ok, true);
      // C1/U1: actual chat entry sends the literal progression for both steps.
      const steps = (member: string, part = member): string[] => [`${member} · ${part} · working`, `${member} · ${part} · working · Hello`, `${member} · ${part} · done · Hello`];
      const begins = (line: string, step: string): boolean => line === step || (step.endsWith(' · done · Hello') && line.startsWith(step)); // the end shows more of the same answer
      const sameSteps = (seen: readonly string[], wanted: readonly string[], why: string): void => {
        assert.equal(seen.length, wanted.length, `${why}: ${seen.join(' | ')}`);
        const left = [...wanted];
        for (const line of seen) { const at = left.findIndex(step => begins(line, step)); assert.ok(at >= 0, `${why}: ${line}`); left.splice(at, 1); }
      };
      const sequential = await chat(ways[0]!, ctx.universeRoot);
      const inOrder = [...steps('first'), ...steps('second')];
      assert.ok(sequential.lines.length === 6 && sequential.lines.every((line, i) => begins(line, inOrder[i]!)), sequential.lines.join(' | '));
      const queued = await chat(ways[0]!, ctx.universeRoot, false, true);
      assert.deepEqual(queued.lines.slice(0, 3), ['first · first · waiting 0 s', 'first · first · waiting 5 s', 'first · first · working']);
      assert.deepEqual(queued.result, sequential.result);
      // C3/E1: the same two-step result survives a listener which throws on every event.
      const throwing = await chat(ways[0]!, ctx.universeRoot, true);
      assert.deepEqual(throwing.result, sequential.result);
      assert.equal(throwing.lines.length, 6);
      const expected = [
        [...steps('a'), ...steps('b')],
        [...steps('alice', 'first'), ...steps('bob', 'second')],
        [...steps('make'), ...steps('verify')],
        [...steps('alice', 'Debate turn'), ...steps('bob', 'Debate turn'), ...steps('alice', 'Debate turn')],
        [...steps('alice', 'first'), ...steps('bob', 'second')],
      ];
      // The page: one working line while the turn runs, the members folded into «What was done» when it is finished.
      const message = (blocks: ChatBlock[], streaming: boolean) => ({ id: 'member-chat', role: 'assistant' as const, text: streaming ? '' : 'The answer.', timestamp: Date.now(), streaming, blocks });
      const renderChat = async (blocks: ChatBlock[], members: number) => {
        const now = workingNow([message(blocks, true)], true);
        assert.ok(now, 'the working line stays');
        const live = await renderPwa('../../../../apps/pwa/src/components/chat/TurnWork.tsx', 'WorkingLine', () => ({}), { now });
        try {
          assert.equal(live.doc.querySelectorAll('[data-elanous-working]').length, 1);
          assert.equal(live.doc.querySelectorAll('[data-elanous-member-progress]').length, 0, 'who works stands in the one line of the team (TEAM-HAS-ONE-LINE-IN-THE-CHAT)');
        } finally { await live.close(); }
        const kept = message(blocks, false);
        const over = await renderPwa('../../../../apps/pwa/src/components/chat/ChatMessage.tsx', 'ChatMessageView', () => ({}), { minimal: true, message: kept, turn: [kept] });
        try {
          const list = over.doc.querySelector('[data-elanous-member-progress]');
          assert.equal(list?.children.length, members, 'the finished turn keeps its members');
          assert.ok(list?.closest('details[data-elanous-turn-work]:not([open])'), 'they stand folded, not under the answer');
        } finally { await over.close(); }
      };
      await renderChat(three.blocks, 3);
      assert.ok(sequential.firstWordsSnapshot);
      await renderChat(sequential.firstWordsSnapshot, 1);
      await renderChat(sequential.blocks, 2);
      for (const [i, way] of ways.slice(1).entries()) {
        const observed = await chat(way, ctx.universeRoot);
        assert.equal(observed.result.ok, true, way.pattern);
        // Parallel launches can interleave, but each step appears exactly once and each member starts before speaking and ending.
        sameSteps(observed.lines, expected[i]!, way.pattern);
        for (const line of observed.lines.filter(value => value.endsWith(' · working'))) {
          const at = observed.lines.indexOf(line), said = observed.lines.indexOf(`${line} · Hello`), done = observed.lines.findIndex(value => value.startsWith(line.replace(/working$/, 'done')));
          assert.ok(at < said && said < done, `${way.pattern}: ${observed.lines.join(' | ')}`);
        }
        assert.equal(observed.most, 2, way.pattern);
        assert.ok(observed.firstWordsSnapshot, way.pattern);
        await renderChat(observed.blocks, 2);
        const lostListener = await chat(way, ctx.universeRoot, true);
        if ('record' in lostListener.result && 'record' in observed.result) {
          assert.equal(lostListener.result.ok, observed.result.ok, way.pattern);
          assert.equal(lostListener.result.record?.endReason, observed.result.record?.endReason, way.pattern);
          assert.deepEqual(lostListener.result.final, observed.result.final, way.pattern);
        } else assert.fail(`${way.pattern} did not return a record`);
      }
      ctx.recorder.event('board-admission', { calls, callbacks });
      return { ok: true as const };
    } catch (error) { return simWorldFailure(`Board admission was not preserved: ${String(error)}`, 'queued member lost its place'); }
  },
}];
