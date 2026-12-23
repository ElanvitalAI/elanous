import assert from 'node:assert/strict';
import { _resetRelayClientForTest, makeHqRelayProvider, RelayFailure } from '../../../llm/brain-relay/client.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50245-1',
  title: 'Normal capsules refuse named relay saturation/cap errors with zero fallback calls',
  async run() {
    _resetRelayClientForTest();
    let fallbackCalls = 0;
    const fallbackProvider: LLMProvider = {
      name: 'openrouter',
      defaultModel: 'vendor/sim-or-model',
      available: () => true,
      async *chat() { yield 'fallback'; },
      async *streamChat(): AsyncGenerator<LLMStreamEvent> {
        fallbackCalls++;
        yield { type: 'text', delta: 'fallback-answer' };
        yield { type: 'finish', reason: 'stop' };
      },
    };

    const refusals: ReadonlyArray<{ status: number; code: string; detail: string }> = [
      { status: 429, code: 'saturated', detail: 'agy full (6/6)' },
      { status: 503, code: 'payer-at-cap', detail: 'agy payer at cap' },
      { status: 503, code: 'cooling-down', detail: 'agy cooling down' },
      { status: 503, code: 'disabled', detail: 'agy disabled' },
    ];

    for (const r of refusals) {
      const client = makeHqRelayProvider('agy', {
        url: () => 'http://100.64.0.1:7841',
        token: () => 'sim-token',
        capsuleBase: () => 'spot-normal',
        log: () => {},
        fallback: async () => ({ provider: fallbackProvider, model: 'vendor/sim-or-model' }),
        fetch: (async () => new Response(JSON.stringify({ error: { code: r.code, status: r.status, retryable: false, detail: r.detail } }), {
          status: r.status,
          headers: { 'content-type': 'application/json' },
        })) as unknown as typeof fetch,
      });

      let caught: unknown = null;
      try {
        for await (const _ of client.streamChat!([{ role: 'user', content: 'hi' }], {})) { /* expect throw */ }
      } catch (e) {
        caught = e;
      }
      assert.ok(caught instanceof RelayFailure, `expected RelayFailure for ${r.code}, got ${String(caught)}`);
      assert.equal(caught.code, r.code);
      assert.match(caught.message, new RegExp(r.detail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      assert.equal(fallbackCalls, 0, `fallback must not run on named refusal ${r.code}`);
    }

    // Unreachable relay still falls back to the spare brain.
    const unreachableClient = makeHqRelayProvider('agy', {
      url: () => 'http://100.64.0.1:7841',
      token: () => 'sim-token',
      capsuleBase: () => 'spot-normal',
      downForMs: 1, restartWaitMs: 0,
      log: () => {},
      fallback: async () => ({ provider: fallbackProvider, model: 'vendor/sim-or-model' }),
      fetch: (async () => { throw new TypeError('fetch failed: connection refused'); }) as unknown as typeof fetch,
    });
    let text = '';
    for await (const ev of unreachableClient.streamChat!([{ role: 'user', content: 'hi' }], {})) {
      if (ev.type === 'text') text += ev.delta;
    }
    assert.equal(text, 'fallback-answer');
    assert.equal(fallbackCalls, 1);
    _resetRelayClientForTest();
    return { ok: true };
  },
}];
