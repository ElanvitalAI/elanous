// The shipped client talks to a synthetic relay; only sleep advances this clock.
import assert from 'node:assert/strict';
import { makeHqRelayProvider, _resetRelayClientForTest } from '../../../llm/brain-relay/client.js';
import { loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { childAbortReason } from '../../../self-implement/implement-budget.js';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const url = 'http://relay.test:7841';
const messages = [{ role: 'user' as const, content: 'whole conversation' }, { role: 'assistant' as const, content: 'earlier answer' }];
const frame = (complete: boolean) => new Response([
  JSON.stringify({ event: { type: 'text', delta: complete ? 'answer' : 'partial' } }),
  ...(complete ? [JSON.stringify({ done: {} })] : []),
].join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
const refuse = () => Response.json({ error: { code: 'draining' } }, { status: 503 });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-CUT-ANSWER-WAITS', title: 'A cut answer waits and a body cannot spend another body’s wait',
  async run(ctx) {
    let relay: ReturnType<typeof Bun.serve> | undefined;
    try {
      const policy = loadRelayPolicy(resolve(import.meta.dir, '../../../../graphs/policies/llm/mix.yaml')).policy;
      const wait = Math.max(150_000, policy.bodyFullWaitSec * 1000);
      let now = 0, calls = 0, paid = 0, mode = 'cut', back = 400_000;
      const requests: unknown[] = [];
      const brain = { name: 'local', defaultModel: 'synthetic', available: () => true, async *chat() { paid++; yield 'spare'; } };
      const controller = new AbortController();
      const provider = (body: string, spare = false) => makeHqRelayProvider('fixture', {
        url: () => url, token: () => 'fixture', capsuleBase: () => body, now: () => now,
        sleep: async (ms, signal) => { if (mode === 'abort') { controller.abort(new Error('stopped')); throw signal?.reason; } now += ms; },
        fallback: async () => spare ? { provider: brain, model: 'synthetic' } : null, mayPay: () => false, log: () => {},
        fetch: (async (_input, init) => {
          calls++; requests.push(JSON.parse(String(init?.body)).messages);
          if (mode === 'always-cut') return frame(false);
          if (mode === 'always-broken' || (mode === 'broken' && calls === 1)) {
            let sent = false;
            return new Response(new ReadableStream({ pull(c) { if (sent) c.error(new Error('cut')); else { sent = true; c.enqueue(new TextEncoder().encode('{"event":{"type":"text","delta":"partial"}}\n')); } } }), { headers: { 'content-type': 'application/x-ndjson' } });
          }
          if ((mode === 'cut' || mode === 'abort') && calls === 1) return frame(false);
          return now >= back ? frame(true) : refuse();
        }) as typeof fetch,
      });
      const turn = async (p: ReturnType<typeof provider>, signal?: AbortSignal) => {
        let text = '', error = '';
        try { for await (const e of p.streamChat!(messages, { signal })) if (e.type === 'text') text += e.delta; }
        catch (e) { error = (e as Error).message; }
        return { text, error };
      };
      const reset = () => { _resetRelayClientForTest(); now = calls = paid = 0; requests.length = 0; back = 400_000; };
      // Exercise the shipped HTTP transport too: a real relay cuts the first stream,
      // refuses while it is down, and eventually answers the same conversation.
      let wireCalls = 0;
      const wireMessages: unknown[] = [];
      relay = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
        wireCalls++; wireMessages.push((await req.json() as { messages: unknown }).messages);
        return wireCalls === 1 ? frame(false) : now >= back ? frame(true) : refuse();
      } });
      const wire = makeHqRelayProvider('fixture', {
        url: () => relay!.url.toString(), token: () => 'fixture', capsuleBase: () => 'wire-body',
        now: () => now, sleep: async ms => { now += ms; }, fallback: async () => null,
        mayPay: () => false, log: () => {},
      });
      reset();
      assert.deepEqual(await turn(wire), { text: 'answer', error: '' });
      assert.ok(wireCalls > 2 && now >= back && now < back + 3000);
      assert.ok(wireMessages.every(r => JSON.stringify(r) === JSON.stringify(messages)));
      reset(); mode = 'cut';
      assert.deepEqual(await turn(provider('a')), { text: 'answer', error: '' });
      assert.ok(now >= back && now < back + 3000); assert.equal(paid, 0);
      assert.ok(requests.every(r => JSON.stringify(r) === JSON.stringify(messages)));
      reset(); mode = 'broken';
      assert.deepEqual(await turn(provider('a')), { text: 'answer', error: '' }); assert.equal(paid, 0);
      reset(); mode = 'always-cut';
      assert.deepEqual(await turn(provider('a', true)), { text: 'spare', error: '' }); assert.equal(now, 0); assert.equal(calls, 2); assert.equal(paid, 1);
      reset(); mode = 'always-cut';
      const cut = await turn(provider('a'));
      assert.match(cut.error, /session-lost/); assert.equal(calls, policy.bodyCutRetries + 1);
      assert.equal(childAbortReason(cut.error, { timedOut: false, changed: false }), 'brain-relay-away');
      reset(); mode = 'always-broken';
      const broken = await turn(provider('a'));
      assert.match(broken.error, /stream-broken/); assert.equal(broken.text, ''); assert.equal(calls, policy.bodyCutRetries + 1);
      assert.equal(childAbortReason(broken.error, { timedOut: false, changed: false }), 'brain-relay-away');
      reset(); mode = 'cut'; back = Infinity;
      const first = provider('a'), second = provider('b');
      assert.match((await turn(first)).error, /draining/); assert.ok(now >= wait && now <= 1.1 * wait);
      const ended = now; assert.match((await turn(first)).error, /draining/); assert.equal(now, ended);
      back = now + 400_000;
      assert.equal((await turn(second)).text, 'answer'); assert.ok(now >= back);
      // A successful answer clears every body's earlier exhausted wait.
      mode = 'cut'; back = Infinity; const before = now;
      assert.match((await turn(first)).error, /draining/); assert.ok(now - before >= wait);
      reset(); mode = 'abort';
      assert.match((await turn(provider('a'), controller.signal)).error, /stopped/); assert.equal(now, 0);
      reset(); mode = 'always-cut';
      assert.match((await turn(provider('review:a'))).error, /session-lost/); assert.equal(calls, 2); assert.equal(now, 0);
      ctx.recorder.event('relay-cut-answer-waits', { wait, retryLimit: policy.bodyCutRetries, cases: 'cut, broken, spare, retry bound, timeout, isolation, clear, abort, review' });
      return { ok: true };
    } catch (e) { const said = (e instanceof Error ? e.stack ?? e.message : String(e)).replace(/\s*\n\s*/g, ' '); return simWorldFailure(said, said); }
    finally { relay?.stop(true); _resetRelayClientForTest(); }
  },
}];
