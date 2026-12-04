// Done when: subagent, child harness, hand-tab MCP and Pod relay each send and receive one organ event and ack it.
// Done when: a disconnected transport retransmits and eventually receives an ack.
// Done when: exhausted retries produce undelivered rather than an ack.
// Done when: each delivery outcome emits a body, verb, recipient, idempotency key and result log line.
// The adapter factory is a proposed test seam, not an existing product API. Once the implementation lands,
// bind this seam to its real entry point and device interfaces instead of implementing transport logic here.
import { join } from 'node:path';
import * as organStore from '../../../kit/elan-organ/store.js';
import type { SimWorldScenario } from '../types.js';

type Result = { received: unknown[]; result: string; attempts: number; logs: string[] };
type Adapter = {
  send(to: string, verb: string, body: unknown): Promise<void>;
  receive(): Promise<Result>;
};
type Factory = (options: { kind: string; root: string; failures: number; retryLimit: number }) => Adapter;

const scenario: SimWorldScenario = {
  id: 'ELAN-TRANSPORT-ADAPTERS',
  title: 'Four body transports round-trip, retry, and report undelivered',
  async run(ctx) {
    // Exercise the real organ recording in the isolated universe; this is not itself a transport or an ack.
    const root = join(ctx.universeRoot, 'device');
    organStore.appendOrganEvent(root, { organ: 'test-organ', gen: 1, v: 1, seq: 1,
      at: '2026-01-01T00:00:00.000Z', type: 'signal.sent', from: 'sender', to: 'receiver', idem: 'key-1' } as Parameters<typeof organStore.appendOrganEvent>[1]);
    const stored = organStore.readOrganEvents(root, 'test-organ', 1);
    ctx.recorder.event('organ-recorded', { stored });
    // No adapter API is exported by the organ store today. This seam deliberately fails rather than
    // substituting a fake transport and claiming that the product delivered anything.
    const factory = (organStore as unknown as { createTransportAdapter?: Factory }).createTransportAdapter;
    if (typeof factory !== 'function') {
      const reason = 'four body transport adapters with send and receive are not implemented';
      return { ok: false, reason, diff: reason };
    }
    const kinds = ['subagent', 'child-harness', 'hand-tab-mcp', 'pod-relay'];
    const expected = { text: 'hello', idem: 'key-1' };
    for (const kind of kinds) {
      const adapter = factory({ kind, root, failures: 0, retryLimit: 2 });
      await adapter.send('receiver', 'handoff', expected);
      const result = await adapter.receive();
      ctx.recorder.event('round-trip', { kind, result });
      if (JSON.stringify(result.received) !== '[{"text":"hello","idem":"key-1"}]' || result.result !== 'acked')
        return { ok: false, reason: 'a body transport did not round-trip and ack', diff: JSON.stringify({ kind, result }) };
      if (!result.logs.some(line => line.includes(`body=${kind}`) && line.includes('verb=handoff') && line.includes('to=receiver') && line.includes('idem=key-1') && line.includes('result=acked')))
        return { ok: false, reason: 'delivery outcome log is missing fields', diff: JSON.stringify({ kind, logs: result.logs }) };
      const retry = factory({ kind, root, failures: 1, retryLimit: 2 });
      await retry.send('receiver', 'handoff', expected);
      const recovered = await retry.receive();
      ctx.recorder.event('retry', { kind, recovered });
      if (recovered.result !== 'acked' || recovered.attempts !== 2 || JSON.stringify(recovered.received) !== '[{"text":"hello","idem":"key-1"}]')
        return { ok: false, reason: 'disconnect did not retry and ack', diff: JSON.stringify({ kind, recovered }) };
      const broken = factory({ kind, root, failures: 3, retryLimit: 2 });
      await broken.send('receiver', 'handoff', expected);
      const exhausted = await broken.receive();
      ctx.recorder.event('retry-exhausted', { kind, exhausted });
      if (exhausted.result !== 'undelivered' || exhausted.attempts !== 3 || exhausted.received.length !== 0)
        return { ok: false, reason: 'retry exhaustion did not produce undelivered', diff: JSON.stringify({ kind, exhausted }) };
    }
    return { ok: true };
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [scenario];
