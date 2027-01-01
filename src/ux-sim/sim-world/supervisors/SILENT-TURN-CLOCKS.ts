import assert from 'node:assert/strict';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import { streamLLM, streamLLMWithTools, type LLMOpts, type LLMProvider } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

const messages = [{ role: 'user' as const, content: 'review' }];
const tools = [{ name: 'Read', description: 'read', input_schema: { type: 'object' as const, properties: {} } }];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SILENT-TURN-CLOCKS',
  title: 'Relay policy alone ends a silent turn, not legacy clocks',
  async run(ctx) {
    const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['agy'], turnTimeoutSec: 500,
      backends: { agy: { id: 'agy', route: 'a', payer: 'agy', maxSessions: 1, enabled: true } } };
    const audit: RelayAuditRow[] = [];
    const clientRows: Array<{ event: string; data: Record<string, unknown> }> = [];
    const armed: number[] = [];
    let delay = 361;
    let hqOptions: LLMOpts | undefined;
    let fetchTimeout: unknown;
    const original = globalThis.setTimeout;
    const brain = { name: 'acp:agy', defaultModel: 'agy:', available: () => true,
      async *streamChat(_messages: unknown, opts: LLMOpts) {
        hqOptions = opts;
        // External brain time is accelerated 1000x, and cancellation stops the fake brain.
        await new Promise<void>(resolve => {
          const timer = original(resolve, delay);
          opts.signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
        if (!opts.signal?.aborted) yield { type: 'text', delta: 'done' };
      }, async *chat() {} } as LLMProvider;
    const handler = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 'sim-token',
      tailnetPeer: () => '100.64.0.7', refOf: () => ({ ref: 'agy:sim', provider: 'agy' }), provider: () => brain,
      endSession: () => 1, record: row => audit.push(row) });
    const relay = makeHqRelayProvider('agy', { url: () => 'http://100.64.0.1:7841', token: () => 'sim-token', capsuleBase: () => 'sim-silent',
      paidOnly: true, log: (event, data) => clientRows.push({ event, data }),
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        fetchTimeout = (init as RequestInit & { timeout?: unknown })?.timeout;
        return handler.handle(new Request(String(input), init));
      }) as typeof fetch });
    // Scale product clocks, retaining their requested values for independent assertions.
    globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (typeof ms === 'number') armed.push(ms);
      return original(fn, ms !== undefined && ms >= 1000 ? ms / 1000 : ms, ...args);
    }) as typeof setTimeout;
    try {
      const invoke = async (withTools: boolean) => {
        if (!withTools) return streamLLM(messages, () => {}, { provider: relay, model: 'gpt-4o-mini' });
        let text = '';
        await streamLLMWithTools(messages, { onText: (s: string) => { text += s; }, dispatchTool: async () => '' } as never,
          { provider: relay, model: 'gpt-4o-mini', tools } as never);
        return text;
      };
      for (const withTools of [false, true]) {
        delay = 361;
        assert.equal(await invoke(withTools), 'done');
        assert.equal(audit.at(-1)?.outcome, 'ok');
        assert.equal(hqOptions?.streamTotalTimeoutMs, 500_000);
        assert.equal(fetchTimeout, false);
        delay = 700;
        await assert.rejects(invoke(withTools), /turn-timeout/);
        assert.equal(audit.at(-1)?.outcome, 'timeout');
        assert.equal(audit.at(-1)?.code, 'turn-timeout');
      }
      assert.equal(audit.length, 4);
      assert.equal(audit.filter(row => row.code === 'capsule-gone').length, 0);
      assert.equal(armed.includes(45_000), false);
      assert.equal(armed.includes(360_000), false);
      assert.equal(armed.filter(ms => ms === 500_000).length, 4);
      assert.equal(clientRows.filter(row => row.event === 'turn' && row.data.outcome === 'ok').length, 2);
      ctx.recorder.event('relay.synthetic', { audit, armed, clientRows, fetchTimeout, hqDeadlineMs: hqOptions?.streamTotalTimeoutMs });
      return { ok: true };
    } finally { globalThis.setTimeout = original; }
  },
}];
