import assert from 'node:assert/strict';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import { togetherCardFromResult, togetherSummaryRequest } from '../../../../apps/pwa/src/lib/together-card.js';
import { applyFeedbackEnvelope } from '../../../../apps/pwa/src/lib/feedback-block-accumulator.js';
import { stopTogetherCards } from '../../../../apps/pwa/src/lib/together-stop.js';
import type { ChatBlock } from '../../../../apps/pwa/src/lib/chat-message-types.js';
import { streamLLMWithTools } from '../../../llm.js';
import { withFakeModelScene, type FakeModelScene } from '../../fake-llm.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ways = [
  { pattern: 'sequential', stages: [{ name: 'first', body: 'maker' }, { name: 'second', body: 'checker' }, { name: 'third', body: 'maker' }] },
  { pattern: 'orchestrator-workers', map: { body: 'maker', over: { items: ['a', 'b', 'c'] }, shardSize: 1, maxShards: 3 }, reduce: { strategy: 'concat' } },
  { pattern: 'handoff', agents: [{ name: 'alice', body: 'maker', scope: 'first' }, { name: 'bob', body: 'checker', scope: 'second' }, { name: 'carol', body: 'maker', scope: 'third' }], first: 'alice', maxHandoffs: 3 },
  { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 2 },
  { pattern: 'group-chat', members: [{ name: 'alice', body: 'maker' }, { name: 'bob', body: 'checker' }, { name: 'carol', body: 'maker' }], chair: 'alice', maxTurns: 4, decide: 'evidence' },
  { pattern: 'blackboard', tasks: ['first', 'second', 'third', 'fourth'], workers: [{ name: 'alice', body: 'maker' }, { name: 'bob', body: 'checker' }, { name: 'carol', body: 'maker' }, { name: 'dana', body: 'checker' }], claimFor: '2s' },
];
const fail = (what: string, expected: unknown, observed: unknown) => assert.deepEqual(observed, expected, `${what}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SIX-WAYS-STOP-KEEPS-WHAT-WAS-SAID', title: 'Stop six ways and summarize only what was said', async run(ctx) {
  try {
    for (const path of ['src/boot/daemon-tools/index.ts', 'src/skills/tools/work-together.ts', 'src/kit/union-spec/run.ts', 'src/kit/union-spec/so-far.ts', 'apps/pwa/src/lib/feedback-block-accumulator.ts', 'apps/pwa/src/lib/together-stop.ts', 'apps/pwa/src/lib/together-card.ts', 'src/llm.ts']) ctx.readProduct(path);
    // The desktop chat offers teams only after a walk with a real model (OP, 2027-01-01); the stop below is proven without the offer.
    fail('the desktop chat does not offer work_together yet', 0, toolSurface('chat').specs.filter(spec => spec.name === 'work_together').length);
    for (const topology of ways) {
      const controller = new AbortController();
      const doc = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'stop-scene' }, spec: {
        goal: 'Compare findings', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology, failure: { retry: 0 },
      } });
      let launched = 0, aborted = 0; const late: (() => void)[] = [];
      const blocks: ChatBlock[] = [];
      const output = (n: number) => topology.pattern === 'handoff' ? JSON.stringify({ done: `words ${n}`, open: `part ${n + 1}`, to: n === 1 ? 'bob' : 'carol', refusal: 'outside scope' })
        : topology.pattern === 'group-chat' ? JSON.stringify({ answer: `words ${n}`, newFacts: [`fact ${n}`] })
        : topology.pattern === 'blackboard' ? JSON.stringify({ answer: `words ${n}`, shared: [] })
        : topology.pattern === 'generator-verifier' && n === 2 ? '{"pass":false,"check":"goal","evidence":"words 2"}' : `words ${n}`;
      const result = await dispatchWorkTogether({ document: doc, why: 'person-chose' }, { surface: 'chat', agentDepth: 0, signal: controller.signal, sessionId: `scene-${topology.pattern}`, toolCallId: 'union', emitFeedback(env: any) { applyFeedbackEnvelope(blocks, env); } } as any, {
        async check() { return { status: 'passed', evidence: 'measured' }; },
        async launch(_request, signal) {
          const n = ++launched;
          if (n <= 2) return { ok: true, output: output(n) };
          return new Promise(resolve => {
            const onAbort = () => { aborted++; late.push(() => resolve({ ok: true, output: 'late words' })); };
            if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
            if (n === (topology.pattern === 'blackboard' ? 4 : 3)) setTimeout(() => { controller.abort(); controller.abort(); for (const finish of late) finish(); }, 30);
          });
        },
      });
      const record = (result as any).record;
      fail(`${topology.pattern} stop status`, 'cancelled', record?.endReason);
      const count = topology.pattern === 'blackboard' ? 4 : 3;
      fail(`${topology.pattern} launched members`, count, launched);
      fail(`${topology.pattern} stopped members`, count - 2, aborted);
      fail(`${topology.pattern} completed words`, [output(1), output(2)].sort(), record.soFar.map((w: any) => w.text).sort());
      const resultCard = togetherCardFromResult('work_together', result);
      fail(`${topology.pattern} stopped result card`, true, resultCard?.stopped);
      const visible = stopTogetherCards(blocks)?.find(block => block.kind === 'together');
      const card = visible?.kind === 'together' ? visible.card : undefined;
      fail(`${topology.pattern} stopped live card`, true, card?.stopped);
      fail(`${topology.pattern} card keeps words`, [output(1), output(2)].sort(), card?.members.map(m => m.words).sort());
      if (topology.pattern === 'group-chat') fail('debate stopped in third turn', 3, record.debate?.turns);
      if (topology.pattern === 'blackboard') {
        fail('board has four tasks and two completed tasks', [4, 2], [topology.tasks?.length, Object.keys(record.board?.results ?? {}).length]);
        fail('board unexamined tasks reach summary', true, card!.open.includes('third') && card!.open.includes('fourth'));
      }
      const brain: FakeModelScene = { ordinaryTool: 'Read', toolFree: true, requests: [], steps: [{ type: 'text', delta: 'Words 1 and 2. Parts 3 and 4 were not examined.' }] };
      const summaryRequest = togetherSummaryRequest(card!);
      let toolsCalled = 0;
      const answer = await withFakeModelScene(brain, () => streamLLMWithTools([{ role: 'user', content: summaryRequest }], { onText() {}, async dispatchTool() { toolsCalled++; return ''; } }, { tools: [{ name: 'Read', description: 'Read', parameters: { type: 'object' } }] }));
      const history = JSON.stringify(brain.requests[0]?.messages);
      fail(`${topology.pattern} summary uses one model and no tools`, [1, 0, 0], [brain.requests.length, brain.requests[0]?.tools.length, toolsCalled]);
      fail(`${topology.pattern} summary receives words and gap instruction`, true, history.includes('words 1') && history.includes('words 2') && history.includes('Explicitly name what was not examined'));
      fail(`${topology.pattern} summary names the gap`, true, answer.includes('not examined'));
      ctx.recorder.event('stopped-way', { pattern: topology.pattern, launched, aborted });
    }
    return { ok: true as const };
  } catch (error) { return simWorldFailure(`Stop scene: ${String(error)}`, 'Expected stopped work and a tool-free summary; observed failure above.'); }
} }];
